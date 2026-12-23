"use strict";

const mongoose = require("mongoose");

const Complaint = require("../../models/Complaint");
const User = require("../../models/User");
const Category = require("../../models/Category");
const JobCard = require("../../models/JobCard");
const sendNotification = require("../../utils/sendNotification");

// ==========================================
// CONSTANTS
// ==========================================

const TECH_ROLES = ["TECHNICIAN", "WORKER"];

const SHIFTS = ["DAY", "NIGHT", "24x7"];

const MANAGED_STATUSES = ["ACTIVE", "OFFLINE", "ON_LEAVE"];

const CLOSED_STATUSES = ["RESOLVED", "CLOSED", "REJECTED", "CANCELLED"];

const TECH_COUNTER_ID = "ami_maintenance_technician_id";

// ==========================================
// COMMON HELPERS
// ==========================================

const upper = (value) =>
  String(value ?? "")
    .trim()
    .toUpperCase();

const validId = (value) => mongoose.isValidObjectId(value);

const escapeRegex = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function fail(res, status, message) {
  return res.status(status).json({
    success: false,
    message,
  });
}

function outputUser(user) {
  return {
    _id: user._id,

    technicianId: user.technicianId || "",
    employeeId: user.employeeId || "",

    name: user.name,
    email: user.email,
    phone: user.phone,

    role: user.role,
    department: user.department,
    shift: user.shift,
    status: user.status,

    isActive: user.isActive,
    isDeleted: user.isDeleted,

    currentJobs: user.currentJobs,
    maxJobs: user.maxJobs,
  };
}

// ==========================================
// PERMANENT TECHNICIAN ID GENERATION
// ==========================================

// Format:
// TECH-000001
// TECH-000002

async function generateTechnicianId() {
  const counters = mongoose.connection.db.collection("counters");

  const users = mongoose.connection.db.collection(User.collection.name);

  const existingIds = await users
    .find(
      {
        technicianId: /^TECH-\d+$/,
      },
      {
        projection: {
          technicianId: 1,
        },
      },
    )
    .toArray();

  let highestExisting = 0;

  for (const user of existingIds) {
    const match = /^TECH-(\d+)$/.exec(String(user.technicianId || ""));

    if (!match) continue;

    const sequence = Number(match[1]);

    if (Number.isSafeInteger(sequence) && sequence > highestExisting) {
      highestExisting = sequence;
    }
  }

  await counters.updateOne(
    {
      _id: TECH_COUNTER_ID,
    },
    {
      $setOnInsert: {
        sequence: highestExisting,
      },
    },
    {
      upsert: true,
    },
  );

  for (let attempt = 0; attempt < 10; attempt++) {
    const result = await counters.findOneAndUpdate(
      {
        _id: TECH_COUNTER_ID,
      },
      {
        $inc: {
          sequence: 1,
        },
      },
      {
        returnDocument: "after",
      },
    );

    const counter = result?.value || result;

    const sequence = Number(counter?.sequence);

    if (!Number.isSafeInteger(sequence) || sequence < 1) {
      throw new Error("Failed to generate Technician ID");
    }

    const technicianId = `TECH-${String(sequence).padStart(6, "0")}`;

    const exists = await User.exists({
      technicianId,
    });

    if (!exists) {
      return technicianId;
    }
  }

  throw new Error("Unable to allocate a unique Technician ID");
}

// ==========================================
// SHIFT CONFIGURATION
// ==========================================

function parseHHMM(raw, fallback) {
  const value = String(raw || fallback);

  const match = /^(\d{1,2}):(\d{2})$/.exec(value);

  if (!match) {
    return parseHHMM(fallback, fallback);
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);

  if (hours > 23 || minutes > 59) {
    return parseHHMM(fallback, fallback);
  }

  return hours * 60 + minutes;
}

const SHIFT_WINDOWS = {
  DAY: {
    from: parseHHMM(process.env.TECH_DAY_START, "09:00"),
    to: parseHHMM(process.env.TECH_DAY_END, "17:00"),
  },

  NIGHT: {
    from: parseHHMM(process.env.TECH_NIGHT_START, "21:00"),
    to: parseHHMM(process.env.TECH_NIGHT_END, "05:00"),
  },
};

// ==========================================
// IST TIME HELPERS
// ==========================================

function istMinutes(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  return (
    Number(parts.find((part) => part.type === "hour")?.value || 0) * 60 +
    Number(parts.find((part) => part.type === "minute")?.value || 0)
  );
}

function inWindow(value, start, end) {
  return start < end
    ? value >= start && value < end
    : value >= start || value < end;
}

function isEmergency(complaint) {
  return (
    complaint?.isEmergency === true ||
    upper(complaint?.priority) === "EMERGENCY" ||
    upper(complaint?.complaintType) === "EMERGENCY"
  );
}

// ==========================================
// TECHNICIAN AVAILABILITY
// ==========================================

function availabilityOf(worker) {
  const role = upper(worker.role);
  const status = upper(worker.status);

  const disabled = worker.isActive === false || worker.isDeleted === true;

  const unavailable = status === "ON_LEAVE" || status === "OFFLINE";

  const canWork = role === "TECHNICIAN" && !disabled && !unavailable;

  return {
    availability: disabled
      ? "DISABLED"
      : unavailable
        ? status
        : status === "BUSY"
          ? "BUSY"
          : "AVAILABLE",

    // Existing scheduling policy preserved.
    // Offline / on-leave technicians blocked.

    canScheduleAssignment: canWork,
    canAssignNow: canWork,
    canStartNow: canWork,
  };
}

// ==========================================
// MULTI-TECHNICIAN MEMBERSHIP FILTER
// ==========================================

// Supports both old single-assignment
// complaints and new team assignments.

const assignmentMemberFilter = (technicianId) => ({
  $or: [
    {
      assignedTo: technicianId,
    },
    {
      assignedTechnicians: technicianId,
    },
  ],
});

// ==========================================
// OPEN ASSIGNED COMPLAINTS
// ==========================================

const openAssignedFilter = (technicianId) => ({
  ...assignmentMemberFilter(technicianId),

  status: {
    $nin: CLOSED_STATUSES,
  },
});

// ==========================================
// ACTIVE CATEGORY LOOKUP
// ==========================================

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

// ==========================================
// FIND EXISTING TECHNICIAN
// ==========================================

async function findTechnician(id) {
  if (!validId(id)) {
    return null;
  }

  return User.findOne({
    _id: id,

    role: {
      $in: TECH_ROLES,
    },

    isDeleted: {
      $ne: true,
    },
  });
}

// ==========================================
// SAFE NOTIFICATIONS
// ==========================================

async function notifySafely(data) {
  try {
    await sendNotification(data);
  } catch (error) {
    console.error("MAINTENANCE NOTIFICATION ERROR:", error);
  }
}

// ==========================================
// GET ALL MAINTENANCE COMPLAINTS
// ==========================================

exports.getComplaintsForAssignment = async (_req, res) => {
  try {
    const complaints = await Complaint.find({})
      .populate("createdBy", "name email phone")
      .populate(
        "assignedTo",
        "name email phone department shift technicianId employeeId",
      )
      .populate(
        "assignedTechnicians",
        "name email phone department shift technicianId employeeId",
      )
      .sort({
        createdAt: -1,
      });

    return res.json({
      success: true,
      count: complaints.length,
      complaints,
    });
  } catch (error) {
    console.error("GET MAINTENANCE COMPLAINTS ERROR:", error);

    return fail(res, 500, "Failed to fetch complaints");
  }
};

// ==========================================
// GET TECHNICIANS
// ==========================================

exports.getWorkers = async (_req, res) => {
  try {
    const users = await User.find({
      role: {
        $in: TECH_ROLES,
      },

      isDeleted: {
        $ne: true,
      },
    })
      .select(
        "name email phone role department " +
          "shift status isActive isDeleted " +
          "currentJobs maxJobs technicianId employeeId",
      )
      .sort({
        name: 1,
      })
      .lean();

    const workers = users.map((user) => ({
      ...user,
      ...availabilityOf(user),
    }));

    return res.json({
      success: true,
      count: workers.length,
      workers,
    });
  } catch (error) {
    console.error("GET TECHNICIANS ERROR:", error);

    return fail(res, 500, "Failed to fetch Technicians");
  }
};

// ==========================================
// CREATE TECHNICIAN LOGIN ACCOUNT
// ==========================================

exports.createWorker = async (req, res) => {
  try {
    const {
      name,
      email,
      phone,
      password,
      category,
      shift = "DAY",
    } = req.body || {};

    const cleanName = String(name || "").trim();

    const cleanEmail = String(email || "")
      .trim()
      .toLowerCase();

    const cleanPhone = String(phone || "").replace(/\s/g, "");

    if (
      !cleanName ||
      !cleanEmail ||
      !cleanPhone ||
      typeof password !== "string"
    ) {
      return fail(res, 400, "Name, email, phone and password are required");
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return fail(res, 400, "Invalid email address");
    }

    if (!/^\+?\d{10,15}$/.test(cleanPhone)) {
      return fail(res, 400, "Invalid mobile number");
    }

    if (password.length < 8) {
      return fail(res, 400, "Password must contain at least 8 characters");
    }

    if (!SHIFTS.includes(shift)) {
      return fail(res, 400, "Invalid shift");
    }

    const categoryMaster = await activeCategory(category);

    if (!categoryMaster) {
      return fail(
        res,
        400,
        "Select an active Admin-created Maintenance category",
      );
    }

    const duplicateEmail = await User.exists({
      email: cleanEmail,
    });

    if (duplicateEmail) {
      return fail(res, 409, "Email already registered");
    }

    const duplicatePhone = await User.exists({
      phone: cleanPhone,

      role: {
        $in: TECH_ROLES,
      },

      isDeleted: {
        $ne: true,
      },
    });

    if (duplicatePhone) {
      return fail(res, 409, "Technician mobile number already registered");
    }

    // Generate a permanent Technician ID.

    const technicianId = await generateTechnicianId();

    // Password hashing handled by User model.

    const technician = await User.create({
      name: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      password,

      technicianId,

      role: "TECHNICIAN",

      department: categoryMaster.categoryName,

      designation: "Maintenance Technician",

      shift,

      status: "ACTIVE",

      currentJobs: 0,
      maxJobs: 10,

      isActive: true,
      isDeleted: false,
      isApproved: true,
      isVerified: true,
    });

    return res.status(201).json({
      success: true,

      accountCreated: true,
      loginCreated: true,

      message: "Technician account created successfully",

      worker: outputUser(technician),
    });
  } catch (error) {
    if (error?.code === 11000) {
      return fail(
        res,
        409,
        "Email, mobile or Technician ID already registered",
      );
    }

    console.error("CREATE TECHNICIAN ERROR:", error);

    return fail(res, 500, "Failed to create Technician account");
  }
};

// ==========================================
// UPGRADE LEGACY WORKER LOGIN
// ==========================================

exports.activateLegacyTechnicianLogin = async (req, res) => {
  try {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();

    const password = req.body?.password;

    if (!validId(req.params.id)) {
      return fail(res, 400, "Invalid Worker ID");
    }

    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== "string" ||
      password.length < 8
    ) {
      return fail(
        res,
        400,
        "Valid email and password (8+ characters) required",
      );
    }

    const worker = await User.findOne({
      _id: req.params.id,

      role: "WORKER",

      isDeleted: {
        $ne: true,
      },
    });

    if (!worker) {
      return fail(res, 404, "Legacy Worker not found");
    }

    const existingEmail = await User.exists({
      email,

      _id: {
        $ne: worker._id,
      },
    });

    if (existingEmail) {
      return fail(res, 409, "Email is already in use");
    }

    // Preserve existing MongoDB User ID.

    worker.email = email;
    worker.password = password;
    worker.role = "TECHNICIAN";

    worker.isVerified = true;
    worker.isApproved = true;

    worker.designation = "Maintenance Technician";

    if (!worker.technicianId) {
      worker.technicianId = await generateTechnicianId();
    }

    await worker.save();

    return res.json({
      success: true,

      message: "Legacy Worker upgraded. Existing assignment IDs preserved.",

      worker: outputUser(worker),
    });
  } catch (error) {
    if (error?.code === 11000) {
      return fail(res, 409, "Email or Technician ID already in use");
    }

    console.error("UPGRADE WORKER ERROR:", error);

    return fail(res, 500, "Failed to upgrade Worker");
  }
};

// ==========================================
// UPDATE TECHNICIAN
// ==========================================

exports.updateWorker = async (req, res) => {
  try {
    const technician = await findTechnician(req.params.id);

    if (!technician) {
      return fail(res, 404, "Technician not found");
    }

    const { name, phone, category, department, shift } = req.body || {};

    // NAME

    if (name !== undefined) {
      if (!String(name).trim()) {
        return fail(res, 400, "Name cannot be empty");
      }

      technician.name = String(name).trim();
    }

    // PHONE

    if (phone !== undefined) {
      const cleanPhone = String(phone).replace(/\s/g, "");

      if (!/^\+?\d{10,15}$/.test(cleanPhone)) {
        return fail(res, 400, "Invalid mobile number");
      }

      const duplicatePhone = await User.exists({
        _id: {
          $ne: technician._id,
        },

        phone: cleanPhone,

        role: {
          $in: TECH_ROLES,
        },

        isDeleted: {
          $ne: true,
        },
      });

      if (duplicatePhone) {
        return fail(res, 409, "Mobile number already in use");
      }

      technician.phone = cleanPhone;
    }

    // CATEGORY / DEPARTMENT

    if (category !== undefined || department !== undefined) {
      const master = await activeCategory(category ?? department);

      if (!master) {
        return fail(res, 400, "Select an active Admin-created category");
      }

      if (upper(technician.department) !== upper(master.categoryName)) {
        const openCount = await Complaint.countDocuments(
          openAssignedFilter(technician._id),
        );

        if (openCount) {
          return fail(
            res,
            409,
            "Complete or reassign active jobs before changing Technician category",
          );
        }
      }

      technician.department = master.categoryName;
    }

    // SHIFT

    if (shift !== undefined) {
      if (!SHIFTS.includes(shift)) {
        return fail(res, 400, "Invalid shift");
      }

      technician.shift = shift;
    }

    // Do not modify User._id
    // or permanent technicianId.

    await technician.save();

    return res.json({
      success: true,
      message: "Technician updated",

      worker: outputUser(technician),
    });
  } catch (error) {
    console.error("UPDATE TECHNICIAN ERROR:", error);

    return fail(res, 500, "Failed to update Technician");
  }
};

// ==========================================
// UPDATE TECHNICIAN STATUS
// ==========================================

exports.updateWorkerStatus = async (req, res) => {
  try {
    const technician = await findTechnician(req.params.id);

    if (!technician) {
      return fail(res, 404, "Technician not found");
    }

    const status = upper(req.body?.status);

    if (!MANAGED_STATUSES.includes(status)) {
      return fail(res, 400, "Allowed statuses: ACTIVE, OFFLINE, ON_LEAVE");
    }

    if (technician.isActive === false && status === "ACTIVE") {
      return fail(res, 409, "Archived account cannot be activated");
    }

    technician.status = status;

    await technician.save();

    return res.json({
      success: true,

      message: "Technician status updated",

      worker: outputUser(technician),
    });
  } catch (error) {
    console.error("UPDATE TECHNICIAN STATUS ERROR:", error);

    return fail(res, 500, "Status update failed");
  }
};

// ==========================================
// ARCHIVE TECHNICIAN
// ==========================================

exports.deleteWorker = async (req, res) => {
  try {
    const technician = await findTechnician(req.params.id);

    if (!technician) {
      return fail(res, 404, "Technician not found");
    }

    const [openComplaints, openCards] = await Promise.all([
      Complaint.countDocuments(openAssignedFilter(technician._id)),

      JobCard.countDocuments({
        assignedWorker: technician._id,

        isCompleted: {
          $ne: true,
        },
      }),
    ]);

    if (openComplaints || openCards) {
      return fail(
        res,
        409,
        "Reassign or finish open assignments before archiving Technician",
      );
    }

    technician.isActive = false;
    technician.isDeleted = true;
    technician.status = "OFFLINE";

    technician.deletedAt = new Date();

    technician.deletedBy = req.user?._id || req.user?.id || null;

    await technician.save();

    return res.json({
      success: true,

      message: "Technician archived; history preserved",
    });
  } catch (error) {
    console.error("ARCHIVE TECHNICIAN ERROR:", error);

    return fail(res, 500, "Failed to archive Technician");
  }
};

// ==========================================
// ASSIGN EXISTING TECHNICIANS
// SINGLE + MULTIPLE SUPPORT
// ==========================================

exports.assignWorker = async (req, res) => {
  try {
    const { complaintId, workerId, workerIds } = req.body || {};

    // ======================================
    // VALIDATE COMPLAINT ID
    // ======================================

    if (!validId(complaintId)) {
      return fail(res, 400, "Valid Complaint ID required");
    }

    // ======================================
    // BACKWARD COMPATIBILITY
    // ======================================

    // Old format:
    // { complaintId, workerId }
    //
    // New format:
    // { complaintId, workerIds: [id1, id2] }

    if (workerIds !== undefined && !Array.isArray(workerIds)) {
      return fail(res, 400, "workerIds must be an array");
    }

    const requestedIds = workerIds !== undefined ? workerIds : [workerId];

    if (!requestedIds.length || requestedIds.some((id) => !validId(id))) {
      return fail(res, 400, "Select at least one valid Technician");
    }

    const uniqueIds = [
      ...new Set(requestedIds.map((id) => String(id).toLowerCase())),
    ];

    if (uniqueIds.length !== requestedIds.length) {
      return fail(res, 400, "Duplicate Technician IDs are not allowed");
    }

    // ======================================
    // FIND COMPLAINT
    // ======================================

    const complaint = await Complaint.findById(complaintId).populate(
      "createdBy",
      "name phone email",
    );

    if (!complaint) {
      return fail(res, 404, "Complaint not found");
    }

    const existingTeam = complaint.assignedTechnicians || [];

    if (
      complaint.assignedTo ||
      complaint.workerAssigned === true ||
      existingTeam.length > 0
    ) {
      return fail(
        res,
        409,
        "Complaint already assigned; use reassignment flow",
      );
    }

    if (!["PENDING", "REOPENED"].includes(upper(complaint.status))) {
      return fail(res, 409, "Complaint is not eligible for assignment");
    }

    // ======================================
    // CATEGORY MASTER CHECK
    // ======================================

    const master = await activeCategory(complaint.category);

    if (!master) {
      return fail(
        res,
        409,
        `Complaint category '${complaint.category}' is not active in Admin Master. Review legacy category data.`,
      );
    }

    // ======================================
    // GET ALL SELECTED TECHNICIANS
    // ======================================

    const users = await User.find({
      _id: {
        $in: uniqueIds,
      },

      role: {
        $in: TECH_ROLES,
      },

      isDeleted: {
        $ne: true,
      },
    });

    const usersById = new Map(users.map((user) => [String(user._id), user]));

    const technicians = uniqueIds.map((id) => usersById.get(id));

    if (technicians.some((technician) => !technician)) {
      return fail(res, 404, "One or more Technicians were not found");
    }

    // ======================================
    // VALIDATE EACH TECHNICIAN
    // ======================================

    const duties = [];

    for (const technician of technicians) {
      if (upper(technician.role) !== "TECHNICIAN") {
        return fail(
          res,
          409,
          `Upgrade legacy Worker '${technician.name}' to Technician before assigning jobs`,
        );
      }

      // ======================================
      // MIXED-CATEGORY TECHNICIAN ASSIGNMENT
      // ======================================

      // Complaint category and Technician department
      // are allowed to be different.

      // Validate Technician's own department.

      const technicianCategory = await activeCategory(technician.department);

      if (!technicianCategory) {
        return fail(
          res,
          409,
          `Technician '${technician.name}' does not belong to an active Maintenance category`,
        );
      }

      const duty = availabilityOf(technician);

      if (!duty.canScheduleAssignment) {
        return fail(
          res,
          409,
          `Technician '${technician.name}' cannot be assigned: ${duty.availability}`,
        );
      }

      const maxJobs = Number.isInteger(technician.maxJobs)
        ? technician.maxJobs
        : 10;

      const openJobs = await Complaint.countDocuments(
        openAssignedFilter(technician._id),
      );

      if (openJobs >= maxJobs) {
        return fail(
          res,
          409,
          `Technician '${technician.name}' has reached maximum open jobs`,
        );
      }

      duties.push(duty);
    }

    // ======================================
    // SCHEMA STATUS CHECK
    // ======================================

    const statuses = Complaint.schema.path("status")?.enumValues || [];

    if (statuses.length && !statuses.includes("ASSIGNED")) {
      return fail(res, 500, "Complaint schema status enum is missing ASSIGNED");
    }

    // ======================================
    // IDENTIFY TEAM LEAD
    // ======================================

    const managerId = req.user?._id || req.user?.id;

    const lead = technicians[0];

    const now = new Date();

    // ======================================
    // ATOMIC TEAM ASSIGNMENT
    // ======================================

    // Single update:
    // - assignedTo stores team lead
    // - assignedTechnicians stores full team
    // - preserves old clients

    const assigned = await Complaint.findOneAndUpdate(
      {
        _id: complaint._id,

        status: complaint.status,

        assignedTo: null,

        workerAssigned: {
          $ne: true,
        },

        "assignedTechnicians.0": {
          $exists: false,
        },
      },
      {
        $set: {
          assignedTo: lead._id,

          assignedTechnicians: technicians.map((technician) => technician._id),

          assignedBy: managerId,

          workerAssigned: true,

          status: "ASSIGNED",
        },

        $push: {
          statusHistory: {
            status: "ASSIGNED",

            changedBy: managerId,

            changedAt: now,
          },
        },
      },
      {
        new: true,
        runValidators: true,
      },
    );

    if (!assigned) {
      return fail(res, 409, "Complaint changed; refresh and retry");
    }

    // ======================================
    // NOTIFY ALL TECHNICIANS
    // ======================================

    await Promise.allSettled([
      ...technicians.map((technician) =>
        notifySafely({
          receiver: technician._id,

          sender: managerId,

          title: "New Maintenance Job Assigned",

          message:
            `Complaint ${assigned.complaintId} ` + `is assigned to your team.`,

          type: "WORKER_ASSIGN",

          relatedComplaint: assigned._id,

          actionUrl: "/technician/dashboard",
        }),
      ),

      // Notify complaint creator once.

      ...(complaint.createdBy?._id
        ? [
            notifySafely({
              receiver: complaint.createdBy._id,

              sender: managerId,

              title: "Technician Team Assigned",

              message:
                `${technicians.length} Technician(s) ` +
                `assigned to complaint ${assigned.complaintId}.`,

              type: "STATUS_UPDATE",

              relatedComplaint: assigned._id,

              actionUrl: "/dashboard",
            }),
          ]
        : []),
    ]);

    // ======================================
    // RESPONSE
    // ======================================

    return res.json({
      success: true,

      message: `${technicians.length} Technician(s) assigned successfully`,

      complaint: {
        _id: assigned._id,

        complaintId: assigned.complaintId,

        assignedTo: lead._id,

        assignedTechnicians: assigned.assignedTechnicians,

        workerAssigned: true,

        status: assigned.status,

        materialDecision: assigned.materialDecision,

        materialRequired: assigned.materialRequired,
      },

      // Old response: lead Technician.

      technician: {
        _id: lead._id,

        technicianId: lead.technicianId || "",

        employeeId: lead.employeeId || "",

        name: lead.name,

        department: lead.department || "",

        availability: duties[0].availability,

        canStartNow: duties[0].canStartNow,
      },
      // New response: whole team.
      technicians: technicians.map((technician, index) => ({
        _id: technician._id,

        name: technician.name,

        technicianId: technician.technicianId || "",

        employeeId: technician.employeeId || "",

        department: technician.department || "",

        isLead: index === 0,

        availability: duties[index].availability,

        canStartNow: duties[index].canStartNow,
      })),
    });
  } catch (error) {
    console.error("ASSIGN TECHNICIANS ERROR:", error);

    if (error?.name === "ValidationError" || error?.name === "CastError") {
      return fail(res, 400, error.message);
    }

    return fail(res, 500, "Failed to assign Technicians");
  }
};

// ==========================================
// TECHNICIAN STARTS ASSIGNED WORK
// SUPPORTS ALL TEAM MEMBERS
// ==========================================

exports.startMyWork = async (req, res) => {
  try {
    const technicianId = req.user?._id || req.user?.id;

    const complaintId = req.params.complaintId;

    if (!validId(technicianId) || !validId(complaintId)) {
      return fail(res, 400, "Invalid Technician or Complaint ID");
    }

    // ======================================
    // VALIDATE LOGGED-IN TECHNICIAN
    // ======================================

    const technician = await User.findOne({
      _id: technicianId,

      role: "TECHNICIAN",

      isActive: {
        $ne: false,
      },

      isDeleted: {
        $ne: true,
      },
    });

    if (!technician) {
      return fail(res, 403, "Active Technician account required");
    }

    // ======================================
    // CHECK TEAM MEMBERSHIP
    // ======================================

    const complaint = await Complaint.findOne({
      _id: complaintId,

      ...assignmentMemberFilter(technician._id),
    });

    if (!complaint) {
      return fail(res, 404, "Job not assigned to your account");
    }

    // ======================================
    // VALIDATE JOB STATUS
    // ======================================

    const current = upper(complaint.status);

    if (!["ASSIGNED", "IN_PROGRESS"].includes(current)) {
      return fail(res, 409, "Only ASSIGNED or IN_PROGRESS jobs can be started");
    }

    const duty = availabilityOf(technician);

    if (!duty.canStartNow) {
      return fail(
        res,
        409,
        `Cannot start job during ${duty.availability}. Contact Maintenance Manager.`,
      );
    }

    // ======================================
    // TEAM WORK ALREADY STARTED
    // ======================================

    // Shared complaint status.
    // If another member started the job,
    // return success without changing status.

    if (current === "IN_PROGRESS") {
      return res.json({
        success: true,

        message: "Team job is already in progress",

        complaint: {
          _id: complaint._id,

          complaintId: complaint.complaintId,

          status: complaint.status,

          startedAt: complaint.startedAt,
        },
      });
    }

    // ======================================
    // START TEAM WORK
    // ======================================

    const startedAt = new Date();

    const started = await Complaint.findOneAndUpdate(
      {
        _id: complaint._id,

        ...assignmentMemberFilter(technician._id),

        status: "ASSIGNED",
      },
      {
        $set: {
          status: "IN_PROGRESS",

          startedAt,
        },

        $push: {
          statusHistory: {
            status: "IN_PROGRESS",

            changedBy: technician._id,

            changedAt: startedAt,
          },
        },
      },
      {
        new: true,
        runValidators: true,
      },
    );

    if (!started) {
      const currentJob = await Complaint.findOne({
        _id: complaint._id,

        ...assignmentMemberFilter(technician._id),
      });

      if (upper(currentJob?.status) === "IN_PROGRESS") {
        return res.json({
          success: true,

          message: "Team job is already in progress",

          complaint: {
            _id: currentJob._id,

            complaintId: currentJob.complaintId,

            status: currentJob.status,

            startedAt: currentJob.startedAt,
          },
        });
      }

      return fail(res, 409, "Job status changed; refresh and retry");
    }

    // ======================================
    // UPDATE TECHNICIAN STATUS
    // ======================================

    if (technician.status === "ACTIVE") {
      await User.updateOne(
        {
          _id: technician._id,

          status: "ACTIVE",
        },
        {
          $set: {
            status: "BUSY",
          },
        },
      );
    }

    return res.json({
      success: true,

      message: "Team work started successfully",

      complaint: {
        _id: started._id,

        complaintId: started.complaintId,

        status: started.status,

        startedAt: started.startedAt,
      },
    });
  } catch (error) {
    console.error("START TECHNICIAN WORK ERROR:", error);

    return fail(res, 500, "Failed to start work");
  }
};
