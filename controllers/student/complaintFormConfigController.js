"use strict";

const mongoose = require("mongoose");

const Hostel = require("../../models/Hostel");
const Category = require("../../models/Category");
const User = require("../../models/User");

// =====================================================
// COMMON HELPERS
// =====================================================

const text = (value) => String(value ?? "").trim();

const upper = (value) => text(value).toUpperCase();

const idOf = (value) => text(value?._id || value?.id || value);

const isActive = (doc) =>
  !!doc &&
  doc.isActive !== false &&
  doc.isDeleted !== true &&
  doc.isArchived !== true &&
  !["INACTIVE", "ARCHIVED", "DELETED"].includes(upper(doc.status));

const sortByName = (a, b) =>
  a.name.localeCompare(b.name, undefined, {
    numeric: true,
  });

// =====================================================
// UNIQUE NAMES
// =====================================================

function uniqueNames(values) {
  const seen = new Set();

  return (Array.isArray(values) ? values : [])
    .map((value) =>
      typeof value === "string"
        ? text(value)
        : text(
            value?.name ||
              value?.subCategoryName ||
              value?.areaName ||
              value?.label,
          ),
    )
    .filter((name) => {
      const key = upper(name);

      if (!key || seen.has(key)) {
        return false;
      }

      seen.add(key);
      return true;
    });
}

// =====================================================
// HOSTEL CODE SUPPORT
// =====================================================

function getHostelCode(hostel) {
  const explicit = upper(hostel.hostelCode || hostel.code);

  if (explicit) {
    return explicit;
  }

  const legacy = text(hostel.hostelName || hostel.name).match(
    /\b(H\d+[A-Z]?)\b/i,
  );

  return legacy ? upper(legacy[1]) : "";
}

// =====================================================
// HOSTEL MATCHING FOR WARDEN
// =====================================================

function normalizeHostel(value) {
  const raw = text(value);

  const codeMatch = raw.match(/(?:^|[^A-Z0-9])(H\d+[A-Z]?)(?=$|[^A-Z0-9])/i);

  if (codeMatch) {
    return upper(codeMatch[1]);
  }

  return upper(raw)
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^(BOYS|GIRLS|FACULTY|STAFF)?HOSTEL/, "");
}

function isWardenHostel(hostel, assignedHostel) {
  const assigned = normalizeHostel(assignedHostel);

  if (!assigned) return false;

  const possibleValues = [hostel.code, hostel.name];

  return possibleValues.some((value) => normalizeHostel(value) === assigned);
}

// =====================================================
// RESOLVE ADMIN COLLECTION
// =====================================================

async function resolveCollection(modelName, candidates) {
  const db = mongoose.connection.db;

  if (!db) {
    throw new Error("MongoDB is not connected");
  }

  const collections = (
    await db.listCollections({}, { nameOnly: true }).toArray()
  ).map((item) => item.name);

  const registered = mongoose.models[modelName]?.collection?.name;

  if (registered && collections.includes(registered)) {
    return db.collection(registered);
  }

  const name = candidates.find((candidate) => collections.includes(candidate));

  return name ? db.collection(name) : null;
}

// =====================================================
// SHARED ADMIN-CREATED CATALOG
// =====================================================

async function loadComplaintFormCatalog() {
  const db = mongoose.connection.db;

  if (!db) {
    throw new Error("MongoDB is not connected");
  }

  const [blockCollection, otherCollection] = await Promise.all([
    resolveCollection("Block", [
      "blocks",
      "academicblocks",
      "buildings",
      "academicbuildings",
    ]),

    resolveCollection("OtherLocation", [
      "otherlocations",
      "other_locations",
      "otherlocationmasters",
    ]),
  ]);

  if (!blockCollection) {
    throw new Error("Admin Academic Block collection not found");
  }

  const activeHostelQuery = {
    isActive: { $ne: false },
    isDeleted: { $ne: true },
  };

  const activeMasterQuery = {
    ...activeHostelQuery,
    isArchived: { $ne: true },
  };

  const [hostelDocs, blockDocs, otherDocs, categoryDocs] = await Promise.all([
    Hostel.find(activeHostelQuery)
      .select("hostelName hostelCode hostelType totalFloors isActive isDeleted")
      .lean(),

    blockCollection.find(activeMasterQuery).toArray(),

    otherCollection
      ? otherCollection.find(activeMasterQuery).toArray()
      : Promise.resolve([]),

    Category.find({
      ...activeMasterQuery,
      department: "MAINTENANCE",
    }).lean(),
  ]);

  // ===================================================
  // ADMIN-CREATED HOSTELS
  // ===================================================

  const hostels = hostelDocs
    .filter(isActive)
    .map((hostel) => ({
      id: idOf(hostel._id),

      type: "HOSTEL",

      code: getHostelCode(hostel),

      name: text(hostel.hostelName || hostel.name),

      hostelType: upper(hostel.hostelType || "BOYS"),

      totalFloors: hostel.totalFloors ?? null,
    }))
    .filter((hostel) => hostel.id && hostel.name)
    .sort(sortByName);

  // ===================================================
  // ADMIN-CREATED ACADEMIC BLOCKS
  // ===================================================

  const academicBlocks = blockDocs
    .filter(isActive)
    .map((block) => ({
      id: idOf(block._id),

      type: "BLOCK",

      code: upper(block.code || block.blockCode || block.buildingCode),

      name: text(block.name || block.blockName || block.buildingName),

      departments: uniqueNames(block.departments),

      startFloor: text(block.startFloor),

      endFloor: text(block.endFloor),
    }))
    .filter((block) => block.id && block.code && block.name)
    .sort(sortByName);

  // ===================================================
  // ADMIN-CREATED OTHER LOCATIONS
  // ===================================================

  const otherLocations = otherDocs
    .filter(isActive)
    .map((location) => ({
      id: idOf(location._id),

      type: "OTHER",

      code: upper(location.code || location.locationCode),

      name: text(location.name || location.locationName),

      category: text(location.category),

      areas: uniqueNames(location.areas),
    }))
    .filter((location) => location.id && location.name)
    .sort(sortByName);

  // ===================================================
  // ADMIN-CREATED MAINTENANCE CATEGORIES
  // ===================================================

  const categories = categoryDocs
    .filter(isActive)
    .map((category) => ({
      id: idOf(category._id),

      name: text(category.categoryName || category.name),

      priority: ["LOW", "MEDIUM", "HIGH", "URGENT"].includes(
        upper(category.priority),
      )
        ? upper(category.priority)
        : "MEDIUM",

      icon: text(category.icon),

      description: text(category.description),

      subCategories: uniqueNames(category.subCategories),
    }))
    .filter((category) => category.id && category.name)
    .sort(sortByName);

  // ===================================================
  // DEVELOPMENT LOGS
  // ===================================================

  if (process.env.NODE_ENV !== "production") {
    let totalHostels = null;

    if (hostels.length === 0) {
      totalHostels = await Hostel.countDocuments({});
    }

    console.log("[COMPLAINT FORM CATALOG]", {
      database: db.databaseName,

      hostelCollection: Hostel.collection.name,

      activeHostelDocuments: hostelDocs.length,

      hostelsReturned: hostels.length,

      totalHostelsWhenEmpty: totalHostels,

      academicBlocks: academicBlocks.length,

      otherLocations: otherLocations.length,

      categories: categories.length,
    });
  }

  return {
    hostels,
    academicBlocks,
    otherLocations,
    categories,
  };
}

// =====================================================
// STUDENT FORM CONFIG - EXISTING
// =====================================================

async function getComplaintFormConfig(req, res) {
  try {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: "Login required",
      });
    }

    if (upper(req.user.role) !== "STUDENT") {
      return res.status(403).json({
        success: false,
        message: "Student access only",
      });
    }

    const catalog = await loadComplaintFormCatalog();

    res.set("Cache-Control", "private, no-store");

    return res.status(200).json({
      success: true,
      ...catalog,
    });
  } catch (error) {
    console.error("STUDENT COMPLAINT FORM CONFIG ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to load Admin-created complaint options",
    });
  }
}

// =====================================================
// STAFF FORM CONFIG
// MAINTENANCE MANAGER / WARDEN / TECHNICIAN
// STORE MANAGER
// =====================================================

async function getStaffComplaintFormConfig(req, res) {
  try {
    const actorId = req.user?._id || req.user?.id;

    if (!actorId || !mongoose.isValidObjectId(actorId)) {
      return res.status(401).json({
        success: false,
        message: "Login required",
      });
    }

    const user = await User.findById(actorId)
      .select("name role assignedHostel isActive isDeleted")
      .lean();

    if (!user || user.isActive === false || user.isDeleted === true) {
      return res.status(403).json({
        success: false,
        message: "Active staff account required",
      });
    }

    const role = upper(user.role);

    // =====================================
    // ALLOWED STAFF ROLES
    // STORE_MANAGER ADDED
    // =====================================

    const allowedRoles = [
      "MAINTENANCE_MANAGER",
      "WARDEN",
      "TECHNICIAN",
      "WORKER",
      "STORE_MANAGER",
    ];

    if (!allowedRoles.includes(role)) {
      return res.status(403).json({
        success: false,
        message: "Staff access only",
      });
    }

    const catalog = await loadComplaintFormCatalog();

    // =====================================
    // WARDEN: ASSIGNED HOSTEL ONLY
    // =====================================

    if (role === "WARDEN") {
      const assignedHostel = text(user.assignedHostel);

      const allowedHostels = catalog.hostels.filter((hostel) =>
        isWardenHostel(hostel, assignedHostel),
      );

      res.set("Cache-Control", "private, no-store");

      return res.status(200).json({
        success: true,

        role,
        assignedHostel,

        allowedLocationTypes: ["HOSTEL"],

        hostels: allowedHostels,

        academicBlocks: [],
        otherLocations: [],

        categories: catalog.categories,

        message: !assignedHostel
          ? "Admin must assign a hostel before complaints can be created"
          : allowedHostels.length === 0
            ? "Assigned hostel not found in active Admin locations"
            : "",
      });
    }

    // =====================================
    // MAINTENANCE MANAGER / TECHNICIAN
    // STORE MANAGER
    //
    // Active Admin-created campus locations.
    // =====================================

    res.set("Cache-Control", "private, no-store");

    return res.status(200).json({
      success: true,

      role,

      allowedLocationTypes: ["HOSTEL", "BLOCK", "OTHER"],

      ...catalog,
    });
  } catch (error) {
    console.error("STAFF COMPLAINT FORM CONFIG ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to load Staff complaint form options",
    });
  }
}

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  getComplaintFormConfig,
  getStaffComplaintFormConfig,
  loadComplaintFormCatalog,
};
