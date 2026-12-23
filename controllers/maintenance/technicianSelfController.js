"use strict";

const mongoose = require("mongoose");

const Complaint = require("../../models/Complaint");

// ======================================================
// AMI MAINT. — TECHNICIAN SELF CONTROLLER
// ======================================================
// Supports:
// 1. Legacy single-Technician assignments
// 2. New multiple-Technician assignments
// 3. Team Lead identification
// 4. Assigned team member details
// 5. Existing complaint status/history
// ======================================================

const getId = (value) => {
  if (!value) return "";

  return String(value._id || value);
};

// ======================================================
// GET LOGGED-IN TECHNICIAN'S OWN JOBS
// GET /api/maintenance/worker/my-jobs
// ======================================================

exports.getMyJobs = async (req, res) => {
  try {
    // ==========================================
    // LOGGED-IN TECHNICIAN
    // ==========================================

    const technicianId = req.user?._id || req.user?.id;

    if (!technicianId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    if (!mongoose.isValidObjectId(technicianId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Technician ID",
      });
    }

    // ==========================================
    // FETCH ALL ASSIGNED COMPLAINTS
    // ==========================================
    //
    // assignedTo:
    //   Legacy single-Technician assignment
    //   and current Team Lead.
    //
    // assignedTechnicians:
    //   Full team including Team Lead.
    //
    // $or ensures both old and new complaints
    // remain visible to their assigned Technicians.
    // ==========================================

    const complaints = await Complaint.find({
      $or: [
        {
          assignedTo: technicianId,
        },
        {
          assignedTechnicians: technicianId,
        },
      ],
    })

      // Student details
      .populate("createdBy", "name phone email")

      // Existing assigned lead
      .populate(
        "assignedTo",
        "name phone email role department technicianId employeeId shift",
      )

      // All assigned team members
      .populate(
        "assignedTechnicians",
        "name phone email role department technicianId employeeId shift",
      )

      // Preserve existing Technician Dashboard fields
      .select(
        [
          "_id",
          "complaintId",

          "title",
          "description",
          "titleHindi",
          "descriptionHindi",

          "status",
          "statusHistory",

          "priority",
          "category",

          "complaintType",
          "complaintArea",
          "isEmergency",

          "hostel",
          "block",
          "issueLocation",
          "floor",
          "roomNumber",

          "createdBy",

          "assignedTo",
          "assignedTechnicians",
          "assignedBy",
          "assignedAt",
          "workerAssigned",

          "materialRequired",
          "materialDecision",
          "materialStatus",

          "preferredVisitTime",

          "startedAt",
          "completedAt",
          "resolvedAt",
          "deadline",

          "workerRemarks",

          "studentVerified",
          "studentVerification",
          "studentConfirmation",

          "reopenReason",
          "studentReopenReason",
          "reopenNote",

          "createdAt",
          "updatedAt",
          "technicianWorkRound",
          "technicianWorkProgress",
        ].join(" "),
      )

      .sort({
        createdAt: -1,
      })

      .lean();

    // ==========================================
    // NORMALIZE TEAM DETAILS
    // ==========================================
    //
    // Old complaint:
    // assignedTo = one Technician
    // assignedTechnicians = []
    //
    // New complaint:
    // assignedTo = Team Lead
    // assignedTechnicians = all team members
    //
    // Always return a consistent team list.
    // ==========================================

    const normalizedComplaints = complaints.map((complaint) => {
      const lead = complaint.assignedTo;

      const assignedMembers = Array.isArray(complaint.assignedTechnicians)
        ? complaint.assignedTechnicians
        : [];

      // ======================================
      // REMOVE DUPLICATE TECHNICIANS
      // ======================================

      const uniqueMembers = [];
      const seenIds = new Set();

      const allMembers = [lead, ...assignedMembers];

      for (const member of allMembers) {
        if (!member) continue;

        const memberId = getId(member);

        if (!memberId || seenIds.has(memberId)) {
          continue;
        }

        seenIds.add(memberId);

        uniqueMembers.push(member);
      }

      // ======================================
      // CURRENT TECHNICIAN'S TEAM ROLE
      // ======================================

      const leadId = getId(lead);

      const isTeamLead = leadId === String(technicianId);

      const isTeamMember = uniqueMembers.some(
        (member) => getId(member) === String(technicianId),
      );

      // ======================================
      // RESPONSE
      // ======================================

      return {
        ...complaint,

        // Keep original fields intact:
        // assignedTo
        // assignedTechnicians

        // Normalized team details for frontend
        teamMembers: uniqueMembers,

        teamSize: uniqueMembers.length,

        isTeamLead,

        isTeamMember,

        assignmentType: uniqueMembers.length > 1 ? "TEAM" : "SINGLE",

        teamLead: lead || null,
      };
    });

    // ==========================================
    // RESPONSE
    // ==========================================

    return res.status(200).json({
      success: true,

      message: "Assigned complaints fetched successfully",

      count: normalizedComplaints.length,

      complaints: normalizedComplaints,
    });
  } catch (error) {
    console.error("TECHNICIAN MY JOBS ERROR:", error);

    return res.status(500).json({
      success: false,

      message: "Unable to fetch assigned complaints",
    });
  }
};
