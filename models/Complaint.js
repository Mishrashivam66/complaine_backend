"use strict";

const mongoose = require("mongoose");

// =============================================
// AMI MAINT. — COMPLAINT MODEL
// STUDENT + STAFF COMPLAINT SUPPORT
// =============================================

// =============================================
// TIME VALIDATION HELPER
// =============================================

const toMinutes = (value) => {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    return null;
  }

  const [hours, minutes] = value.split(":").map(Number);

  return hours * 60 + minutes;
};

// =============================================
// PREFERRED VISIT TIME SCHEMA
// =============================================

const preferredVisitTimeSchema = new mongoose.Schema(
  {
    startTime: {
      type: String,
      default: "",
      trim: true,
    },

    endTime: {
      type: String,
      default: "",
      trim: true,
    },
  },
  {
    _id: false,
  },
);

// =============================================
// PREFERRED VISIT TIME VALIDATION
// 10:00 AM - 5:00 PM
// MINIMUM 2 HOURS
// =============================================

preferredVisitTimeSchema.pre("validate", function () {
  const { startTime, endTime } = this;

  // Existing complaints without a visit window
  // remain valid.
  //
  // Staff complaints may omit this window.
  // Student complaint controller still requires it.

  if (!startTime && !endTime) {
    return;
  }

  const start = toMinutes(startTime);
  const end = toMinutes(endTime);

  if (
    start === null ||
    end === null ||
    start < 600 ||
    start > 900 ||
    end > 1020 ||
    end - start < 120
  ) {
    this.invalidate(
      "startTime",
      "Preferred visit time must be between 10:00 AM and 5:00 PM with a minimum 2-hour duration.",
    );
  }
});

// =============================================
// MAIN COMPLAINT SCHEMA
// =============================================

const complaintSchema = new mongoose.Schema(
  {
    // =========================================
    // COMPLAINT IDENTIFICATION
    // =========================================

    complaintId: {
      type: String,
      unique: true,
    },

    // =========================================
    // BASIC COMPLAINT DETAILS
    // =========================================

    title: {
      type: String,
      required: true,
      trim: true,
    },

    description: {
      type: String,
      required: true,
    },

    // =========================================
    // HINDI TRANSLATION
    // =========================================

    titleHindi: {
      type: String,
      default: "",
    },

    descriptionHindi: {
      type: String,
      default: "",
    },

    // =========================================
    // COMPLAINT AREA
    // =========================================

    complaintArea: {
      type: String,
      enum: ["HOSTEL", "DEPARTMENT", "CAMPUS"],
      default: "HOSTEL",
    },

    // =========================================
    // LOCATION DETAILS
    // =========================================

    hostel: {
      type: String,
      default: "",
    },

    block: {
      type: String,
      default: "",
    },

    roomNumber: {
      type: String,
      default: "",
    },

    floor: {
      type: String,
      default: "",
    },

    issueLocation: {
      type: String,
      default: "",
    },

    // =========================================
    // CATEGORY AND SUBCATEGORY
    // =========================================

    category: {
      type: String,
      required: true,
    },

    subCategory: {
      type: String,
      default: "",
    },

    // =========================================
    // PRIORITY
    // =========================================

    priority: {
      type: String,
      enum: ["LOW", "MEDIUM", "HIGH", "URGENT"],
      default: "MEDIUM",
    },

    // =========================================
    // COMPLAINT STATUS
    // =========================================

    status: {
      type: String,
      enum: [
        "PENDING",
        "ASSIGNED",
        "IN_PROGRESS",
        "WAITING_MATERIAL",
        "COMPLETED",
        "RESOLVED",
        "CLOSED",
        "REOPENED",
      ],
      default: "PENDING",
    },

    // =========================================
    // COMPLAINT CREATOR
    // STUDENT + STAFF SUPPORT
    // =========================================

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    createdByRole: {
      type: String,
      enum: [
        "STUDENT",
        "MAINTENANCE_MANAGER",
        "WARDEN",
        "TECHNICIAN",
        "WORKER",
        "STORE_MANAGER",
      ],
      default: "STUDENT",
      index: true,
    },

    // =========================================
    // STUDENT REFERENCE
    //
    // STUDENT COMPLAINT:
    // Student ID is required.
    //
    // STAFF COMPLAINT:
    // Student ID is not required.
    // =========================================

    student: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,

      required: function () {
        return this.createdByRole === "STUDENT";
      },
    },

    // =========================================
    // ASSIGNED TECHNICIAN
    // =========================================

    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    // ==========================================
    // MULTI-TECHNICIAN ASSIGNMENT
    // ==========================================

    assignedTechnicians: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
      ],
      default: [],
    },

    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    assignedDepartment: {
      type: String,
      default: "",
    },

    workerAssigned: {
      type: Boolean,
      default: false,
    },

    // =========================================
    // DEADLINE
    // =========================================

    deadline: {
      type: Date,
    },

    // =========================================
    // ESCALATION DETAILS
    // =========================================

    isEscalated: {
      type: Boolean,
      default: false,
    },

    escalationReason: {
      type: String,
      default: "",
    },

    escalatedAt: {
      type: Date,
      default: null,
    },

    // =========================================
    // WORK TIMESTAMPS
    // =========================================

    startedAt: {
      type: Date,
      default: null,
    },

    completedAt: {
      type: Date,
      default: null,
    },

    resolvedAt: {
      type: Date,
      default: null,
    },

    // =========================================
    // TECHNICIAN REMARKS
    // =========================================

    workerRemarks: {
      type: String,
      default: "",
    },

    // =========================================
    // MATERIAL MANAGEMENT
    // =========================================

    materialRequired: {
      type: Boolean,
      default: false,
    },

    materialDecision: {
      type: String,
      enum: ["PENDING", "REQUIRED", "NOT_REQUIRED"],
      default: "PENDING",
    },

    // =========================================
    // LEGACY VISIT AVAILABILITY
    // =========================================

    availableFrom: {
      type: String,
      default: "",
    },

    availableTo: {
      type: String,
      default: "",
    },

    // =========================================
    // LEGACY THREE-SLOT VISIT SYSTEM
    // RETAINED FOR OLD COMPLAINTS
    // =========================================

    preferredVisitSlots: [
      {
        preference: {
          type: Number,
          min: 1,
          max: 3,
        },

        date: {
          type: String,
          default: "",
        },

        startTime: {
          type: String,
          default: "",
        },

        endTime: {
          type: String,
          default: "",
        },
      },
    ],

    // =========================================
    // SINGLE PREFERRED VISIT WINDOW
    //
    // STUDENT:
    // Required by Student complaint controller.
    //
    // STAFF:
    // Optional.
    // =========================================

    preferredVisitTime: {
      type: preferredVisitTimeSchema,
      default: undefined,
    },

    // =========================================
    // MANAGER CONFIRMED VISIT
    // =========================================

    scheduledVisit: {
      date: {
        type: String,
        default: "",
      },

      startTime: {
        type: String,
        default: "",
      },

      endTime: {
        type: String,
        default: "",
      },

      scheduledBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },

      scheduledAt: {
        type: Date,
        default: null,
      },
    },

    // =========================================
    // COMPLAINT IMAGE
    // =========================================

    image: {
      type: String,
      default: "",
    },

    // =========================================
    // GENERAL REMARKS
    // =========================================

    remarks: {
      type: String,
      default: "",
    },

    // =========================================
    // STUDENT SATISFACTION VERIFICATION
    //
    // EXISTING STUDENT CONFIRMATION
    // WORKFLOW REMAINS UNCHANGED
    // =========================================

    studentVerification: {
      decision: {
        type: String,
        enum: ["SATISFIED", "NOT_SATISFIED"],
        default: undefined,
      },

      reason: {
        type: String,
        trim: true,
        default: "",
        maxlength: 800,
      },

      verifiedAt: {
        type: Date,
        default: null,
      },

      verifiedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
    },

    // =========================================
    // REOPEN MANAGEMENT
    // =========================================

    reopenCount: {
      type: Number,
      default: 0,
    },

    reopenReason: {
      type: String,
      default: "",
    },

    // =========================================
    // CLOSURE DETAILS
    // =========================================

    closedAt: {
      type: Date,
      default: null,
    },

    // =========================================
    // STATUS HISTORY
    // =========================================

    statusHistory: [
      {
        status: {
          type: String,
        },

        changedAt: {
          type: Date,
          default: Date.now,
        },

        changedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
      },
    ],
  },
  {
    timestamps: true,
  },
);

// ==========================================
// MULTI-TECHNICIAN WORK PROGRESS
// ==========================================

complaintSchema.add({
  technicianWorkRound: {
    type: Number,
    default: 0,
    min: 0,
  },

  technicianWorkProgress: {
    type: [
      {
        technician: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          required: true,
        },

        round: {
          type: Number,
          required: true,
          default: 0,
        },

        remarks: {
          type: String,
          trim: true,
          required: true,
          minlength: 5,
          maxlength: 1000,
        },

        completedAt: {
          type: Date,
          required: true,
        },
      },
    ],
    default: [],
  },

  // ==========================================
  // TECHNICIAN ASSIGNMENT HISTORY
  // ==========================================

  assignmentHistory: {
    type: [
      {
        previousTeamLead: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          default: null,
        },

        newTeamLead: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          required: true,
        },

        previousTechnicians: [
          {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
          },
        ],

        newTechnicians: [
          {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
          },
        ],

        changedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          required: true,
        },

        changedAt: {
          type: Date,
          default: Date.now,
        },

        status: {
          type: String,
          default: "",
        },
      },
    ],
    default: [],
  },
});

// ==========================================
// MULTI-TECHNICIAN INDEX
// ==========================================

complaintSchema.index({
  assignedTechnicians: 1,
});
// =============================================
// EXPORT COMPLAINT MODEL
// =============================================

module.exports = mongoose.model("Complaint", complaintSchema);
