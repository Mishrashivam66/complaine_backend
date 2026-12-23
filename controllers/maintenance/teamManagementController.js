"use strict";

const mongoose = require("mongoose");

const Complaint = require("../../models/Complaint");
const User = require("../../models/User");
const Category = require("../../models/Category");
const sendNotification = require("../../utils/sendNotification");

// =====================================================
// CONSTANTS
// =====================================================

const EDITABLE_STATUSES = [
  "ASSIGNED",
  "IN_PROGRESS",
  "WAITING_MATERIAL",
  "REOPENED",
];

const CLOSED_STATUSES = ["RESOLVED", "CLOSED", "REJECTED", "CANCELLED"];

const UNAVAILABLE_STATUSES = ["OFFLINE", "ON_LEAVE", "INACTIVE", "DELETED"];

// =====================================================
// COMMON HELPERS
// =====================================================

const upper = (value) =>
  String(value ?? "")
    .trim()
    .toUpperCase();

const idOf = (value) => String(value?._id || value || "").toLowerCase();

const fail = (res, status, message) =>
  res.status(status).json({
    success: false,
    message,
  });

const escapeRegex = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// =====================================================
// ACTIVE MAINTENANCE CATEGORY
// =====================================================

async function activeCategory(name) {
  const trimmed = String(name ?? "").trim();

  if (!trimmed) return null;

  return Category.findOne({
    department: "MAINTENANCE",

    categoryName: new RegExp(`^\\s*${escapeRegex(trimmed)}\\s*$`, "i"),

    isActive: {
      $ne: false,
    },

    isDeleted: {
      $ne: true,
    },
  }).lean();
}

// =====================================================
// SAFE NOTIFICATIONS
// =====================================================

async function notifySafely(payload) {
  try {
    await sendNotification(payload);
  } catch (error) {
    console.error("TEAM NOTIFICATION ERROR:", error);
  }
}

// =====================================================
// GET CURRENT WORK ROUND
// =====================================================

function currentRound(complaint) {
  return Number(complaint.technicianWorkRound || 0);
}

// =====================================================
// GET CURRENT ROUND WORK PROGRESS
// =====================================================

function getRoundProgress(complaint) {
  const round = currentRound(complaint);

  const progress = Array.isArray(complaint.technicianWorkProgress)
    ? complaint.technicianWorkProgress
    : [];

  return progress.filter((entry) => Number(entry.round || 0) === round);
}

// =====================================================
// MANAGE ASSIGNED TECHNICIAN TEAM
//
// PUT /api/maintenance/worker/team/:complaintId
//
// Supports:
// - Single Technician replacement
// - Multiple Technician assignment
// - Mixed department assignment
// - Add / Remove Technician
// - Change Team Lead
// - Active complaint reassignment
// - Automatic assignment history
// - Preserve existing work progress
//
// No reason or remarks required.
// =====================================================

exports.updateAssignedTeam = async (req, res) => {
  try {
    const { complaintId } = req.params;

    const { workerIds, teamLeadId } = req.body || {};

    const managerId = req.user?._id || req.user?.id;

    // =================================================
    // MANAGER AUTHORIZATION
    // =================================================

    if (upper(req.user?.role) !== "MAINTENANCE_MANAGER") {
      return fail(res, 403, "Maintenance Manager access required");
    }

    // =================================================
    // REQUEST VALIDATION
    // =================================================

    if (
      !mongoose.isValidObjectId(complaintId) ||
      !mongoose.isValidObjectId(managerId)
    ) {
      return fail(res, 400, "Invalid complaint or manager ID");
    }

    if (!Array.isArray(workerIds) || workerIds.length === 0) {
      return fail(res, 400, "Select at least one Technician");
    }

    if (workerIds.some((id) => !mongoose.isValidObjectId(id))) {
      return fail(res, 400, "Invalid Technician ID found");
    }

    const requestedIds = workerIds.map(idOf);

    if (new Set(requestedIds).size !== requestedIds.length) {
      return fail(res, 400, "Duplicate Technicians not allowed");
    }

    // =================================================
    // VALIDATE TEAM LEAD
    // =================================================

    const leadId = teamLeadId ? idOf(teamLeadId) : requestedIds[0];

    if (!requestedIds.includes(leadId)) {
      return fail(res, 400, "Team Lead must be among selected Technicians");
    }

    // Store Team Lead first.

    const orderedIds = [leadId, ...requestedIds.filter((id) => id !== leadId)];

    // =================================================
    // FETCH COMPLAINT
    // =================================================

    const complaint = await Complaint.findById(complaintId);

    if (!complaint) {
      return fail(res, 404, "Complaint not found");
    }

    const complaintStatus = upper(complaint.status);

    // =================================================
    // ALLOW ACTIVE COMPLAINT REASSIGNMENT
    // =================================================

    if (!EDITABLE_STATUSES.includes(complaintStatus)) {
      return fail(
        res,
        409,
        `Team editing is not allowed for ${complaintStatus} complaints`,
      );
    }

    // =================================================
    // EXISTING TEAM
    // =================================================

    const oldLeadId = idOf(complaint.assignedTo);

    const storedTeam = Array.isArray(complaint.assignedTechnicians)
      ? complaint.assignedTechnicians
      : [];

    const oldTeamIds = [
      ...new Set([oldLeadId, ...storedTeam.map(idOf)].filter(Boolean)),
    ];

    if (!oldTeamIds.length) {
      return fail(
        res,
        409,
        "No existing assignment found. Use initial assignment.",
      );
    }

    // =================================================
    // CHECK WHETHER TEAM HAS CHANGED
    // =================================================

    const sameTeam =
      oldTeamIds.length === orderedIds.length &&
      oldTeamIds.every((id) => orderedIds.includes(id)) &&
      oldLeadId === leadId;

    if (sameTeam) {
      return res.status(200).json({
        success: true,

        message: "No changes required",

        complaint: {
          _id: complaint._id,

          complaintId: complaint.complaintId,

          assignedTo: complaint.assignedTo,

          assignedTechnicians: complaint.assignedTechnicians,

          status: complaint.status,
        },
      });
    }

    // =================================================
    // VALIDATE ORIGINAL COMPLAINT CATEGORY
    // =================================================

    const master = await activeCategory(complaint.category);

    if (!master) {
      return fail(res, 409, "Complaint category is not active in Admin Master");
    }

    // =================================================
    // FETCH SELECTED TECHNICIANS
    // =================================================

    const selectedUsers = await User.find({
      _id: {
        $in: orderedIds,
      },

      role: "TECHNICIAN",

      isActive: {
        $ne: false,
      },

      isDeleted: {
        $ne: true,
      },
    });

    if (selectedUsers.length !== orderedIds.length) {
      return fail(res, 409, "One or more Technician accounts are unavailable");
    }

    const usersById = new Map(
      selectedUsers.map((user) => [idOf(user._id), user]),
    );

    const existingSet = new Set(oldTeamIds);

    const categoryCache = new Map();

    // =================================================
    // VALIDATE EACH TECHNICIAN
    // MIXED CATEGORY SUPPORT
    // =================================================

    for (const id of orderedIds) {
      const technician = usersById.get(id);

      if (!technician) {
        return fail(res, 404, "Technician not found");
      }

      // -----------------------------------------------
      // MIXED DEPARTMENT ASSIGNMENT
      //
      // Technician department does NOT need to match
      // the original complaint category.
      //
      // Only the Technician's own department must
      // be an active Maintenance category.
      // -----------------------------------------------

      const department = upper(technician.department);

      if (!department) {
        return fail(res, 409, `${technician.name} has no assigned department`);
      }

      if (!categoryCache.has(department)) {
        const technicianCategory = await activeCategory(technician.department);

        categoryCache.set(department, technicianCategory);
      }

      if (!categoryCache.get(department)) {
        return fail(
          res,
          409,
          `${technician.name} does not belong to an active Maintenance category`,
        );
      }

      // -----------------------------------------------
      // AVAILABILITY CHECK
      // -----------------------------------------------

      const status = upper(technician.status);

      const unavailable = UNAVAILABLE_STATUSES.includes(status);

      const isNewMember = !existingSet.has(id);

      const isNewLead = id === leadId && id !== oldLeadId;

      if ((isNewMember || isNewLead) && unavailable) {
        return fail(res, 409, `${technician.name} is currently unavailable`);
      }

      // -----------------------------------------------
      // CAPACITY CHECK
      // Only for newly added Technicians.
      // -----------------------------------------------

      if (isNewMember) {
        const maxJobs = Number.isInteger(technician.maxJobs)
          ? technician.maxJobs
          : 10;

        const openJobs = await Complaint.countDocuments({
          $or: [
            {
              assignedTo: technician._id,
            },
            {
              assignedTechnicians: technician._id,
            },
          ],

          status: {
            $nin: CLOSED_STATUSES,
          },
        });

        if (openJobs >= maxJobs) {
          return fail(
            res,
            409,
            `${technician.name} has reached maximum open jobs`,
          );
        }
      }
    }

    // =================================================
    // CALCULATE TEAM CHANGES
    // =================================================

    const newSet = new Set(orderedIds);

    const added = orderedIds.filter((id) => !existingSet.has(id));

    const removed = oldTeamIds.filter((id) => !newSet.has(id));

    const leadChanged = oldLeadId !== leadId;

    const leadTechnician = usersById.get(leadId);

    const assignedDepartments = [
      ...new Set(
        orderedIds.map((id) => usersById.get(id)?.department).filter(Boolean),
      ),
    ];

    // =================================================
    // PRESERVE EXISTING WORK PROGRESS
    // =================================================

    const round = currentRound(complaint);

    const roundProgress = getRoundProgress(complaint);

    const completedIds = new Set(
      roundProgress.map((entry) => idOf(entry.technician)),
    );

    const completedMembers = orderedIds.filter((id) => completedIds.has(id));

    const pendingMembers = orderedIds.filter((id) => !completedIds.has(id));

    // If all remaining Technicians already completed
    // their work, an IN_PROGRESS complaint can finish.

    const shouldComplete =
      complaintStatus === "IN_PROGRESS" && pendingMembers.length === 0;

    // =================================================
    // ATOMIC UPDATE FILTER
    // Protect against concurrent assignment changes.
    // =================================================

    const updateFilter = {
      _id: complaint._id,

      status: complaint.status,

      assignedTo: complaint.assignedTo || null,

      updatedAt: complaint.updatedAt,

      technicianWorkRound:
        round === 0
          ? {
              $in: [null, 0],
            }
          : round,
    };

    if (storedTeam.length > 0) {
      updateFilter.assignedTechnicians = storedTeam;
    } else {
      updateFilter["assignedTechnicians.0"] = {
        $exists: false,
      };
    }

    // =================================================
    // PREPARE UPDATE
    // =================================================

    const changedAt = new Date();

    const setFields = {
      assignedTo: new mongoose.Types.ObjectId(leadId),

      assignedTechnicians: orderedIds.map(
        (id) => new mongoose.Types.ObjectId(id),
      ),

      assignedBy: managerId,

      // Preserve the primary complaint category.
      // Individual departments come from User records.

      assignedDepartment: master.categoryName,

      workerAssigned: true,
    };

    // =================================================
    // AUTOMATIC ASSIGNMENT HISTORY
    // No reason required from Maintenance Manager.
    // =================================================

    const pushFields = {
      assignmentHistory: {
        previousTeamLead: oldLeadId || null,

        newTeamLead: leadId,

        previousTechnicians: oldTeamIds,

        newTechnicians: orderedIds,

        changedBy: managerId,

        changedAt,

        status: complaintStatus,
      },
    };

    // =================================================
    // COMPLETE IF ALL CURRENT MEMBERS ARE DONE
    // =================================================

    if (shouldComplete) {
      const combinedRemarks = roundProgress
        .filter((entry) => newSet.has(idOf(entry.technician)))
        .map((entry) => {
          const technician = usersById.get(idOf(entry.technician));

          return `${technician?.name || "Technician"}: ${entry.remarks || ""}`;
        })
        .join("\n");

      const remarksLimit =
        Complaint.schema.path("workerRemarks")?.options?.maxlength;

      setFields.status = "COMPLETED";

      setFields.completedAt = changedAt;

      setFields.workerRemarks = Number.isInteger(remarksLimit)
        ? combinedRemarks.slice(0, remarksLimit)
        : combinedRemarks;

      pushFields.statusHistory = {
        status: "COMPLETED",

        changedBy: managerId,

        changedAt,
      };
    }

    // =================================================
    // UPDATE ASSIGNED TEAM
    // =================================================

    const updated = await Complaint.findOneAndUpdate(
      updateFilter,
      {
        $set: setFields,

        $push: pushFields,
      },
      {
        new: true,

        runValidators: true,
      },
    )
      .populate(
        "assignedTo",
        "name department technicianId employeeId role status isActive isDeleted",
      )
      .populate(
        "assignedTechnicians",
        "name department technicianId employeeId role status isActive isDeleted",
      );

    if (!updated) {
      return fail(
        res,
        409,
        "Assignment or work progress changed. Refresh and retry.",
      );
    }

    // =================================================
    // NOTIFY ADDED TECHNICIANS
    // =================================================

    const notifications = [
      ...added.map((id) =>
        notifySafely({
          receiver: id,

          sender: managerId,

          title: "Added to Maintenance Team",

          message:
            `You have been assigned to complaint ` + `${updated.complaintId}.`,

          type: "WORKER_ASSIGN",

          relatedComplaint: updated._id,

          actionUrl: "/technician/dashboard",
        }),
      ),

      // ===============================================
      // NOTIFY REMOVED TECHNICIANS
      // ===============================================

      ...removed.map((id) =>
        notifySafely({
          receiver: id,

          sender: managerId,

          title: "Removed from Maintenance Team",

          message:
            `You were removed from complaint ` + `${updated.complaintId}.`,

          type: "STATUS_UPDATE",

          relatedComplaint: updated._id,

          actionUrl: "/technician/dashboard",
        }),
      ),
    ];

    // =================================================
    // NOTIFY NEW TEAM LEAD
    // =================================================

    if (leadChanged) {
      notifications.push(
        notifySafely({
          receiver: leadId,

          sender: managerId,

          title: "Team Lead Updated",

          message:
            `You are now Team Lead for complaint ` + `${updated.complaintId}.`,

          type: "STATUS_UPDATE",

          relatedComplaint: updated._id,

          actionUrl: "/technician/dashboard",
        }),
      );
    }

    // =================================================
    // NOTIFY COMPLAINT CREATOR IF COMPLETED
    // =================================================

    if (shouldComplete && updated.createdBy) {
      notifications.push(
        notifySafely({
          receiver: idOf(updated.createdBy),

          sender: managerId,

          title: "Maintenance Work Completed",

          message:
            `Maintenance work for complaint ` +
            `${updated.complaintId} has been completed.`,

          type: "STATUS_UPDATE",

          relatedComplaint: updated._id,

          actionUrl: "/dashboard",
        }),
      );
    }

    await Promise.allSettled(notifications);

    // =================================================
    // FINAL RESPONSE
    // =================================================

    return res.status(200).json({
      success: true,

      message: shouldComplete
        ? "Team updated and maintenance work completed"
        : "Technician team updated successfully",

      teamSize: orderedIds.length,

      teamLeadId: leadId,

      teamLeadDepartment: leadTechnician?.department || "",

      mixedCategory: assignedDepartments.length > 1,

      assignedDepartments,

      addedCount: added.length,

      removedCount: removed.length,

      leadChanged,

      completedCount: completedMembers.length,

      pendingCount: pendingMembers.length,

      complaint: {
        _id: updated._id,

        complaintId: updated.complaintId,

        category: updated.category,

        status: updated.status,

        assignedTo: updated.assignedTo,

        assignedTechnicians: updated.assignedTechnicians,

        assignedDepartment: updated.assignedDepartment,

        workerAssigned: updated.workerAssigned,

        technicianWorkRound: updated.technicianWorkRound,

        technicianWorkProgress: updated.technicianWorkProgress,

        assignmentHistory: updated.assignmentHistory,
      },
    });
  } catch (error) {
    console.error("UPDATE TECHNICIAN TEAM ERROR:", error);

    if (error?.name === "ValidationError" || error?.name === "CastError") {
      return fail(res, 400, error.message);
    }

    return fail(res, 500, "Unable to update Technician team");
  }
};
