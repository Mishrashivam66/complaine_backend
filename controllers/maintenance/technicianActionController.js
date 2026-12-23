"use strict";

const mongoose = require("mongoose");

const Complaint = require("../../models/Complaint");
const User = require("../../models/User");

const sendNotification = require("../../utils/sendNotification");

// ======================================================
// AMI MAINT. — TECHNICIAN ACTION CONTROLLER
//
// Supports:
// - Single Technician Work Done
// - Multiple Technician Work Done
// - Individual completion remarks
// - Team completion tracking
// - Rework rounds with preserved history
// - Student confirmation after full team completion
// ======================================================

// ======================================================
// COMMON HELPERS
// ======================================================

const getUserId = (req) => req.user?._id || req.user?.id;

const upper = (value) =>
  String(value ?? "")
    .trim()
    .toUpperCase();

const getId = (value) => String(value?._id || value || "");

function fail(res, status, message) {
  return res.status(status).json({
    success: false,
    message,
  });
}

// ======================================================
// SAFE NOTIFICATION
// ======================================================

async function notifySafely(payload) {
  try {
    await sendNotification(payload);
  } catch (error) {
    console.error("TECHNICIAN NOTIFICATION ERROR:", error);
  }
}

// ======================================================
// FIND LOGGED-IN ACTIVE TECHNICIAN
// ======================================================

async function findActiveTechnician(req) {
  const technicianId = getUserId(req);

  if (!mongoose.isValidObjectId(technicianId)) {
    return null;
  }

  return User.findOne({
    _id: technicianId,

    role: "TECHNICIAN",

    isActive: {
      $ne: false,
    },

    isDeleted: {
      $ne: true,
    },
  }).select("_id name role status isActive isDeleted");
}

// ======================================================
// CHECK TECHNICIAN AVAILABILITY
// ======================================================

function technicianCanWork(technician) {
  return !["OFFLINE", "ON_LEAVE"].includes(upper(technician.status));
}

// ======================================================
// SINGLE + MULTIPLE ASSIGNMENT FILTER
// ======================================================

function membershipFilter(technicianId) {
  return {
    $or: [
      {
        assignedTo: technicianId,
      },
      {
        assignedTechnicians: technicianId,
      },
    ],
  };
}

// ======================================================
// FIND ALL UNIQUE ASSIGNED TEAM IDS
// ======================================================

function teamIdsOf(complaint) {
  return [
    ...new Set(
      [
        complaint.assignedTo,

        ...(Array.isArray(complaint.assignedTechnicians)
          ? complaint.assignedTechnicians
          : []),
      ]
        .map(getId)
        .filter((id) => mongoose.isValidObjectId(id)),
    ),
  ];
}

// ======================================================
// CURRENT WORK ROUND
// INITIAL WORK = 0
// REWORK = 1, 2, 3...
// ======================================================

function currentRound(complaint) {
  return Number(complaint.technicianWorkRound || 0);
}

// ======================================================
// COMPLETED TECHNICIANS FOR CURRENT ROUND
// ======================================================

function completedIdsForRound(complaint, round) {
  return new Set(
    (complaint.technicianWorkProgress || [])
      .filter((entry) => Number(entry.round || 0) === round)
      .map((entry) => getId(entry.technician)),
  );
}

// ======================================================
// TEAM WORK PROGRESS SUMMARY
// ======================================================

function progressSummary(complaint, round) {
  const team = teamIdsOf(complaint);

  const completed = completedIdsForRound(complaint, round);

  const completedCount = team.filter((id) => completed.has(id)).length;

  return {
    teamSize: team.length,

    completedCount,

    pendingCount: team.length - completedCount,

    allTechniciansCompleted: team.length > 0 && completedCount === team.length,
  };
}

// ======================================================
// START REWORK
//
// PUT /api/maintenance/worker/my-jobs/
//     :complaintId/start-rework
//
// Each new rework gets a new progress round.
// Previous Technician remarks remain in history.
// ======================================================

exports.startRework = async (req, res) => {
  try {
    const { complaintId } = req.params;

    // ======================================
    // VALIDATE COMPLAINT ID
    // ======================================

    if (!mongoose.isValidObjectId(complaintId)) {
      return fail(res, 400, "Invalid complaint ID");
    }

    // ======================================
    // VALIDATE TECHNICIAN
    // ======================================

    const technician = await findActiveTechnician(req);

    if (!technician || !technicianCanWork(technician)) {
      return fail(res, 403, "Active and available Technician required");
    }

    const now = new Date();

    // ======================================
    // RESTART TEAM WORK
    // ======================================

    const complaint = await Complaint.findOneAndUpdate(
      {
        _id: complaintId,

        status: "REOPENED",

        ...membershipFilter(technician._id),
      },
      {
        $set: {
          status: "IN_PROGRESS",

          startedAt: now,

          completedAt: null,

          workerRemarks: "",
        },

        // Previous rounds remain stored.
        // New round starts from zero progress.

        $inc: {
          technicianWorkRound: 1,
        },

        $push: {
          statusHistory: {
            status: "IN_PROGRESS",

            changedBy: technician._id,

            changedAt: now,
          },
        },
      },
      {
        new: true,
        runValidators: true,
      },
    );

    if (!complaint) {
      return fail(
        res,
        409,
        "Complaint is not REOPENED or not assigned to your team",
      );
    }

    // ======================================
    // RESPONSE
    // ======================================

    return res.status(200).json({
      success: true,

      message: "Rework started successfully",

      complaint: {
        _id: complaint._id,

        complaintId: complaint.complaintId,

        status: complaint.status,

        startedAt: complaint.startedAt,

        technicianWorkRound: currentRound(complaint),
      },
    });
  } catch (error) {
    console.error("START REWORK ERROR:", error);

    return fail(res, 500, "Unable to start rework");
  }
};

// ======================================================
// MARK WORK DONE
//
// PUT /api/maintenance/worker/my-jobs/
//     :complaintId/work-done
//
// Each Technician completes separately.
// Complaint COMPLETED only after full team.
// ======================================================

exports.markWorkDone = async (req, res) => {
  try {
    const { complaintId } = req.params;

    const remarks = String(req.body?.remarks ?? "").trim();

    // ======================================
    // VALIDATE REQUEST
    // ======================================

    if (!mongoose.isValidObjectId(complaintId)) {
      return fail(res, 400, "Invalid complaint ID");
    }

    if (remarks.length < 5 || remarks.length > 1000) {
      return fail(res, 400, "Enter work remarks between 5 and 1000 characters");
    }

    // ======================================
    // VALIDATE TECHNICIAN
    // ======================================

    const technician = await findActiveTechnician(req);

    if (!technician || !technicianCanWork(technician)) {
      return fail(res, 403, "Active and available Technician required");
    }

    // ======================================
    // CHECK COMPLAINT ASSIGNMENT
    // ======================================

    const memberFilter = membershipFilter(technician._id);

    const existing = await Complaint.findOne({
      _id: complaintId,

      status: "IN_PROGRESS",

      ...memberFilter,
    });

    if (!existing) {
      return fail(
        res,
        409,
        "Complaint must be IN_PROGRESS and assigned to your team",
      );
    }

    // ======================================
    // CURRENT WORK ROUND AND TEAM
    // ======================================

    const round = currentRound(existing);

    const teamIds = teamIdsOf(existing);

    if (!teamIds.includes(getId(technician._id))) {
      return fail(res, 403, "You are not part of this complaint team");
    }

    const now = new Date();

    // ======================================
    // SAVE INDIVIDUAL TECHNICIAN WORK DONE
    // ======================================
    //
    // Atomic update prevents the same
    // Technician from submitting twice
    // in the same repair round.
    //
    // Complaint remains IN_PROGRESS.
    // ======================================

    const saved = await Complaint.findOneAndUpdate(
      {
        _id: complaintId,

        status: "IN_PROGRESS",

        ...memberFilter,

        technicianWorkRound: round === 0 ? { $in: [null, 0] } : round,

        technicianWorkProgress: {
          $not: {
            $elemMatch: {
              technician: technician._id,

              round,
            },
          },
        },
      },
      {
        $push: {
          technicianWorkProgress: {
            technician: technician._id,

            round,

            remarks,

            completedAt: now,
          },
        },
      },
      {
        new: true,

        runValidators: true,
      },
    );

    // ======================================
    // DUPLICATE / STATUS CONFLICT
    // ======================================

    if (!saved) {
      const latest = await Complaint.findById(complaintId);

      const alreadySubmitted =
        latest &&
        completedIdsForRound(latest, currentRound(latest)).has(
          getId(technician._id),
        );

      return fail(
        res,
        409,
        alreadySubmitted
          ? "You have already submitted Work Done for this repair round"
          : "Complaint assignment or status changed; refresh and retry",
      );
    }

    // ======================================
    // CALCULATE TEAM PROGRESS
    // ======================================

    const summary = progressSummary(saved, round);

    // ======================================
    // SOME TECHNICIANS STILL PENDING
    // ======================================
    //
    // DO NOT mark complaint COMPLETED.
    // DO NOT notify Student for verification.
    // ======================================

    if (!summary.allTechniciansCompleted) {
      return res.status(200).json({
        success: true,

        allTechniciansCompleted: false,

        myWorkDone: true,

        message:
          `Your work is recorded. ` +
          `Waiting for ${summary.pendingCount} teammate(s).`,

        progress: summary,

        complaint: {
          _id: saved._id,

          complaintId: saved.complaintId,

          status: saved.status,

          technicianWorkRound: round,
        },
      });
    }

    // ======================================
    // ALL TECHNICIANS COMPLETED WORK
    // ======================================

    const currentTeamIds = teamIdsOf(saved);

    const currentTeamSet = new Set(currentTeamIds);

    const completedEntries = (saved.technicianWorkProgress || []).filter(
      (entry) =>
        Number(entry.round || 0) === round &&
        currentTeamSet.has(getId(entry.technician)),
    );

    // Combined summary for legacy views.
    // Individual remarks remain separate.

    const combinedRemarks = completedEntries
      .map((entry) => `${getId(entry.technician)}: ${entry.remarks}`)
      .join(" | ")
      .slice(0, 3000);

    // ======================================
    // ATOMIC FINAL COMPLETION
    // ======================================
    //
    // $and confirms that EVERY team member
    // has a Work Done record in this round.
    //
    // Only one request can change
    // IN_PROGRESS -> COMPLETED.
    // ======================================

    const finalized = await Complaint.findOneAndUpdate(
      {
        _id: complaintId,

        status: "IN_PROGRESS",

        technicianWorkRound: round === 0 ? { $in: [null, 0] } : round,

        // Ensure Team Lead has not changed.

        assignedTo: saved.assignedTo || null,

        // Ensure assigned team has not changed.

        ...(saved.assignedTechnicians?.length
          ? {
              assignedTechnicians: saved.assignedTechnicians,
            }
          : {
              "assignedTechnicians.0": {
                $exists: false,
              },
            }),

        // Every currently assigned Technician
        // must complete work in this round.

        $and: currentTeamIds.map((id) => ({
          technicianWorkProgress: {
            $elemMatch: {
              technician: new mongoose.Types.ObjectId(id),

              round,
            },
          },
        })),
      },
      {
        $set: {
          status: "COMPLETED",

          completedAt: new Date(),

          workerRemarks: combinedRemarks,
        },

        $push: {
          statusHistory: {
            status: "COMPLETED",

            changedBy: technician._id,

            changedAt: new Date(),
          },
        },
      },
      {
        new: true,

        runValidators: true,
      },
    );

    // ======================================
    // CONCURRENT COMPLETION HANDLING
    // ======================================

    if (!finalized) {
      const latest = await Complaint.findById(complaintId);

      if (upper(latest?.status) === "COMPLETED") {
        return res.status(200).json({
          success: true,

          allTechniciansCompleted: true,

          myWorkDone: true,

          message: "Team work completed; awaiting Student confirmation",

          complaint: {
            _id: latest._id,

            complaintId: latest.complaintId,

            status: latest.status,
          },
        });
      }

      return fail(
        res,
        409,
        "Work saved but team state changed; refresh job status",
      );
    }

    // ======================================
    // NOTIFY STUDENT
    // ======================================

    const studentIds = [
      ...new Set(
        [finalized.student, finalized.createdBy].map(getId).filter(Boolean),
      ),
    ];

    // ======================================
    // FIND MAINTENANCE MANAGERS
    // ======================================

    let managers = [];

    try {
      managers = await User.find({
        role: "MAINTENANCE_MANAGER",

        isActive: {
          $ne: false,
        },
      })
        .select("_id")
        .lean();
    } catch (error) {
      console.error("FETCH MAINTENANCE MANAGERS ERROR:", error);
    }

    // ======================================
    // SEND NOTIFICATIONS
    // ONLY AFTER FINAL TEAM COMPLETION
    // ======================================

    const notifications = [
      ...studentIds.map((receiver) =>
        notifySafely({
          receiver,

          sender: technician._id,

          title: "Maintenance Work Completed",

          message:
            `Technician team completed ` +
            `${finalized.complaintId}. ` +
            `Please verify whether your issue is resolved.`,

          type: "STATUS_UPDATE",

          relatedComplaint: finalized._id,

          actionUrl: "/complaints",
        }),
      ),

      ...managers.map((manager) =>
        notifySafely({
          receiver: manager._id,

          sender: technician._id,

          title: "Technician Team Marked Work Done",

          message:
            `${finalized.complaintId} ` +
            `is completed by all assigned Technicians. ` +
            `Student confirmation is pending.`,

          type: "STATUS_UPDATE",

          relatedComplaint: finalized._id,

          actionUrl: "/maintenance/complaints",
        }),
      ),
    ];

    await Promise.allSettled(notifications);

    // ======================================
    // FINAL SUCCESS RESPONSE
    // ======================================

    return res.status(200).json({
      success: true,

      allTechniciansCompleted: true,

      myWorkDone: true,

      message: "All Technicians completed work. Awaiting Student confirmation.",

      progress: summary,

      complaint: {
        _id: finalized._id,

        complaintId: finalized.complaintId,

        status: finalized.status,

        completedAt: finalized.completedAt,

        workerRemarks: finalized.workerRemarks,

        technicianWorkRound: round,
      },
    });
  } catch (error) {
    console.error("MARK WORK DONE ERROR:", error);

    return fail(res, 500, "Unable to submit Work Done");
  }
};
