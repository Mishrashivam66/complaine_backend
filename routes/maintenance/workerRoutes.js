"use strict";

const express = require("express");
const router = express.Router();

const {
  getComplaintsForAssignment,
  getWorkers,
  assignWorker,
  createWorker,
  activateLegacyTechnicianLogin,
  deleteWorker,
  updateWorkerStatus,
  updateWorker,
  startMyWork,
} = require("../../controllers/maintenance/workerController");

const {
  updateAssignedTeam,
} = require("../../controllers/maintenance/teamManagementController");

const {
  getMyJobs,
} = require("../../controllers/maintenance/technicianSelfController");

const {
  startRework,
  markWorkDone,
} = require("../../controllers/maintenance/technicianActionController");

const { protect } = require("../../middleware/authMiddleware");

const roleMiddleware = require("../../middleware/roleMiddleware");

const managerAccess = [protect, roleMiddleware("MAINTENANCE_MANAGER")];

const technicianAccess = [protect, roleMiddleware("TECHNICIAN")];

// ======================================================
// TECHNICIAN — MY JOBS
// ======================================================

router.get("/my-jobs", ...technicianAccess, getMyJobs);

// ======================================================
// TECHNICIAN — START WORK
// ======================================================

router.put("/my-jobs/:complaintId/start", ...technicianAccess, startMyWork);

// ======================================================
// TECHNICIAN — START REWORK
// ======================================================

router.put(
  "/my-jobs/:complaintId/start-rework",
  ...technicianAccess,
  startRework,
);

// ======================================================
// TECHNICIAN — MARK WORK DONE
// ======================================================

router.put(
  "/my-jobs/:complaintId/work-done",
  ...technicianAccess,
  markWorkDone,
);

// ======================================================
// MAINTENANCE MANAGER — COMPLAINTS
// ======================================================

router.get("/complaints", ...managerAccess, getComplaintsForAssignment);

// ======================================================
// MAINTENANCE MANAGER — TECHNICIAN LIST
// ======================================================

router.get("/workers", ...managerAccess, getWorkers);

// ======================================================
// INITIAL ASSIGNMENT — SINGLE / MULTIPLE
// ======================================================

router.put("/assign-worker", ...managerAccess, assignWorker);

// ======================================================
// NEW — EDIT EXISTING TECHNICIAN TEAM
// ======================================================

router.put("/team/:complaintId", ...managerAccess, updateAssignedTeam);

// ======================================================
// CREATE TECHNICIAN
// ======================================================

router.post("/create-worker", ...managerAccess, createWorker);

// ======================================================
// ACTIVATE LEGACY ACCOUNT
// ======================================================

router.put(
  "/activate-login/:id",
  ...managerAccess,
  activateLegacyTechnicianLogin,
);

// ======================================================
// UPDATE STATUS
// ======================================================

router.put("/update-status/:id", ...managerAccess, updateWorkerStatus);

// ======================================================
// UPDATE TECHNICIAN
// ======================================================

router.put("/update-worker/:id", ...managerAccess, updateWorker);

// ======================================================
// ARCHIVE TECHNICIAN
// ======================================================

router.delete("/delete-worker/:id", ...managerAccess, deleteWorker);

module.exports = router;
