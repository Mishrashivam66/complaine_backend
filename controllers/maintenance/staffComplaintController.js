"use strict";

const crypto = require("crypto");

const Complaint = require("../../models/Complaint");
const User = require("../../models/User");
const sendNotification = require("../../utils/sendNotification");

const {
  loadComplaintFormCatalog,
} = require("../student/complaintFormConfigController");

// ==========================================
// AMI MAINT. - STAFF COMPLAINT CONTROLLER
// ==========================================

const ALLOWED_ROLES = [
  "MAINTENANCE_MANAGER",
  "WARDEN",
  "TECHNICIAN",
  "WORKER",
  "STORE_MANAGER",
];

const VALID_PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"];

// ==========================================
// COMMON HELPERS
// ==========================================

const text = (value) => String(value ?? "").trim();

const upper = (value) => text(value).toUpperCase();

const normalize = (value) => upper(value).replace(/[^A-Z0-9]/g, "");

function errorResponse(res, status, message) {
  return res.status(status).json({
    success: false,
    message,
  });
}

// ==========================================
// HOSTEL NORMALIZATION
// ==========================================

function hostelKey(value) {
  const raw = upper(value);

  const code = raw.match(/\bH\d+[A-Z]?\b/);

  if (code) {
    return code[0];
  }

  return normalize(raw).replace(/^(BOYS|GIRLS|FACULTY|STAFF)?HOSTEL/, "");
}

// ==========================================
// WARDEN HOSTEL PERMISSION
// ==========================================

function wardenCanUseHostel(warden, place) {
  const assignedHostel = hostelKey(warden.assignedHostel);

  if (!assignedHostel) {
    return false;
  }

  const allowedHostels = [place.code, place.name]
    .filter(Boolean)
    .map((value) => hostelKey(value));

  return allowedHostels.includes(assignedHostel);
}

// ==========================================
// PREFERRED VISIT TIME
// OPTIONAL FOR STAFF COMPLAINTS
// ==========================================

function validateVisitTime(value) {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid preferred visit time");
  }

  const startTime = text(value.startTime);
  const endTime = text(value.endTime);

  const pattern = /^([01]\d|2[0-3]):[0-5]\d$/;

  if (!pattern.test(startTime) || !pattern.test(endTime)) {
    throw new Error("Use HH:mm time format");
  }

  const minutes = (time) => {
    const [hour, minute] = time.split(":").map(Number);

    return hour * 60 + minute;
  };

  const start = minutes(startTime);
  const end = minutes(endTime);

  if (start < 600 || start > 900 || end > 1020 || end - start < 120) {
    throw new Error(
      "Preferred visit window must be between 10 AM and 5 PM, minimum 2 hours",
    );
  }

  return {
    startTime,
    endTime,
  };
}

// ==========================================
// SAFE NOTIFICATION
// ==========================================

async function notifySafe(data) {
  try {
    await sendNotification(data);
  } catch (error) {
    console.error("STAFF COMPLAINT NOTIFICATION ERROR:", error.message);
  }
}

// ==========================================
// CREATE STAFF COMPLAINT
// ==========================================

exports.createStaffComplaint = async (req, res) => {
  try {
    // ======================================
    // 1. AUTHENTICATED USER
    // ======================================

    const creatorId = req.user?._id || req.user?.id;

    if (!creatorId) {
      return errorResponse(res, 401, "Login required");
    }

    const creator = await User.findById(creatorId)
      .select("name role assignedHostel isActive isDeleted")
      .lean();

    if (!creator) {
      return errorResponse(res, 404, "Staff account not found");
    }

    if (creator.isActive === false || creator.isDeleted === true) {
      return errorResponse(res, 403, "Staff account is inactive");
    }

    const role = upper(creator.role);

    if (!ALLOWED_ROLES.includes(role)) {
      return errorResponse(
        res,
        403,
        "You are not authorized to create staff complaints",
      );
    }

    // ======================================
    // 2. REQUEST DETAILS
    // ======================================

    const body = req.body || {};

    const title = text(body.title);
    const description = text(body.description);
    const issueLocation = text(body.issueLocation);
    const subCategory = text(body.subCategory || title);

    const roomNumber = text(body.roomNumber);
    const floor = text(body.floor);

    if (!title || title.length > 150) {
      return errorResponse(
        res,
        400,
        "Enter complaint title (maximum 150 characters)",
      );
    }

    if (description.length < 10 || description.length > 1500) {
      return errorResponse(
        res,
        400,
        "Description must be 10 to 1500 characters",
      );
    }

    if (!issueLocation || issueLocation.length > 200) {
      return errorResponse(
        res,
        400,
        "Enter exact issue location (maximum 200 characters)",
      );
    }

    if (
      subCategory.length > 150 ||
      roomNumber.length > 100 ||
      floor.length > 100
    ) {
      return errorResponse(res, 400, "Some complaint details are too long");
    }

    // ======================================
    // 3. LOCATION KEY VALIDATION
    // ======================================

    const locationMatch = /^(HOSTEL|BLOCK|OTHER):([a-f\d]{24})$/i.exec(
      text(body.locationKey),
    );

    if (!locationMatch) {
      return errorResponse(res, 400, "Select a valid Admin-created location");
    }

    const locationType = upper(locationMatch[1]);

    const locationId = locationMatch[2].toLowerCase();

    // ======================================
    // 4. LOAD ADMIN MASTER DATA
    // ======================================

    const catalog = await loadComplaintFormCatalog();

    const locations = {
      HOSTEL: catalog.hostels || [],
      BLOCK: catalog.academicBlocks || [],
      OTHER: catalog.otherLocations || [],
    };

    const selectedLocation = (locations[locationType] || []).find(
      (location) => text(location.id).toLowerCase() === locationId,
    );

    if (!selectedLocation) {
      return errorResponse(res, 400, "Location not found or inactive");
    }

    // ======================================
    // 5. WARDEN RESTRICTION
    // ======================================

    if (role === "WARDEN") {
      if (locationType !== "HOSTEL") {
        return errorResponse(
          res,
          403,
          "Warden can create complaints only for the assigned hostel",
        );
      }

      if (!wardenCanUseHostel(creator, selectedLocation)) {
        return errorResponse(
          res,
          403,
          "This hostel is not assigned to your account",
        );
      }
    }

    // ======================================
    // 6. VALIDATE CATEGORY
    // ======================================

    const category = (catalog.categories || []).find(
      (item) => normalize(item.name) === normalize(body.category),
    );

    if (!category) {
      return errorResponse(
        res,
        400,
        "Select a valid Admin-created maintenance category",
      );
    }

    const categoryPriority = upper(category.priority);

    const priority = VALID_PRIORITIES.includes(categoryPriority)
      ? categoryPriority
      : "MEDIUM";

    // ======================================
    // 7. COMPLAINT AREA
    // ======================================

    const complaintArea =
      locationType === "HOSTEL"
        ? "HOSTEL"
        : locationType === "BLOCK"
          ? "DEPARTMENT"
          : "CAMPUS";

    if (body.complaintArea && upper(body.complaintArea) !== complaintArea) {
      return errorResponse(res, 400, "Complaint area does not match location");
    }

    // ======================================
    // 8. PREFERRED VISIT TIME
    // ======================================

    let preferredVisitTime = null;

    try {
      preferredVisitTime = validateVisitTime(body.preferredVisitTime);
    } catch (error) {
      return errorResponse(res, 400, error.message);
    }

    // ======================================
    // 9. PREPARE COMPLAINT DATA
    // ======================================

    const complaintData = {
      title,
      description,
      subCategory,

      category: category.name,
      priority,

      complaintArea,

      issueLocation,

      hostel: "",
      block: "",
      roomNumber,
      floor,

      assignedDepartment: "",

      createdBy: creator._id,
      createdByRole: role,

      // Non-student complaints do not require student ID.
      student: null,

      status: "PENDING",
      workerAssigned: false,

      materialRequired: false,
      materialDecision: "PENDING",

      deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),

      statusHistory: [
        {
          status: "PENDING",
          changedBy: creator._id,
          changedAt: new Date(),
        },
      ],
    };

    // ======================================
    // 10. OPTIONAL VISIT TIME
    // ======================================

    if (preferredVisitTime) {
      complaintData.preferredVisitTime = preferredVisitTime;

      complaintData.availableFrom = preferredVisitTime.startTime;

      complaintData.availableTo = preferredVisitTime.endTime;

      complaintData.preferredVisitSlots = [];
    }

    // ======================================
    // 11. HOSTEL LOCATION
    // ======================================

    if (locationType === "HOSTEL") {
      complaintData.hostel = text(
        selectedLocation.code || selectedLocation.name,
      );
    }

    // ======================================
    // 12. ACADEMIC BLOCK LOCATION
    // ======================================

    if (locationType === "BLOCK") {
      complaintData.block = text(
        selectedLocation.code || selectedLocation.name,
      );
    }

    // ======================================
    // 13. OTHER LOCATION
    // ======================================

    if (locationType === "OTHER") {
      const areas = Array.isArray(selectedLocation.areas)
        ? selectedLocation.areas
        : [];

      if (areas.length > 0) {
        const prefix = `${selectedLocation.name} - `;

        const requestedArea = issueLocation
          .toLowerCase()
          .startsWith(prefix.toLowerCase())
          ? issueLocation.slice(prefix.length)
          : issueLocation;

        const matchedArea = areas.find(
          (area) => normalize(area) === normalize(requestedArea),
        );

        if (!matchedArea) {
          return errorResponse(
            res,
            400,
            "Select an Admin-created area inside the location",
          );
        }

        complaintData.issueLocation = `${selectedLocation.name} - ${matchedArea}`;
      } else {
        complaintData.issueLocation = `${selectedLocation.name} - ${issueLocation}`;
      }
    }

    // ======================================
    // 14. SAVE COMPLAINT
    // ======================================

    let complaint = null;

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        complaint = await Complaint.create({
          ...complaintData,

          complaintId: `CMP-${crypto.randomInt(100000, 1000000)}`,
        });

        break;
      } catch (error) {
        if (error.code !== 11000 || attempt === 4) {
          throw error;
        }
      }
    }

    // ======================================
    // 15. NOTIFY CREATOR
    // ======================================

    const creatorActionUrl =
      role === "MAINTENANCE_MANAGER"
        ? "/maintenance/complaints"
        : role === "WARDEN"
          ? "/warden/complaints"
          : role === "STORE_MANAGER"
            ? "/store/dashboard"
            : "/technician/dashboard";

    await notifySafe({
      receiver: creator._id,
      sender: creator._id,

      title: "Complaint Submitted",

      message: `${complaint.complaintId} created successfully.`,

      type: "COMPLAINT",
      priority,

      relatedComplaint: complaint._id,
      relatedId: complaint._id,
      relatedModel: "Complaint",

      actionUrl: creatorActionUrl,
    });

    // ======================================
    // 16. NOTIFY MAINTENANCE MANAGERS
    // ======================================

    const managers = await User.find({
      role: "MAINTENANCE_MANAGER",

      isActive: { $ne: false },
      isDeleted: { $ne: true },

      _id: { $ne: creator._id },
    })
      .select("_id")
      .lean();

    await Promise.allSettled(
      managers.map((manager) =>
        notifySafe({
          receiver: manager._id,
          sender: creator._id,

          title: "New Maintenance Complaint",

          message:
            `${creator.name || role} created ` +
            `${complaint.complaintId}: ${title}`,

          type: "COMPLAINT",
          priority,

          relatedComplaint: complaint._id,
          relatedId: complaint._id,
          relatedModel: "Complaint",

          actionUrl: "/maintenance/complaints",
        }),
      ),
    );

    // ======================================
    // 17. SUCCESS
    // ======================================

    return res.status(201).json({
      success: true,

      message: "Complaint created successfully",

      complaint,
    });
  } catch (error) {
    console.error("CREATE STAFF COMPLAINT ERROR:", error);

    if (error.name === "ValidationError") {
      return errorResponse(res, 400, error.message);
    }

    return errorResponse(res, 500, "Unable to create staff complaint");
  }
};
