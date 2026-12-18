"use strict";

const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");

// ==========================================
// DATABASE
// ==========================================

const connectDB = require("./config/db");

// ==========================================
// ENV CONFIG
// ==========================================

dotenv.config();

// ==========================================
// CONNECT DATABASE
// ==========================================

connectDB();

// ==========================================
// APP
// ==========================================

const app = express();

// ==========================================
// MIDDLEWARE
// ==========================================

app.use(
  cors({
    origin: "*",
    credentials: true,
  }),
);

app.use(express.json());

app.use(
  express.urlencoded({
    extended: true,
  }),
);

// ==========================================
// COMMON NOTIFICATION ROUTES
// ==========================================

const notificationRoutes = require("./routes/notificationRoutes");

app.use("/api/notifications", notificationRoutes);

// ==========================================
// ROUTES IMPORT
// ==========================================

// AUTH
const authRoutes = require("./routes/auth/authRoutes");

// ADMIN
const adminRoutes = require("./routes/admin/adminRoutes");

const hostelAdminRoutes = require("./routes/admin/hostelRoutes");

const announcementRoutes = require("./routes/admin/announcementRoutes");

const reportRoutes = require("./routes/admin/reportRoutes");

const inventoryRoutes = require("./routes/admin/inventoryRoutes");

const auditLogRoutes = require("./routes/admin/auditLogRoutes");

const dashboardRoutes = require("./routes/admin/dashboardRoutes");

const rolePermissionRoutes = require("./routes/admin/rolePermissionRoutes");

const complaintRoutes = require("./routes/admin/complaintRoutes");

// HOSTEL DIRECTOR
const hostelDirectorRoutes = require("./routes/hostelDirector/hostelDirectorRoutes");

// MESS
const messAnalyticsRoutes = require("./routes/mess/messAnalyticsRoutes");

const messMenuRoutes = require("./routes/mess/messMenuRoutes");

// STUDENT
const studentRoutes = require("./routes/student/studentRoutes");

const profileRoutes = require("./routes/student/profileRoutes");

const hostelRoutes = require("./routes/student/hostelRoutes");

const studentNoticeRoutes = require("./routes/student/noticeRoutes");

const messRoutes = require("./routes/student/messRoutes");

// ==========================================
// NEW - COMPLAINT REGISTRATION ROUTER
//
// Reuses existing protected complaint routes.
//
// POST /staff/create
// GET  /staff/form-config
//
// Mounted separately to avoid conflict with
// the existing Admin complaint router.
// ==========================================

const complaintRegistrationRoutes = require("./routes/student/complaintRoutes");

// WARDEN
const wardenRoutes = require("./routes/warden/wardenRoutes");

const roomAllocationRoutes = require("./routes/warden/roomAllocationRoutes");

// BLOCK ADMIN
const blockAdminRoutes = require("./routes/blockAdmin/blockAdminRoutes");

// MAINTENANCE
const maintenanceRoutes = require("./routes/maintenance/maintenanceRoutes");

// STORE
const storeRoutes = require("./routes/store/storeRoutes");

// COMMON
const commonRoutes = require("./routes/common/commonRoutes");

const publicRoutes = require("./routes/public/publicRoutes");

const complaintAccessRoutes = require("./routes/complaintAccessRoutes");

// UTILS
const startOverdueChecker = require("./utils/overdueChecker");

// ==========================================
// AUTH ROUTES
// ==========================================

app.use("/api/auth", authRoutes);

// ==========================================
// ADMIN ROUTES
// ==========================================

app.use("/api/admin", adminRoutes);

app.use("/api/admin/hostels", hostelAdminRoutes);

app.use("/api/announcements", announcementRoutes);

app.use("/api/reports", reportRoutes);

// Existing Admin Complaint Router
// Do not replace or remove.
app.use("/api/complaints", complaintRoutes);

app.use("/api/inventory", inventoryRoutes);

app.use("/api/audit-logs", auditLogRoutes);

app.use("/api/roles", rolePermissionRoutes);

app.use("/api/dashboard", dashboardRoutes);

// ==========================================
// HOSTEL DIRECTOR ROUTES
// ==========================================

app.use("/api/hostel-director", hostelDirectorRoutes);

// ==========================================
// MESS ROUTES
// ==========================================

app.use("/api/mess/menu", messMenuRoutes);

app.use("/api/mess/analytics", messAnalyticsRoutes);

// ==========================================
// STUDENT ROUTES
// ==========================================

app.use("/api/student", studentRoutes);

app.use("/api/student/profile", profileRoutes);

app.use("/api/student/hostel", hostelRoutes);

app.use("/api/student/notices", studentNoticeRoutes);

app.use("/api/student/mess", messRoutes);

// ==========================================
// NEW - COMPLAINT REGISTRATION
// ==========================================

// Exact API routes:
//
// GET  /api/complaint-registration/staff/form-config
// POST /api/complaint-registration/staff/create
//
// Authorization remains controlled by the
// existing complaintRoutes.js middleware.

app.use("/api/complaint-registration", complaintRegistrationRoutes);

// ==========================================
// WARDEN ROUTES
// ==========================================

app.use("/api/warden", wardenRoutes);

app.use("/api/warden/rooms", roomAllocationRoutes);

// ==========================================
// BLOCK ADMIN ROUTES
// ==========================================

app.use("/api/block-admin", blockAdminRoutes);

// ==========================================
// MAINTENANCE ROUTES
// ==========================================

app.use("/api/maintenance", maintenanceRoutes);

// ==========================================
// STORE ROUTES
// ==========================================

app.use("/api/store", storeRoutes);

// ==========================================
// COMMON ROUTES
// ==========================================

app.use("/api/common", commonRoutes);

app.use("/api/public", publicRoutes);

app.use("/api/complaint-access", complaintAccessRoutes);

// ==========================================
// TEST ROUTE
// ==========================================

app.get("/", (req, res) => {
  res.send("SMART CAMPUS ERP BACKEND RUNNING");
});

// ==========================================
// ERROR HANDLER
// ==========================================

app.use((err, req, res, next) => {
  console.error(err.stack);

  res.status(500).json({
    success: false,
    message: err.message || "Server Error",
  });
});

// ==========================================
// START OVERDUE CHECKER
// ==========================================

startOverdueChecker();

// ==========================================
// PORT
// ==========================================

const PORT = process.env.PORT || 5000;

// ==========================================
// START SERVER
// ==========================================

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
