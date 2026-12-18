"use strict";

const express = require("express");
const router = express.Router();

// ==========================================
// STUDENT COMPLAINT CONTROLLER
// ==========================================

const {
  createComplaint,
  getAllComplaints,
  getMyComplaints,
  getComplaintById,
  updateComplaintStatus,
  assignComplaint,
  reopenComplaint,
} = require("../../controllers/student/complaintController");

// ==========================================
// STAFF COMPLAINT CONTROLLER - NEW
// ==========================================

const {
  createStaffComplaint,
} = require("../../controllers/maintenance/staffComplaintController");

// ==========================================
// COMPLAINT FORM CONFIG
// ==========================================

const {
  getStaffComplaintFormConfig,
} = require("../../controllers/student/complaintFormConfigController");

// ==========================================
// AUTH MIDDLEWARE
// ==========================================

const { protect, authorizeRoles } = require("../../middleware/authMiddleware");

// ==========================================
// STUDENT COMPLAINT ACCESS
// ==========================================

const requireStudentComplaintAccess = require("../../middleware/requireStudentComplaintAccess");

// ==========================================
// 1. STUDENT CREATE COMPLAINT
// EXISTING - UNCHANGED
// ==========================================

router.post(
  "/create",
  protect,
  authorizeRoles("STUDENT"),
  requireStudentComplaintAccess,
  createComplaint,
);

// ==========================================
// 2. STAFF CREATE COMPLAINT - NEW
// ==========================================

router.post(
  "/staff/create",
  protect,
  authorizeRoles("MAINTENANCE_MANAGER", "WARDEN", "TECHNICIAN", "WORKER"),
  createStaffComplaint,
);

// ==========================================
// 3. STAFF COMPLAINT FORM CONFIG
// ==========================================

router.get(
  "/staff/form-config",
  protect,
  authorizeRoles("MAINTENANCE_MANAGER", "WARDEN", "TECHNICIAN", "WORKER"),
  getStaffComplaintFormConfig,
);

// ==========================================
// 4. GET MY COMPLAINTS
// ==========================================

router.get("/my-complaints", protect, getMyComplaints);

// ==========================================
// 5. GET ALL COMPLAINTS
// ==========================================

router.get(
  "/",
  protect,
  authorizeRoles("ADMIN", "WARDEN", "MAINTENANCE_MANAGER"),
  getAllComplaints,
);

// ==========================================
// 6. UPDATE COMPLAINT STATUS
// ==========================================

router.put(
  "/update-status/:id",
  protect,
  authorizeRoles("ADMIN", "WORKER", "WARDEN"),
  updateComplaintStatus,
);

// ==========================================
// 7. ASSIGN TECHNICIAN
// ==========================================

router.put(
  "/assign/:id",
  protect,
  authorizeRoles("ADMIN", "MAINTENANCE_MANAGER"),
  assignComplaint,
);

// ==========================================
// 8. REOPEN COMPLAINT
// ==========================================

router.put("/reopen/:id", protect, reopenComplaint);

// ==========================================
// 9. TEST API
// ==========================================

router.get("/test/api", (req, res) => {
  return res.status(200).json({
    success: true,
    message: "Complaint Routes Working",
  });
});

// ==========================================
// 10. GET SINGLE COMPLAINT
// KEEP DYNAMIC ROUTE LAST
// ==========================================

router.get("/:id", protect, getComplaintById);

// ==========================================
// EXPORT
// ==========================================

module.exports = router;
