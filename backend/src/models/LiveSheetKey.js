const mongoose = require("mongoose");

// The key a live Excel sheet (Power Query, refreshed on its own) reads a
// class's marks with (routes/liveSheetRoutes.js). Excel can't sign in, so the
// file carries this in its links instead. One document a file: it opens one
// classroom and one kind of table, for as long as it isn't revoked — set
// revokedAt (or delete it) and that file stops updating at once.
//
// Keys live here, not signed with the server's secret, so they can be made
// from the scripts that build the files (scripts/issueLiveSheetKeys.js).
const liveSheetKeySchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    kind: { type: String, enum: ["term-compilation"], required: true },
    classroom: { type: mongoose.Schema.Types.ObjectId, ref: "Classroom", required: true },
    // What the file is, for whoever looks at the keys later («تانية A»).
    label: { type: String, default: "" },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

module.exports = mongoose.model("LiveSheetKey", liveSheetKeySchema);
