"use strict";

const express = require("express");
const router = express.Router();

const Inventory = require("../../models/Inventory");
const InventoryCategory = require("../../models/InventoryCategory");

const {
  getAllMaterialRequests,
  getMyMaterialRequests,
  getComplaintMaterialRequests,
  createMaterialRequest,
  deleteMaterialRequest,
  approveTechnicianMaterialRequest,
  rejectTechnicianMaterialRequest,
} = require("../../controllers/maintenance/materialRequestController");

const { protect } = require("../../middleware/authMiddleware");
const roleMiddleware = require("../../middleware/roleMiddleware");

// ==========================================
// ROLE ACCESS
// ==========================================

// Maintenance Manager only
const managerAccess = [protect, roleMiddleware("MAINTENANCE_MANAGER")];

// Technician only
const technicianAccess = [protect, roleMiddleware("TECHNICIAN")];

// Maintenance Manager and Store Manager
const managerAndStoreAccess = [
  protect,
  roleMiddleware("MAINTENANCE_MANAGER", "STORE_MANAGER"),
];

// Maintenance Manager and Technician
const requesterAccess = [
  protect,
  roleMiddleware("MAINTENANCE_MANAGER", "TECHNICIAN"),
];

// ==========================================
// STORE INVENTORY MATERIAL CATALOG
// GET /api/maintenance/material-requests/catalog
//
// READ-ONLY:
// - Maintenance Manager
// - Technician
//
// Only Store Manager-created categories.
// No hardcoded/default categories.
// ==========================================

router.get("/catalog", ...requesterAccess, async (req, res) => {
  try {
    const [categoryRecords, inventory] = await Promise.all([
      InventoryCategory.find({}).select("name").sort({ name: 1 }).lean(),

      Inventory.find({
        isActive: { $ne: false },
      })
        .select(
          "itemCode itemName itemDescription category otherCategory unit currentStock",
        )
        .lean(),
    ]);

    // Only existing Store Manager-created categories.
    const categories = categoryRecords
      .map((record) => String(record.name || "").trim())
      .filter(Boolean);

    const categoryMap = new Map(
      categories.map((name) => [name.toLowerCase(), name]),
    );

    // ========================================
    // MAP INVENTORY ITEMS TO CATEGORY MASTER
    // ========================================

    const items = inventory.flatMap((item) => {
      const baseCategory = String(item.category || "").trim();

      const rawCategory = /^others?$/i.test(baseCategory)
        ? String(item.otherCategory || "").trim()
        : baseCategory;

      const categoryName = categoryMap.get(rawCategory.toLowerCase());

      // Exclude items without a valid category.
      if (!categoryName) return [];

      const itemName = String(
        item.itemName || item.itemDescription || "",
      ).trim();

      if (!itemName) return [];

      return [
        {
          _id: String(item._id),

          itemCode: item.itemCode || "",

          itemName,

          categoryName,

          unit: item.unit || "Nos",

          currentStock: Number(item.currentStock || 0),
        },
      ];
    });

    items.sort(
      (a, b) =>
        a.categoryName.localeCompare(b.categoryName) ||
        a.itemName.localeCompare(b.itemName),
    );

    return res.status(200).json({
      success: true,
      source: "CATEGORY_MASTER",
      categories,
      items,
    });
  } catch (error) {
    console.error("MATERIAL CATALOG ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load inventory material catalog.",
    });
  }
});

// ==========================================
// MATERIAL REQUEST ROUTES
// ==========================================

// Manager and Store Manager
router.get("/", ...managerAndStoreAccess, getAllMaterialRequests);

// Technician's own requests
router.get("/my-requests", ...technicianAccess, getMyMaterialRequests);

// Complaint-wise requests
router.get(
  "/complaint/:complaintId",
  ...requesterAccess,
  getComplaintMaterialRequests,
);

// Create material request
router.post("/create", ...requesterAccess, createMaterialRequest);

// Delete pending material request
// Maintenance Manager only
router.delete("/:id", ...managerAccess, deleteMaterialRequest);

// Maintenance Manager approval
router.put(
  "/:id/manager-approve",
  ...managerAccess,
  approveTechnicianMaterialRequest,
);

// Maintenance Manager rejection
router.put(
  "/:id/manager-reject",
  ...managerAccess,
  rejectTechnicianMaterialRequest,
);

module.exports = router;
