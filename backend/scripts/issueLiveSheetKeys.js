// Keys for live Excel sheets (models/LiveSheetKey.js), one per class file.
//
//   node scripts/issueLiveSheetKeys.js <classes.json> [--new]
//
// classes.json is a list of { classroomId, label, … }; each entry gets its
// key written back as `sheetKey`. A class that already has a working key
// keeps it, so files made before go on updating. --new revokes those and
// issues fresh ones: every file made before stops (use it if a file got out).
//
//   node scripts/issueLiveSheetKeys.js --revoke <classroomId>
// stops every file of that class.
require("dotenv").config({ path: require("path").resolve(__dirname, "../.env"), quiet: true });
const fs = require("fs");
const mongoose = require("mongoose");
const LiveSheetKey = require("../src/models/LiveSheetKey");
const { issueLiveSheetKey } = require("../src/utils/liveSheetKey");

const KIND = "term-compilation";

(async () => {
  const args = process.argv.slice(2);
  await mongoose.connect(process.env.MONGO_URI);
  try {
    if (args[0] === "--revoke") {
      const done = await LiveSheetKey.updateMany(
        { kind: KIND, classroom: args[1], revokedAt: null },
        { revokedAt: new Date() },
      );
      console.log(`revoked ${done.modifiedCount}`);
      return;
    }
    const [file] = args;
    const fresh = args.includes("--new");
    const classes = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const c of classes) {
      if (fresh) {
        await LiveSheetKey.updateMany({ kind: KIND, classroom: c.classroomId, revokedAt: null }, { revokedAt: new Date() });
      }
      const kept = fresh
        ? null
        : await LiveSheetKey.findOne({ kind: KIND, classroom: c.classroomId, revokedAt: null }).sort({ createdAt: -1 }).lean();
      c.sheetKey = kept ? kept.key : await issueLiveSheetKey({ kind: KIND, classroom: c.classroomId, label: c.label || "" });
      console.log(`${c.label || c.classroomId}: ${kept ? "kept" : "issued"}`);
    }
    fs.writeFileSync(file, JSON.stringify(classes, null, 1));
  } finally {
    await mongoose.disconnect();
  }
})();
