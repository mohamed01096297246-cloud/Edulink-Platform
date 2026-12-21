const mongoose = require("mongoose");
const Classroom = require("../models/Classroom");
const Student = require("../models/Student");
const Subject = require("../models/Subject");
const Schedule = require("../models/Schedule");
const ClassAssignment = require("../models/ClassAssignment");
const WeeklyEvaluation = require("../models/WeeklyEvaluation");
const CourseworkOverride = require("../models/CourseworkOverride");
const ClassworkNotebook = require("../models/ClassworkNotebook");
const TermTest = require("../models/TermTest");
const TermWork = require("../models/TermWork");
const MonthlyGrade = require("../models/MonthlyGrade");
const { scopeFilter, sameSchool } = require("../utils/tenant");
const { WORK_MAX, WEEKLY_REFUSED, lumpIn } = require("../utils/lumpMarks");
const { SCHEMES, schemeForClassroom } = require("../utils/gradebook");
const { computeWeekScores, toWeekStart, maxScoresFor } = require("../utils/weekScores");
const { markedWeeks, termOfDate } = require("../utils/schoolMonths");
const { rosterWhere } = require("../utils/secondLanguage");
const { skippedIn, skippedColumns, closedMessage } = require("../utils/markingSkips");
const { joinWaiting } = require("../utils/classMoves");
const {
  isAbsent,
  isWithdrawn,
  OVERRIDE_FLAG,
  OVERRIDE_WITHDRAWN,
  readMark,
  markFlags,
  markUpdate,
  shownMark,
} = require("../utils/absentMark");

// رصد الدرجات من الإدارة: a school's admins type in the same marks its
// teachers record — the week's register and the term's tests — from the web
// panel, to take the load off the teachers. A school has it only when the
// platform owner turns it on (School.features.adminMarks).
//
// Nothing here is a second copy: every mark lands in the very record the
// teacher's own screens read and write, filed under the teacher who has the
// subject in that class, so the teacher sees it as theirs and can change it,
// and whichever of the two saves last is what stands.

const idOf = (value) => String(value?._id || value || "");
const nameOf = (s) => `${s.firstName} ${s.lastName}`.trim();
const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), "ar");

// The column each mark is typed into, and what it is called on the paper
// register.
const WEEK_COLUMNS = [
  { key: "homeworkScore", label: "الواجب" },
  { key: "weeklyEvalScore", label: "التقييم الأسبوعي" },
  { key: "classworkScore", label: "كراسة الحصة" },
  { key: "attendanceScore", label: "مواظبة وسلوك" },
];

// The week sheet's columns for a class's scheme — without those taken off
// that week (utils/markingSkips.js: تقييم أسبوعي in a week that has none in
// any school, or a column the school took off for this class and subject).
// The classic register prints مواظبة وسلوك، تقييم أسبوعي، واجب، كراسة الحصة
// in that order (utils/gradeRegisterExcel.js), and the sheet copies it.
const CLASSIC_ORDER = ["attendanceScore", "weeklyEvalScore", "homeworkScore", "classworkScore"];

const weekColumnsFor = (scheme, skipped) => {
  const max = maxScoresFor(scheme);
  const ordered =
    scheme === "classic"
      ? CLASSIC_ORDER.map((key) => WEEK_COLUMNS.find((c) => c.key === key))
      : WEEK_COLUMNS;
  return ordered.filter((c) => max[c.key] !== undefined && !skipped.has(c.key)).map((c) => ({
    ...c,
    max: max[c.key],
  }));
};

// What the sheet says about the columns taken off, if any.
const skippedNote = (scheme, skipped, weekStart) => {
  const off = skippedColumns(scheme, skipped);
  if (off.length === 0) return null;
  if (off.length === 1) return closedMessage(off[0].key, weekStart);
  return `اترفع من رصد الأسبوع ده للفصل ده: ${off.map((c) => `«${c.label}»`).join(" و")}، فمش محتاجين يترصدوا. الأسبوع بيتحسب على باقي البنود.`;
};

// Who has a subject in a class: the class assignment first, then the
// timetable — the same order every teacher screen settles it in.
const teacherOf = async (classroomId, subjectId) => {
  const assignment = await ClassAssignment.findOne({ classroom: classroomId, subject: subjectId }).select("teacher");
  if (assignment?.teacher) return assignment.teacher;
  const lesson = await Schedule.findOne({ classroom: classroomId, subject: subjectId, teacher: { $ne: null } }).select("teacher");
  return lesson?.teacher || null;
};

const loadClassroom = async (req, res, classroomId) => {
  if (!mongoose.Types.ObjectId.isValid(String(classroomId || ""))) {
    res.status(400).json({ success: false, message: "اختار الفصل." });
    return null;
  }
  const classroom = await Classroom.findById(classroomId).select("name grade school academicYear");
  if (!classroom || !sameSchool(req, classroom)) {
    res.status(404).json({ success: false, message: "الفصل غير موجود." });
    return null;
  }
  return classroom;
};

// The class, the subject and its teacher, checked together.
const loadSheet = async (req, res, { classroom: classroomId, subject: subjectId }) => {
  const classroom = await loadClassroom(req, res, classroomId);
  if (!classroom) return null;
  if (!mongoose.Types.ObjectId.isValid(String(subjectId || ""))) {
    res.status(400).json({ success: false, message: "اختار المادة." });
    return null;
  }
  const subject = await Subject.findOne({ _id: subjectId, school: classroom.school }).select("name noMarks lumpMarks");
  if (!subject || subject.noMarks) {
    res.status(400).json({ success: false, message: "المادة دي مالهاش درجات في الفصل ده." });
    return null;
  }
  const teacher = await teacherOf(classroom._id, subject._id);
  if (!teacher) {
    res.status(400).json({
      success: false,
      message: "المادة دي مالهاش معلم في الفصل ده — اسندها لمعلم من «إسناد الفصول» الأول.",
    });
    return null;
  }
  const scheme = await schemeForClassroom(classroom);
  return { classroom, subject, teacher, scheme, lump: lumpIn(subject, scheme) };
};

// A week's sheet of a subject marked by the term (utils/lumpMarks.js): it has
// none — its marks are on the term sheet.
const refuseLumpWeek = (res, sheet) => {
  if (!sheet.lump) return false;
  res.status(400).json({ success: false, lumpMarks: true, message: WEEKLY_REFUSED });
  return true;
};

// The pupils on the sheet, in the order of the paper register.
const rosterOf = async (classroom, subjectId) =>
  (
    await Student.find({
      classroom: classroom._id,
      active: true,
      ...(await rosterWhere(classroom._id, subjectId)),
    }).select("firstName lastName")
  ).sort(byName);

// A typed mark: any number from 0 to the column's maximum — whatever the
// paper says, 8.3 as well as 8.5 (Mohamed, 2026-10-28: «خليه يقبل النص
// عادي ف كل حاجة») — «غ» (absent — a 0 that reads غ), «م» (منقطع — no mark),
// or null (clear it). See utils/absentMark.js.
const markOf = readMark;

// GET /admin-marks/options — the classes the admin may record for, each
// with its subjects that carry marks and their teacher; the weeks so far;
// and the current term.
exports.getOptions = async (req, res) => {
  try {
    const filter = scopeFilter(req, {}, "grade");
    if (!filter) return res.status(400).json({ success: false, message: "Please specify a school (?school=id)." });

    const classrooms = await Classroom.find(filter).populate("grade", "name").select("name grade school").lean();
    const ids = classrooms.map((c) => c._id);
    const [assignments, lessons] = await Promise.all([
      ClassAssignment.find({ classroom: { $in: ids } })
        .populate("subject", "name noMarks lumpMarks")
        .populate("teacher", "firstName lastName")
        .lean(),
      Schedule.find({ classroom: { $in: ids }, teacher: { $ne: null } })
        .populate("subject", "name noMarks lumpMarks")
        .populate("teacher", "firstName lastName")
        .lean(),
    ]);

    // One teacher per class and subject — the assignment wins, as above.
    const subjectsOf = new Map();
    for (const row of [...assignments, ...lessons]) {
      if (!row.subject || row.subject.noMarks || !row.teacher) continue;
      const classKey = String(row.classroom);
      if (!subjectsOf.has(classKey)) subjectsOf.set(classKey, new Map());
      const subjects = subjectsOf.get(classKey);
      if (!subjects.has(String(row.subject._id))) {
        subjects.set(String(row.subject._id), {
          _id: row.subject._id,
          name: row.subject.name,
          teacher: `${row.teacher.firstName} ${row.teacher.lastName}`,
          lumpMarks: Boolean(row.subject.lumpMarks),
        });
      }
    }

    const out = [];
    for (const c of classrooms) {
      // eslint-disable-next-line no-await-in-loop -- a school's classes, a handful of reads.
      const scheme = await schemeForClassroom(c);
      out.push({
        _id: c._id,
        name: c.name,
        grade: c.grade ? { _id: c.grade._id, name: c.grade.name } : null,
        scheme,
        terms: Boolean(SCHEMES[scheme]?.termTests),
        // `lump`: marked by the term in this class — the term sheet only,
        // no weeks (utils/lumpMarks.js).
        subjects: [...(subjectsOf.get(String(c._id))?.values() || [])]
          .map(({ lumpMarks, ...s }) => ({ ...s, lump: lumpIn({ lumpMarks }, scheme) }))
          .sort((a, b) => a.name.localeCompare(b.name, "ar")),
      });
    }
    out.sort(
      (a, b) =>
        String(a.grade?.name || "").localeCompare(String(b.grade?.name || ""), "ar") ||
        String(a.name).localeCompare(String(b.name), "ar"),
    );

    const today = new Date();
    return res.status(200).json({
      success: true,
      data: {
        classes: out,
        weeks: markedWeeks(today).map((w) => ({
          weekStart: w.weekStart.toISOString().slice(0, 10),
          label: w.label,
          from: w.from.toISOString().slice(0, 10),
          to: w.to.toISOString().slice(0, 10),
        })),
        term: termOfDate(today),
        // The classic register's «اختبار الشهر», for a class with no term
        // tests: the school year's months begun so far.
        months: monthsBegunSoFar(today),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /admin-marks/week?classroom&subject&weekStart — the week's register
// for one class and subject, every column as the teacher's screen shows it.
exports.getWeek = async (req, res) => {
  try {
    const weekStart = toWeekStart(req.query.weekStart);
    if (!weekStart) return res.status(400).json({ success: false, message: "اختار الأسبوع." });
    const sheet = await loadSheet(req, res, req.query);
    if (!sheet || refuseLumpWeek(res, sheet)) return undefined;

    const students = await rosterOf(sheet.classroom, sheet.subject._id);
    const scores = await computeWeekScores(
      sheet.classroom._id,
      sheet.subject._id,
      students.map((s) => s._id),
      weekStart,
      sheet.scheme,
    );
    const skipped = await skippedIn(sheet.classroom._id, sheet.subject._id, weekStart);
    const columns = weekColumnsFor(sheet.scheme, skipped).map(({ key, label, max }) => ({ key, label, max }));

    return res.status(200).json({
      success: true,
      data: {
        columns,
        total: columns.reduce((sum, c) => sum + c.max, 0) || null,
        note: skippedNote(sheet.scheme, skipped, weekStart),
        students: students.map((s) => {
          const score = scores[String(s._id)] || {};
          return {
            _id: s._id,
            name: nameOf(s),
            marks: Object.fromEntries(
              columns.map((c) => [c.key, shownMark(score[c.key], score.absent?.[c.key], score.withdrawn?.[c.key])]),
            ),
          };
        }),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /admin-marks/week — { classroom, subject, weekStart, list: [{ student,
// marks: { column: value | "غ" | null } }] }. Only the columns sent are
// touched; null clears one (الواجب and مواظبة go back to what the register
// works out).
exports.saveWeek = async (req, res) => {
  try {
    const weekStart = toWeekStart(req.body.weekStart);
    if (!weekStart) return res.status(400).json({ success: false, message: "اختار الأسبوع." });
    const list = Array.isArray(req.body.list) ? req.body.list : [];
    if (list.length === 0) return res.status(400).json({ success: false, message: "مفيش درجات اتغيّرت." });

    const sheet = await loadSheet(req, res, req.body);
    if (!sheet || refuseLumpWeek(res, sheet)) return undefined;
    const max = maxScoresFor(sheet.scheme);
    const skipped = await skippedIn(sheet.classroom._id, sheet.subject._id, weekStart);
    const columns = weekColumnsFor(sheet.scheme, skipped);
    const onSheet = new Set((await rosterOf(sheet.classroom, sheet.subject._id)).map((s) => String(s._id)));

    const overrides = [];
    const evaluations = [];
    const notebooks = [];
    for (const item of list) {
      const studentId = idOf(item?.student);
      if (!onSheet.has(studentId)) {
        return res.status(400).json({ success: false, message: "فيه طالب مش في الفصل ده." });
      }
      const marks = item.marks || {};
      const set = {};
      const unset = {};
      for (const key of Object.keys(marks)) {
        const column = columns.find((c) => c.key === key);
        if (!column) {
          return res.status(400).json({
            success: false,
            message: skipped.has(key) ? closedMessage(key, weekStart) : "العمود ده مش في كشف الفصل ده.",
          });
        }
        const mark = markOf(marks[key], max[key]);
        if (mark.error) {
          return res.status(400).json({
            success: false,
            message: `درجة «${column.label}» لازم تكون رقم من 0 لـ ${max[key]}، أو «غ» للغايب، أو «م» للمنقطع.`,
          });
        }
        const at = { student: studentId, subject: sheet.subject._id, weekStart };
        const owner = { classroom: sheet.classroom._id, teacher: sheet.teacher, school: sheet.classroom.school };
        if (key === "weeklyEvalScore") {
          evaluations.push(
            mark.value === null
              ? { deleteOne: { filter: at } }
              : { updateOne: { filter: at, update: markUpdate("score", mark, owner), upsert: true } },
          );
        } else if (key === "classworkScore") {
          notebooks.push(
            mark.value === null
              ? { deleteOne: { filter: at } }
              : { updateOne: { filter: at, update: markUpdate("score", mark, owner), upsert: true } },
          );
        } else if (mark.value === null) {
          unset[key] = "";
          unset[OVERRIDE_FLAG[key]] = "";
          unset[OVERRIDE_WITHDRAWN[key]] = "";
        } else {
          set[key] = mark.value;
          const flags = markFlags(mark, { absent: OVERRIDE_FLAG[key], withdrawn: OVERRIDE_WITHDRAWN[key] });
          Object.assign(set, flags.set);
          Object.assign(unset, flags.unset);
        }
      }
      if (Object.keys(set).length || Object.keys(unset).length) {
        const at = { student: studentId, subject: sheet.subject._id, weekStart };
        const update = {
          $set: { ...set, classroom: sheet.classroom._id, teacher: sheet.teacher, school: sheet.classroom.school },
        };
        if (Object.keys(unset).length) update.$unset = unset;
        overrides.push({ updateOne: { filter: at, update, upsert: true } });
      }
    }

    if (overrides.length) await CourseworkOverride.bulkWrite(overrides);
    if (evaluations.length) await WeeklyEvaluation.bulkWrite(evaluations);
    if (notebooks.length) await ClassworkNotebook.bulkWrite(notebooks);
    // The week is recorded here now: marks pupils brought from their old
    // class for it join it (utils/classMoves.js).
    await joinWaiting(sheet.classroom._id, "week", { subject: sheet.subject._id, weekStart });

    return res.status(200).json({
      success: true,
      message: list.length === 1 ? "اتحفظت درجات الطالب." : `اتحفظت درجات ${list.length} طالب.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

const termOfRequest = (source) => {
  const term = Number(source.term);
  const testNo = Number(source.testNo);
  return [1, 2].includes(term) && [1, 2].includes(testNo) ? { term, testNo } : null;
};

// GET /admin-marks/test?classroom&subject&term&testNo — one of the term's
// two tests (the weekly40 register's), out of 15.
exports.getTest = async (req, res) => {
  try {
    const which = termOfRequest(req.query);
    if (!which) return res.status(400).json({ success: false, message: "اختار الاختبار." });
    const sheet = await loadSheet(req, res, req.query);
    if (!sheet) return undefined;
    const rules = SCHEMES[sheet.scheme];
    if (!rules?.termTests) {
      return res.status(400).json({ success: false, message: "الفصل ده مافيهوش اختبارات ترم." });
    }

    const students = await rosterOf(sheet.classroom, sheet.subject._id);
    const tests = await TermTest.find({
      subject: sheet.subject._id,
      academicYear: sheet.classroom.academicYear,
      term: which.term,
      testNo: which.testNo,
      student: { $in: students.map((s) => s._id) },
    }).select("student grade absent withdrawn");
    const gradeOf = new Map(
      tests.map((t) => [
        String(t.student),
        shownMark(t.grade, isAbsent(t.absent, t.grade), isWithdrawn(t.withdrawn, t.grade)),
      ]),
    );

    return res.status(200).json({
      success: true,
      data: {
        columns: [{ key: "grade", label: "درجة الاختبار", max: rules.termTestMax }],
        total: null,
        students: students.map((s) => ({
          _id: s._id,
          name: nameOf(s),
          marks: { grade: gradeOf.has(String(s._id)) ? gradeOf.get(String(s._id)) : null },
        })),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /admin-marks/test — { classroom, subject, term, testNo, list: [{
// student, marks: { grade: value | "غ" | null } }] }.
exports.saveTest = async (req, res) => {
  try {
    const which = termOfRequest(req.body);
    if (!which) return res.status(400).json({ success: false, message: "اختار الاختبار." });
    const list = Array.isArray(req.body.list) ? req.body.list : [];
    if (list.length === 0) return res.status(400).json({ success: false, message: "مفيش درجات اتغيّرت." });

    const sheet = await loadSheet(req, res, req.body);
    if (!sheet) return undefined;
    const rules = SCHEMES[sheet.scheme];
    if (!rules?.termTests) {
      return res.status(400).json({ success: false, message: "الفصل ده مافيهوش اختبارات ترم." });
    }
    const onSheet = new Set((await rosterOf(sheet.classroom, sheet.subject._id)).map((s) => String(s._id)));

    const ops = [];
    for (const item of list) {
      const studentId = idOf(item?.student);
      if (!onSheet.has(studentId)) {
        return res.status(400).json({ success: false, message: "فيه طالب مش في الفصل ده." });
      }
      const mark = markOf(item.marks?.grade, rules.termTestMax);
      if (mark.error) {
        return res.status(400).json({
          success: false,
          message: `درجة الاختبار لازم تكون رقم من 0 لـ ${rules.termTestMax}، أو «غ» للغايب، أو «م» للمنقطع.`,
        });
      }
      const at = {
        student: studentId,
        subject: sheet.subject._id,
        academicYear: sheet.classroom.academicYear,
        term: which.term,
        testNo: which.testNo,
      };
      ops.push(
        mark.value === null
          ? { deleteOne: { filter: at } }
          : {
              updateOne: {
                filter: at,
                update: markUpdate("grade", mark, {
                  classroom: sheet.classroom._id,
                  teacher: sheet.teacher,
                  school: sheet.classroom.school,
                }),
                upsert: true,
              },
            },
      );
    }
    await TermTest.bulkWrite(ops);
    await joinWaiting(sheet.classroom._id, "term", {
      subject: sheet.subject._id,
      academicYear: sheet.classroom.academicYear,
      term: which.term,
      testNo: which.testNo,
    });

    return res.status(200).json({
      success: true,
      message: list.length === 1 ? "اتحفظت درجة الطالب." : `اتحفظت درجات ${list.length} طالب.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// «اختبار الشهر» — the classic register's monthly test, out of 15 (Al-Rahma;
// Mohamed, 2026-12-21: «ضفلي رصد من المنصة ف مدرسة الرحمة زي فيوتشر»).
// Filed exactly as the teacher's «اختبار الشهر» screen files it
// (controllers/monthlyGradeController.js): one MonthlyGrade per pupil,
// subject, calendar month and year.
const MONTHLY_MAX = 15;
const SCHOOL_MONTHS = [9, 10, 11, 12, 1, 2, 3, 4, 5];
const MONTH_NAMES = ["", "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];

// September–December in the academic year's first calendar year, January–May
// in its second ("2026/2027").
const yearForMonth = (month, academicYear) => {
  const [yearStart, yearEnd] = String(academicYear || "").split("/").map(Number);
  return month >= 9 ? yearStart : yearEnd;
};

// The school year's months that have begun by `today`, newest first like the
// weeks. In the summer (June–August) every month of the year past is shown.
function monthsBegunSoFar(today) {
  const month = today.getUTCMonth() + 1;
  const sinceSeptember = (m) => (m - 9 + 12) % 12;
  return SCHOOL_MONTHS.filter((m) => sinceSeptember(m) <= sinceSeptember(month))
    .map((m) => ({ month: m, label: `اختبار شهر ${MONTH_NAMES[m]}` }))
    .reverse();
}

const loadMonthlySheet = async (req, res, source) => {
  const month = Number(source.month);
  if (!SCHOOL_MONTHS.includes(month)) {
    res.status(400).json({ success: false, message: "اختار الشهر." });
    return null;
  }
  const sheet = await loadSheet(req, res, source);
  if (!sheet) return null;
  if (SCHEMES[sheet.scheme]?.termTests) {
    res.status(400).json({ success: false, message: "الفصل ده بيترصد له اختبارات الترم، مش اختبار الشهر." });
    return null;
  }
  const year = yearForMonth(month, sheet.classroom.academicYear);
  if (!year) {
    res.status(400).json({ success: false, message: "السنة الدراسية للفصل مش متسجلة." });
    return null;
  }
  return { ...sheet, month, year };
};

// GET /admin-marks/monthly?classroom&subject&month
exports.getMonthly = async (req, res) => {
  try {
    const sheet = await loadMonthlySheet(req, res, req.query);
    if (!sheet) return undefined;

    const students = await rosterOf(sheet.classroom, sheet.subject._id);
    const grades = await MonthlyGrade.find({
      subject: sheet.subject._id,
      month: sheet.month,
      year: sheet.year,
      student: { $in: students.map((s) => s._id) },
    }).select("student grade absent withdrawn");
    const gradeOf = new Map(
      grades.map((g) => [
        String(g.student),
        shownMark(g.grade, isAbsent(g.absent, g.grade), isWithdrawn(g.withdrawn, g.grade)),
      ]),
    );

    return res.status(200).json({
      success: true,
      data: {
        columns: [{ key: "grade", label: "درجة الاختبار", max: MONTHLY_MAX }],
        total: null,
        students: students.map((s) => ({
          _id: s._id,
          name: nameOf(s),
          marks: { grade: gradeOf.has(String(s._id)) ? gradeOf.get(String(s._id)) : null },
        })),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /admin-marks/monthly — { classroom, subject, month, list: [{ student,
// marks: { grade: value | "غ" | "م" | null } }] }.
exports.saveMonthly = async (req, res) => {
  try {
    const list = Array.isArray(req.body.list) ? req.body.list : [];
    if (list.length === 0) return res.status(400).json({ success: false, message: "مفيش درجات اتغيّرت." });

    const sheet = await loadMonthlySheet(req, res, req.body);
    if (!sheet) return undefined;
    const onSheet = new Set((await rosterOf(sheet.classroom, sheet.subject._id)).map((s) => String(s._id)));
    const owner = { classroom: sheet.classroom._id, teacher: sheet.teacher, school: sheet.classroom.school };

    const ops = [];
    for (const item of list) {
      const studentId = idOf(item?.student);
      if (!onSheet.has(studentId)) {
        return res.status(400).json({ success: false, message: "فيه طالب مش في الفصل ده." });
      }
      const mark = markOf(item.marks?.grade, MONTHLY_MAX);
      if (mark.error) {
        return res.status(400).json({
          success: false,
          message: `درجة الاختبار لازم تكون رقم من 0 لـ ${MONTHLY_MAX}، أو «غ» للغايب، أو «م» للمنقطع.`,
        });
      }
      const at = { student: studentId, subject: sheet.subject._id, month: sheet.month, year: sheet.year };
      ops.push(
        mark.value === null
          ? { deleteOne: { filter: at } }
          : { updateOne: { filter: at, update: markUpdate("grade", mark, owner), upsert: true } },
      );
    }
    await MonthlyGrade.bulkWrite(ops);
    // The month's test is recorded here now: marks pupils brought from their
    // old class for it join it (utils/classMoves.js).
    await joinWaiting(sheet.classroom._id, "month", { subject: sheet.subject._id, month: sheet.month, year: sheet.year });

    return res.status(200).json({
      success: true,
      message: list.length === 1 ? "اتحفظت درجة الطالب." : `اتحفظت درجات ${list.length} طالب.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// The term sheet of a subject marked by the term (Subject.lumpMarks, utils/
// lumpMarks.js): its whole term on one row per pupil — the two tests and
// أعمال السنة out of 40 — and their total out of 70.
const TERM_COLUMNS = (rules) => [
  { key: "test1", label: "الاختبار الأول", max: rules.termTestMax },
  { key: "test2", label: "الاختبار الثاني", max: rules.termTestMax },
  { key: "work", label: "أعمال السنة", max: WORK_MAX },
];

const loadTermSheet = async (req, res, source) => {
  const term = Number(source.term);
  if (![1, 2].includes(term)) {
    res.status(400).json({ success: false, message: "اختار الترم." });
    return null;
  }
  const sheet = await loadSheet(req, res, source);
  if (!sheet) return null;
  if (!sheet.lump) {
    res.status(400).json({
      success: false,
      message: "المادة دي بتترصد أسبوع بأسبوع — اختار الأسبوع أو الاختبار.",
    });
    return null;
  }
  return { ...sheet, term, rules: SCHEMES[sheet.scheme] };
};

// GET /admin-marks/term?classroom&subject&term
exports.getTerm = async (req, res) => {
  try {
    const sheet = await loadTermSheet(req, res, req.query);
    if (!sheet) return undefined;

    const students = await rosterOf(sheet.classroom, sheet.subject._id);
    const ids = students.map((s) => s._id);
    const [tests, works] = await Promise.all([
      TermTest.find({
        subject: sheet.subject._id,
        academicYear: sheet.classroom.academicYear,
        term: sheet.term,
        student: { $in: ids },
      }).select("student testNo grade absent withdrawn"),
      TermWork.find({
        subject: sheet.subject._id,
        academicYear: sheet.classroom.academicYear,
        term: sheet.term,
        student: { $in: ids },
      }).select("student grade absent withdrawn"),
    ]);
    const shown = (d) => shownMark(d.grade, isAbsent(d.absent, d.grade), isWithdrawn(d.withdrawn, d.grade));
    const marksOf = new Map(students.map((s) => [String(s._id), { test1: null, test2: null, work: null }]));
    tests.forEach((t) => {
      const row = marksOf.get(String(t.student));
      if (row) row[`test${t.testNo}`] = shown(t);
    });
    works.forEach((w) => {
      const row = marksOf.get(String(w.student));
      if (row) row.work = shown(w);
    });

    const columns = TERM_COLUMNS(sheet.rules);
    return res.status(200).json({
      success: true,
      data: {
        columns,
        total: columns.reduce((sum, c) => sum + c.max, 0),
        students: students.map((s) => ({ _id: s._id, name: nameOf(s), marks: marksOf.get(String(s._id)) })),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /admin-marks/term — { classroom, subject, term, list: [{ student,
// marks: { test1?, test2?, work?: value | "غ" | "م" | null } }] }. Only the
// columns sent are touched; null clears one.
exports.saveTerm = async (req, res) => {
  try {
    const list = Array.isArray(req.body.list) ? req.body.list : [];
    if (list.length === 0) return res.status(400).json({ success: false, message: "مفيش درجات اتغيّرت." });

    const sheet = await loadTermSheet(req, res, req.body);
    if (!sheet) return undefined;
    const columns = TERM_COLUMNS(sheet.rules);
    const onSheet = new Set((await rosterOf(sheet.classroom, sheet.subject._id)).map((s) => String(s._id)));
    const owner = { classroom: sheet.classroom._id, teacher: sheet.teacher, school: sheet.classroom.school };
    const academicYear = sheet.classroom.academicYear;

    const testOps = [];
    const workOps = [];
    for (const item of list) {
      const studentId = idOf(item?.student);
      if (!onSheet.has(studentId)) {
        return res.status(400).json({ success: false, message: "فيه طالب مش في الفصل ده." });
      }
      const marks = item.marks || {};
      for (const key of Object.keys(marks)) {
        const column = columns.find((c) => c.key === key);
        if (!column) return res.status(400).json({ success: false, message: "العمود ده مش في كشف المادة." });
        const mark = markOf(marks[key], column.max);
        if (mark.error) {
          return res.status(400).json({
            success: false,
            message: `درجة «${column.label}» لازم تكون رقم من 0 لـ ${column.max}، أو «غ» للغايب، أو «م» للمنقطع.`,
          });
        }
        const at = { student: studentId, subject: sheet.subject._id, academicYear, term: sheet.term };
        const op =
          mark.value === null
            ? { deleteOne: { filter: key === "work" ? at : { ...at, testNo: key === "test1" ? 1 : 2 } } }
            : {
                updateOne: {
                  filter: key === "work" ? at : { ...at, testNo: key === "test1" ? 1 : 2 },
                  update: markUpdate("grade", mark, owner),
                  upsert: true,
                },
              };
        (key === "work" ? workOps : testOps).push(op);
      }
    }

    if (testOps.length) await TermTest.bulkWrite(testOps);
    if (workOps.length) await TermWork.bulkWrite(workOps);
    // Marks pupils brought from their old class for this term join it
    // (utils/classMoves.js).
    const at = { subject: sheet.subject._id, academicYear, term: sheet.term };
    await joinWaiting(sheet.classroom._id, "term", { ...at, testNo: 1 });
    await joinWaiting(sheet.classroom._id, "term", { ...at, testNo: 2 });
    await joinWaiting(sheet.classroom._id, "termWork", at);

    return res.status(200).json({
      success: true,
      message: list.length === 1 ? "اتحفظت درجات الطالب." : `اتحفظت درجات ${list.length} طالب.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
