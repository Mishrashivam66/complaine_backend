"use strict";

const Inventory = require("../../models/Inventory");
const MaterialRequest = require("../../models/MaterialRequest");
const IssuedItem = require("../../models/IssuedItem");

// ==========================================
// STORE DASHBOARD
// AMI MAINT.
// ==========================================

exports.getStoreDashboard = async (req, res) => {
  try {
    // ======================================
    // MANAGER APPROVED REQUEST FILTER
    // ======================================

    const approvedRequestFilter = {
      managerApprovalStatus: "APPROVED",
    };

    // ======================================
    // FETCH DASHBOARD DATA
    // ======================================

    const [
      totalInventory,
      lowStock,
      pendingRequests,
      issuedItems,
      recentRequests,
    ] = await Promise.all([
      // TOTAL INVENTORY

      Inventory.countDocuments(),

      // LOW STOCK ITEMS

      Inventory.countDocuments({
        $expr: {
          $lte: ["$currentStock", "$minimumStock"],
        },
      }),

      // PENDING MATERIAL REQUESTS
      // Only Maintenance Manager approved

      MaterialRequest.countDocuments({
        ...approvedRequestFilter,
        status: {
          $in: [
            "PENDING",
            "APPROVED_BY_STORE",
            "PARTIALLY_APPROVED",
            "PARTIALLY_ISSUED",
          ],
        },
      }),

      // TOTAL ISSUED ITEMS

      IssuedItem.countDocuments(),

      // RECENT MATERIAL REQUESTS
      // Only Maintenance Manager approved

      MaterialRequest.find(approvedRequestFilter)
        .populate(
          "complaint",
          "complaintId title hostel block floor roomNumber category",
        )
        .populate("requestedBy", "name role")
        .populate("assignedWorker", "name department technicianId role")
        .populate("managerApprovedBy", "name role")
        .sort({
          createdAt: -1,
        })
        .limit(5)
        .lean(),
    ]);

    // ======================================
    // DISABLE RESPONSE CACHING
    // ======================================

    res.set({
      "Cache-Control": "private, no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
      Expires: "0",
    });

    // ======================================
    // RESPONSE
    // ======================================

    return res.status(200).json({
      success: true,

      totalInventory,

      lowStock,

      pendingRequests,

      issuedItems,

      recentRequests,
    });
  } catch (error) {
    console.error("STORE DASHBOARD ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to load Store dashboard",
    });
  }
};
