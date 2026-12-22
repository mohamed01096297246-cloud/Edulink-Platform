const express = require("express");
const { readLiveSheetKey } = require("../utils/liveSheetKey");
const {
  computeTermCompilation,
  summaryTable,
  subjectTable,
  outsideTable,
  statusTable,
  toCsv,
} = require("../utils/termCompilation");

const router = express.Router();

// A sheet asks for its tables together (one a subject, the summary, the
// state), every minute it's open: they share one working-out for a little
// while instead of each doing it again.
const FRESH_MS = 20 * 1000;
const cache = new Map();
const compilationOf = (classroomId) => {
  const hit = cache.get(classroomId);
  // Still being worked out, or worked out a moment ago.
  if (hit && (hit.at === null || Date.now() - hit.at < FRESH_MS)) return hit.promise;
  const entry = { at: null, promise: computeTermCompilation(classroomId, 1) };
  cache.set(classroomId, entry);
  entry.promise.then(
    () => { entry.at = Date.now(); },
    () => { if (cache.get(classroomId) === entry) cache.delete(classroomId); },
  );
  return entry.promise;
};

// GET /api/live-sheets/term-compilation/:classroomId/:part?key=…
//   part: summary | summary-all (with the subjects outside the total) |
//   status | subject-0 … subject-4 | outside (the subjects outside the total)
// CSV for the class's live term-1 marks sheet (utils/termCompilation.js).
// The key is the file's own (models/LiveSheetKey.js) and opens its class only.
router.get("/term-compilation/:classroomId/:part", async (req, res) => {
  const { classroomId, part } = req.params;
  try {
    if ((await readLiveSheetKey(req.query.key, "term-compilation")) !== classroomId) {
      return res.status(401).type("text/plain").send("مفتاح الملف ده مش شغال.");
    }
    const data = await compilationOf(classroomId);
    if (!data) return res.status(404).type("text/plain").send("الفصل ده مش موجود.");
    let table = null;
    if (part === "summary") table = summaryTable(data);
    else if (part === "summary-all") table = summaryTable(data, { outside: true });
    else if (part === "status") table = statusTable(data);
    else if (part === "outside") table = outsideTable(data);
    else if (/^subject-[0-4]$/.test(part)) table = subjectTable(data, Number(part.slice(8)));
    if (!table) return res.status(404).type("text/plain").send("الجدول ده مش موجود.");
    res.setHeader("Cache-Control", "no-store");
    return res.type("text/csv; charset=utf-8").send(toCsv(table));
  } catch (err) {
    console.error("live sheet:", err);
    return res.status(500).type("text/plain").send("حصل خطأ، جرّب تاني.");
  }
});

module.exports = router;
