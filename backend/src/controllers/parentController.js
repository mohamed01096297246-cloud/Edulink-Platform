const Student = require("../models/Student");
const Attendance = require("../models/Attendance");
const Behavior = require("../models/Behavior");
const HomeworkResult = require("../models/HomeworkResult");
const Result = require("../models/Result");
const User = require("../models/User");
const Schedule = require("../models/Schedule");
const Subject = require("../models/Subject");
const WeeklyEvaluation = require("../models/WeeklyEvaluation");
const CourseworkOverride = require("../models/CourseworkOverride");
const { buildStudentReport } = require("../utils/reportBuilder");
const { testMarksOf } = require("../utils/testMarks");
const { SCHEMES, DEFAULT_SCHEME, schemeForClassroom } = require("../utils/gradebook");
const { computeWeekScores, toWeekStart, weekEnd } = require("../utils/weekScores");
const { subjectsTakenBy } = require("../utils/secondLanguage");
const { hasWeeklyEval } = require("../utils/schoolMonths");
const { skipsInWindow, skipsAt } = require("../utils/markingSkips");
const { isAbsent, isWithdrawn } = require("../utils/absentMark");
const { lumpIn } = require("../utils/lumpMarks");
const Grade = require("../models/Grade");
const School = require("../models/School");
const { stageOfGrade } = require("../utils/stages");
const { studentPerformance } = require("../utils/studentPerformance");
const { schoolTimezone, schoolToday } = require("../utils/schoolDay");

// «مستوى أولادي» shows a primary-stage child's level overall and in each
// subject, with each subject's marks behind it — the student's «أدائي»,
// read by the parent (Mohamed, 2026-12-05). Every other child keeps the
// activity summary (getStudentReport). Stages listed here get the levels,
// in a school with School.features.parentLevels on — the demo school only
// until Mohamed has seen it and approved it for real parents.
const LEVELS_STAGES = new Set(["primary"]);
const schoolHasLevels = async (schoolId) =>
  Boolean(schoolId && (await School.findById(schoolId).select("features").lean())?.features?.parentLevels);

exports.getParentDashboard = async (req, res) => {
  try {
    const parentUser = await User.findById(req.user.id);
    const linkedIds = parentUser?.linkedStudents || [];
    const students = await Student.find({
      $or: [{ parent: req.user.id }, { _id: { $in: linkedIds } }],
    }).populate("classroom", "name grade school");

    if (!students || students.length === 0) {
      return res.status(200).json({
        parentName: req.user.firstName,
        children: [],
      });
    }

    const childrenData = await Promise.all(
      students.map(async (student) => {
        // Cover-lesson records are excluded here for the same reason they are
        // excluded from the report: they say nothing about the child's work
        // in any subject, so they must not shift the present/absent counts a
        // parent reads on the home screen.
        const attendance = await Attendance.find({
          student: student._id,
          ...Attendance.GRADED_ONLY,
        });
        const present = attendance.filter((a) => a.status === "present").length;
        const absent = attendance.filter((a) => a.status === "absent").length;

        const behaviors = await Behavior.find({ student: student._id })
          .populate("teacher", "firstName lastName")
          .sort({ createdAt: -1 });

        const homeworkResults = await HomeworkResult.find({
          student: student._id,
        })
          .populate("homework", "title subject")
          .sort({ createdAt: -1 });

        const examResults = await Result.find({ student: student._id })
          .populate("exam", "title subject totalMarks")
          .sort({ createdAt: -1 });

        const gradeDoc = student.classroom
          ? await Grade.findById(student.classroom.grade).select("name stage").lean()
          : null;
        const stage = stageOfGrade(gradeDoc);

        return {
          studentInfo: {
            id: student._id,
            fullName: `${student.firstName} ${student.lastName}`,
            classroom: student.classroom ? student.classroom.name : "غير محدد",
            classroomId: student.classroom ? student.classroom._id : null,
            grade: student.classroom ? student.classroom.grade : "",
            // How the child's stage is marked (utils/gradebook.js) — weekly40
            // has the term's two tests where classic has a monthly test.
            gradebook: student.classroom ? await schemeForClassroom(student.classroom) : DEFAULT_SCHEME,
            stage: stage || null,
            // «مستوى أولادي» opens on the levels (getPerformance) rather than
            // the activity summary. An app from before reads neither.
            levelsReport: LEVELS_STAGES.has(stage) && (await schoolHasLevels(student.school)),
          },
          attendance: { present, absent, totalDays: attendance.length },
          behaviors,
          homeworkResults,
          examResults,
        };
      }),
    );
    res.status(200).json({
      parentName: req.user.firstName,
      children: childrenData,
    });
  } catch (err) {
    res.status(500).json({ message: "خطأ داخلي في السيرفر: " + err.message });
  }
};

const VALID_PERIODS = ["daily", "weekly", "monthly"];

exports.getStudentReport = async (req, res) => {
  try {
    const { studentId } = req.params;
    const period = VALID_PERIODS.includes(req.query.period)
      ? req.query.period
      : "weekly";

    const student = await Student.findById(studentId);

    if (!student) {
      return res.status(404).json({ message: "الطالب غير موجود" });
    }

    const parentUser = await User.findById(req.user.id);
    const linkedIds = (parentUser?.linkedStudents || []).map((id) =>
      id.toString()
    );
    const isOwnChild =
      String(student.parent) === req.user.id ||
      linkedIds.includes(student._id.toString());

    if (!isOwnChild) {
      return res.status(403).json({
        message: "غير مصرح لك بعرض تقرير هذا الطالب.",
      });
    }

    const report = await buildStudentReport(studentId, period);

    res.status(200).json({ success: true, data: report });
  } catch (err) {
    res.status(500).json({ message: "خطأ داخلي في السيرفر: " + err.message });
  }
};

// Activity subjects carry no weekly evaluation worth showing a parent, so
// تقييم الأسبوع leaves them out. Names are compared loosely because each
// school spells them its own way (مكتبه / مكتبة، موسيقي / موسيقى،
// القرءان الكريم); تربية رياضية is Future's name for العاب.
const normalizeSubjectName = (name) =>
  String(name || "")
    .replace(/[ً-ْ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ء/g, "")
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^ال/, ""))
    .join("");
const NOT_IN_WEEK_EVALUATION = new Set(
  ["العاب", "تربية رياضية", "مكتبة", "موسيقى", "تربية فنية", "القرآن الكريم"].map(normalizeSubjectName),
);

// تقييم الأسبوع: the week's التقييم الأسبوعي mark in every subject the child
// takes, each as a percentage of what the class's scheme marks it out of
// (10 classic, 20 weekly40). Without a weekStart it opens on the latest week
// the child has a mark in, so the parent never lands on an empty week that
// simply hasn't been marked yet.
exports.getWeekEvaluation = async (req, res) => {
  try {
    const student = await Student.findById(req.params.studentId);
    if (!student) {
      return res.status(404).json({ message: "الطالب غير موجود" });
    }

    const parentUser = await User.findById(req.user.id);
    const linkedIds = (parentUser?.linkedStudents || []).map(String);
    if (String(student.parent) !== req.user.id && !linkedIds.includes(String(student._id))) {
      return res.status(403).json({ message: "غير مصرح لك بعرض تقييم هذا الطالب." });
    }

    let weekStart = req.query.weekStart ? toWeekStart(req.query.weekStart) : null;
    // Opens on the latest week that had a تقييم أسبوعي (utils/schoolMonths.js);
    // a week without one shows none, whatever was filed under it.
    // Nor does one whose evaluations the school took off for the child's
    // class (utils/markingSkips.js) — and one the school put back counts.
    if (!weekStart) {
      const recent = await WeeklyEvaluation.find({ student: student._id })
        .sort({ weekStart: -1 })
        .limit(60)
        .select("weekStart subject")
        .lean();
      const off = recent.length
        ? await skipsInWindow([student.classroom], recent[recent.length - 1].weekStart, recent[0].weekStart)
        : new Map();
      const latest = recent.find((e) => !skipsAt(off, student.classroom, e.subject, e.weekStart).has("weeklyEvalScore"));
      weekStart = toWeekStart(latest ? latest.weekStart : new Date());
    }

    const [filed, scheduledSubjects, scheme, takenOff] = await Promise.all([
      WeeklyEvaluation.find({
        student: student._id,
        weekStart: { $gte: weekStart, $lte: weekEnd(weekStart) },
      }).select("subject score absent withdrawn"),
      student.classroom ? Schedule.distinct("subject", { classroom: student.classroom }) : [],
      student.classroom ? schemeForClassroom(student.classroom) : "classic",
      // The subjects whose تقييم أسبوعي the school took off this week for the
      // child's class (utils/markingSkips.js): none, whatever was filed.
      student.classroom ? skipsInWindow([student.classroom], weekStart, weekStart) : new Map(),
    ]);
    const max = (SCHEMES[scheme] || SCHEMES.classic).max.weeklyEvalScore;
    const evalTakenOff = (subjectId) =>
      skipsAt(takenOff, student.classroom, subjectId, weekStart).has("weeklyEvalScore");
    const evaluations = filed.filter((e) => !evalTakenOff(e.subject));

    const scoreOf = new Map(evaluations.map((e) => [String(e.subject), e.score]));
    // «غ»: away that week — a 0 in every sum, shown as absent (utils/absentMark.js).
    const absentIn = new Set(evaluations.filter((e) => isAbsent(e.absent, e.score)).map((e) => String(e.subject)));
    // «م»: منقطع — no mark, left out of the overall figure.
    const withdrawnIn = new Set(
      evaluations.filter((e) => isWithdrawn(e.withdrawn, e.score)).map((e) => String(e.subject)),
    );
    // The class's other second languages aren't this child's subjects.
    const taken = await subjectsTakenBy(student, scheduledSubjects.filter(Boolean).map(String));
    const subjectIds = [...new Set([...taken, ...scoreOf.keys()])];
    const subjectDocs = await Subject.find({ _id: { $in: subjectIds } }).select("name noMarks lumpMarks");

    // A subject marked by the term has no week (utils/lumpMarks.js).
    const subjects = subjectDocs
      .filter((s) => !s.noMarks && !lumpIn(s, scheme) && !NOT_IN_WEEK_EVALUATION.has(normalizeSubjectName(s.name)))
      .map((s) => {
        const score = scoreOf.has(String(s._id)) ? scoreOf.get(String(s._id)) : null;
        return {
          subjectId: s._id,
          name: s.name,
          score,
          max,
          percent: score === null ? null : Math.round((score / max) * 100),
          absent: absentIn.has(String(s._id)),
          withdrawn: withdrawnIn.has(String(s._id)),
          // No تقييم أسبوعي in this subject this week, rather than not yet.
          skipped: evalTakenOff(s._id),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, "ar"));

    const marked = subjects.filter((s) => s.score !== null && !s.withdrawn);
    const overall = marked.length
      ? Math.round((marked.reduce((sum, s) => sum + s.score, 0) / (marked.length * max)) * 100)
      : null;

    res.status(200).json({
      success: true,
      data: {
        weekStart: weekStart.toISOString().slice(0, 10),
        max,
        overall,
        subjects,
        // A week with no تقييم أسبوعي anywhere, unless the school put it back
        // in one of the child's subjects.
        noWeeklyEval: !hasWeeklyEval(weekStart) && subjects.every((s) => s.skipped),
      },
    });
  } catch (err) {
    res.status(500).json({ message: "خطأ داخلي في السيرفر: " + err.message });
  }
};

// درجة الواجب: the week's الواجب mark in every subject the child takes —
// out of 5 classic, 10 weekly40 — worked out exactly as the teacher's
// register does (utils/weekScores.js), so the parent reads the teacher's own
// number. Without a weekStart it opens on the latest week, up to this one,
// that the child has a mark in.
exports.getHomeworkWeek = async (req, res) => {
  try {
    const student = await Student.findById(req.params.studentId);
    if (!student) {
      return res.status(404).json({ message: "الطالب غير موجود" });
    }

    const parentUser = await User.findById(req.user.id);
    const linkedIds = (parentUser?.linkedStudents || []).map(String);
    if (String(student.parent) !== req.user.id && !linkedIds.includes(String(student._id))) {
      return res.status(403).json({ message: "غير مصرح لك بعرض درجات هذا الطالب." });
    }

    let weekStart = req.query.weekStart ? toWeekStart(req.query.weekStart) : null;
    if (!weekStart) {
      const thisWeek = toWeekStart(new Date());
      const latest = await CourseworkOverride.findOne({
        student: student._id,
        homeworkScore: { $ne: null },
        weekStart: { $lte: thisWeek },
      })
        .sort({ weekStart: -1 })
        .select("weekStart");
      weekStart = latest ? toWeekStart(latest.weekStart) : thisWeek;
    }

    const scheme = student.classroom ? await schemeForClassroom(student.classroom) : "classic";
    const max = (SCHEMES[scheme] || SCHEMES.classic).max.homeworkScore;

    const subjectIds = student.classroom
      ? await subjectsTakenBy(
          student,
          (await Schedule.distinct("subject", { classroom: student.classroom })).filter(Boolean).map(String),
        )
      : [];
    const subjectDocs = (await Subject.find({ _id: { $in: subjectIds } }).select("name noMarks lumpMarks")).filter(
      (s) => !s.noMarks && !lumpIn(s, scheme) && !NOT_IN_WEEK_EVALUATION.has(normalizeSubjectName(s.name)),
    );

    const subjects = (
      await Promise.all(
        subjectDocs.map(async (s) => {
          const scores = await computeWeekScores(student.classroom, s._id, [student._id], weekStart, scheme);
          const mine = scores[String(student._id)];
          const score = mine?.homeworkScore ?? null;
          return {
            subjectId: s._id,
            name: s.name,
            score,
            max,
            absent: Boolean(mine?.absent?.homeworkScore),
            withdrawn: Boolean(mine?.withdrawn?.homeworkScore),
            // الواجب taken off this week (utils/markingSkips.js).
            skipped: Boolean(mine?.skipped?.includes("homeworkScore")),
          };
        }),
      )
    ).sort((a, b) => a.name.localeCompare(b.name, "ar"));

    res.status(200).json({
      success: true,
      data: { weekStart: weekStart.toISOString().slice(0, 10), max, subjects },
    });
  } catch (err) {
    res.status(500).json({ message: "خطأ داخلي في السيرفر: " + err.message });
  }
};

// اختبار الشهر: every monthly-test mark the child has this school year,
// month by month, newest first — on weekly40 (utils/gradebook.js) the
// term's two tests instead, as the register lists them (utils/testMarks.js).
exports.getMonthlyTests = async (req, res) => {
  try {
    const student = await Student.findById(req.params.studentId).populate("classroom", "academicYear grade school");
    if (!student) {
      return res.status(404).json({ message: "الطالب غير موجود" });
    }

    const parentUser = await User.findById(req.user.id);
    const linkedIds = (parentUser?.linkedStudents || []).map(String);
    if (String(student.parent) !== req.user.id && !linkedIds.includes(String(student._id))) {
      return res.status(403).json({ message: "غير مصرح لك بعرض درجات هذا الطالب." });
    }

    res.status(200).json({ success: true, data: await testMarksOf(student) });
  } catch (err) {
    res.status(500).json({ message: "خطأ داخلي في السيرفر: " + err.message });
  }
};

// «مستوى أولادي» for a primary-stage child: the child's standing in every
// subject over a term — the very numbers the student's «أدائي» reads
// (utils/studentPerformance.js): weeks, month averages, the monthly tests,
// homework and attendance. ?term=1|2, the current term by default.
exports.getPerformance = async (req, res) => {
  try {
    const student = await Student.findById(req.params.studentId)
      .populate("classroom", "name grade school academicYear")
      .populate("grade", "name stage");
    if (!student) {
      return res.status(404).json({ message: "الطالب غير موجود" });
    }

    const parentUser = await User.findById(req.user.id);
    const linkedIds = (parentUser?.linkedStudents || []).map(String);
    if (String(student.parent) !== req.user.id && !linkedIds.includes(String(student._id))) {
      return res.status(403).json({ message: "غير مصرح لك بعرض مستوى هذا الطالب." });
    }

    if (!student.classroom) {
      return res.status(200).json({ success: true, data: { subjects: [] } });
    }

    const { startOfDay } = schoolToday(await schoolTimezone(student.school));
    const data = await studentPerformance({ student, term: req.query.term, today: startOfDay });
    res.status(200).json({ success: true, data });
  } catch (err) {
    res.status(500).json({ message: "خطأ داخلي في السيرفر: " + err.message });
  }
};
