"use strict";

const mongoose = require("mongoose");
const Complaint = require("../../models/Complaint");
const User = require("../../models/User");
const Category = require("../../models/Category");
const sendNotification = require("../../utils/sendNotification");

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

const CLOSED_STATUSES = ["RESOLVED", "CLOSED", "REJECTED", "CANCELLED"];

async function notifySafely(payload) {
  try {
    await sendNotification(payload);
  } catch (error) {
    console.error("TEAM NOTIFICATION ERROR:", error);
  }
}

// =====================================================
// MANAGE ASSIGNED TECHNICIAN TEAM
//
// PUT /api/maintenance/worker/team/:complaintId
//
// Request:
// {
//   workerIds: ["id1", "id2", "id3"],
//   teamLeadId: "id2"
// }
//
// Supports:
// - Add Technician
// - Remove Technician
// - Change Team Lead
// - Legacy single-Technician complaint
//
// Allowed only when status = ASSIGNED.
// =====================================================

exports.updateAssignedTeam = async (req, res) => {
  try {
    const { complaintId } = req.params;
    const { workerIds, teamLeadId } = req.body || {};

    const managerId = req.user?._id || req.user?.id;

    // ================================================
    // REQUEST VALIDATION
    // ================================================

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

    const leadId = teamLeadId ? idOf(teamLeadId) : requestedIds[0];

    if (!requestedIds.includes(leadId)) {
      return fail(res, 400, "Team Lead must be among selected Technicians");
    }

    // Store lead first for backwards compatibility.
    const orderedIds = [leadId, ...requestedIds.filter((id) => id !== leadId)];

    // ================================================
    // FETCH COMPLAINT
    // ================================================

    const complaint = await Complaint.findById(complaintId);

    if (!complaint) {
      return fail(res, 404, "Complaint not found");
    }

    // Never edit an active/finished team.
    if (upper(complaint.status) !== "ASSIGNED") {
      return fail(res, 409, "Team editing is allowed only before work starts");
    }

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

    // Don't invalidate individual completion history.
    if (
      Array.isArray(complaint.technicianWorkProgress) &&
      complaint.technicianWorkProgress.length > 0
    ) {
      return fail(res, 409, "Team progress already exists. Editing is locked.");
    }

    // ================================================
    // VALIDATE CATEGORY MASTER
    // ================================================

    const master = await Category.findOne({
      department: "MAINTENANCE",
      categoryName: new RegExp(
        `^\\s*${escapeRegex(complaint.category)}\\s*$`,
        "i",
      ),
      isActive: { $ne: false },
      isDeleted: { $ne: true },
    }).lean();

    if (!master) {
      return fail(res, 409, "Complaint category is not active in Admin Master");
    }

    // ================================================
    // VALIDATE SELECTED TECHNICIANS
    // ================================================

    const selectedUsers = await User.find({
      _id: { $in: orderedIds },
      role: "TECHNICIAN",
      isActive: { $ne: false },
      isDeleted: { $ne: true },
    });

    if (selectedUsers.length !== orderedIds.length) {
      return fail(res, 409, "One or more Technician accounts are unavailable");
    }

    const usersById = new Map(
      selectedUsers.map((user) => [idOf(user._id), user]),
    );

    const existingSet = new Set(oldTeamIds);

    for (const id of orderedIds) {
      const technician = usersById.get(id);

      if (!technician) {
        return fail(res, 404, "Technician not found");
      }

      if (upper(technician.department) !== upper(master.categoryName)) {
        return fail(res, 409, `Category mismatch for ${technician.name}`);
      }

      const status = upper(technician.status);

      const unavailable = ["OFFLINE", "ON_LEAVE"].includes(status);

      // New members and new Team Leads must be available.
      const isNewMember = !existingSet.has(id);

      const isNewLead = id === leadId && id !== oldLeadId;

      if ((isNewMember || isNewLead) && unavailable) {
        return fail(res, 409, `${technician.name} is currently unavailable`);
      }

      // Check capacity only when adding a new member.
      if (isNewMember) {
        const maxJobs = Number.isInteger(technician.maxJobs)
          ? technician.maxJobs
          : 10;

        const openJobs = await Complaint.countDocuments({
          $or: [
            { assignedTo: technician._id },
            { assignedTechnicians: technician._id },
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

    // ================================================
    // CHECK IF TEAM IS ALREADY CORRECT
    // ================================================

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

    // ================================================
    // ATOMIC UPDATE
    // ================================================

    const updateFilter = {
      _id: complaint._id,
      status: "ASSIGNED",
      assignedTo: complaint.assignedTo || null,
    };

    // Protect against two Managers editing simultaneously.
    if (storedTeam.length > 0) {
      updateFilter.assignedTechnicians = storedTeam;
    } else {
      updateFilter["assignedTechnicians.0"] = {
        $exists: false,
      };
    }

    // Extra guard when the progress field exists.
    if (Complaint.schema.path("technicianWorkProgress")) {
      updateFilter["technicianWorkProgress.0"] = {
        $exists: false,
      };
    }

    const changedAt = new Date();

    const updated = await Complaint.findOneAndUpdate(
      updateFilter,
      {
        $set: {
          assignedTo: new mongoose.Types.ObjectId(leadId),
          assignedTechnicians: orderedIds.map(
            (id) => new mongoose.Types.ObjectId(id),
          ),
          assignedBy: managerId,
          assignedDepartment: master.categoryName,
          workerAssigned: true,
        },
        $push: {
          statusHistory: {
            status: "ASSIGNED",
            changedBy: managerId,
            changedAt,
          },
        },
      },
      {
        new: true,
        runValidators: true,
      },
    )
      .populate("assignedTo", "name department technicianId employeeId")
      .populate(
        "assignedTechnicians",
        "name department technicianId employeeId",
      );

    if (!updated) {
      return fail(res, 409, "Assignment changed. Refresh and retry.");
    }

    // ================================================
    // NOTIFY NEW / REMOVED TECHNICIANS
    // ================================================

    const newSet = new Set(orderedIds);

    const added = orderedIds.filter((id) => !existingSet.has(id));

    const removed = oldTeamIds.filter((id) => !newSet.has(id));

    const notifications = [
      ...added.map((id) =>
        notifySafely({
          receiver: id,
          sender: managerId,
          title: "Added to Maintenance Team",
          message: `You have been assigned to ${updated.complaintId}.`,
          type: "WORKER_ASSIGN",
          relatedComplaint: updated._id,
          actionUrl: "/technician/dashboard",
        }),
      ),

      ...removed.map((id) =>
        notifySafely({
          receiver: id,
          sender: managerId,
          title: "Removed from Maintenance Team",
          message: `You were removed from ${updated.complaintId}.`,
          type: "STATUS_UPDATE",
          relatedComplaint: updated._id,
          actionUrl: "/technician/dashboard",
        }),
      ),
    ];

    if (leadId !== oldLeadId && !added.includes(leadId)) {
      notifications.push(
        notifySafely({
          receiver: leadId,
          sender: managerId,
          title: "Team Lead Updated",
          message: `You are Team Lead for ${updated.complaintId}.`,
          type: "STATUS_UPDATE",
          relatedComplaint: updated._id,
          actionUrl: "/technician/dashboard",
        }),
      );
    }

    await Promise.allSettled(notifications);

    // ================================================
    // FINAL RESPONSE
    // ================================================

    return res.status(200).json({
      success: true,
      message: "Technician team updated successfully",
      teamSize: orderedIds.length,
      teamLeadId: leadId,
      addedCount: added.length,
      removedCount: removed.length,
      complaint: {
        _id: updated._id,
        complaintId: updated.complaintId,
        status: updated.status,
        assignedTo: updated.assignedTo,
        assignedTechnicians: updated.assignedTechnicians,
        workerAssigned: updated.workerAssigned,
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
