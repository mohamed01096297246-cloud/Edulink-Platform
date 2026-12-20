const crypto = require("crypto");
const LiveSheetKey = require("../models/LiveSheetKey");

// Keys for live Excel sheets (models/LiveSheetKey.js): random, kept in the
// database, one per file. Revoke one to stop that file; the rest keep going.

const issueLiveSheetKey = async ({ kind, classroom, label = "" }) => {
  const key = crypto.randomBytes(24).toString("base64url");
  await LiveSheetKey.create({ key, kind, classroom, label });
  return key;
};

// The classroom (as a string) a key opens, or null.
const readLiveSheetKey = async (key, kind) => {
  if (typeof key !== "string" || !key || key.length > 100) return null;
  const found = await LiveSheetKey.findOne({ key, kind, revokedAt: null }).select("classroom").lean();
  return found ? String(found.classroom) : null;
};

module.exports = { issueLiveSheetKey, readLiveSheetKey };
