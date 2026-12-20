const jwt = require("jsonwebtoken");

// The key a live Excel sheet (Power Query, refreshed on its own) reads a
// class's marks with. Excel can't sign in, so the sheet carries this in its
// link instead: signed for one classroom and one kind of table, with a key of
// its own so it can never stand in for a sign-in token, and — since the file
// keeps working all term — no expiry. If a file gets out, raise
// LIVE_SHEET_VERSION on the server: every key signed before stops working.
const secret = () => `${process.env.JWT_SECRET}:live-sheet`;
const version = () => Number(process.env.LIVE_SHEET_VERSION || 1);

const signLiveSheetKey = ({ kind, classroom }) =>
  jwt.sign({ kind, classroom: String(classroom), v: version() }, secret());

// The classroom a key opens, or null.
const readLiveSheetKey = (key, kind) => {
  try {
    const signed = jwt.verify(String(key || ""), secret());
    if (signed.kind !== kind || signed.v !== version()) return null;
    return signed.classroom;
  } catch {
    return null;
  }
};

module.exports = { signLiveSheetKey, readLiveSheetKey };
