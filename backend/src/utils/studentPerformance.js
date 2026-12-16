const Subject = require("../models/Subject");
const Schedule = require("../models/Schedule");
const ClassAssignment = require("../models/ClassAssignment");
const Homework = require("../models/Homework");
const HomeworkResult = require("../models/HomeworkResult");
const Attendance = require("../models/Attendance");
const TermTest = require("../models/TermTest");
const MonthlyGrade = require("../models/MonthlyGrade");
const Result = require("../models/Result");
const Behavior = require("../models/Behavior");
const { SCHEMES, schemeForClassroom } = require("./gradebook");
const { computeWeekScores, monthAverage, recordedWeeks } = require("./weekScores");
const { otherLanguagesFor } = require("./secondLanguage");
const { monthsOfTerm, termSpan, termOfDate } = require("./schoolMonths");
const { isDailyMode } = require("./dailyAttendance");
const { averageToHalf } = require("./halfMarks");
const { isAbsent, isWithdrawn } = require("./absentMark");
const { isInTotal } = require("./subjectsInTotal");
const { WORK_MAX, lumpIn, termWorkOf } = require("./lumpMarks");

// "أدائي" — one student's standing in each subject over a term, built from
// exactly the numbers their teachers record and the register prints: every
// week's marks, each month's average of its weeks (a month being four
// school weeks, utils/schoolMonths.js), and (on weekly40) the two term
// tests and أعمال السنة out of 70. Alongside: homework handed in,
// attendance in that subject's lessons, and praise notes.

// The classic monthly tests are filed by calendar month
// (monthlyGradeController), the first term's running through January.
const TEST_MONTHS = { 1: [9, 10, 11, 12, 1], 2: [2, 3, 4, 5] };

const round1 = (n) => (n === null || Number.isNaN(n) ? null : Math.round(n * 10) / 10);
// Month and term averages as a whole mark or a half, as the register prints
// them (utils/halfMarks).
const average = averageToHalf;

const yearForMonth = (month, academicYear) => {
  const [first, second] = String(academicYear || "").split("/").map(Number);
  if (!first) return new Date().getUTCFullYear();
  return month >= 9 ? first : second || first + 1;
};

const subjectPerformance = async ({ student, classroom, subject, scheme, term, daily }) => {
  const rules = SCHEMES[scheme];
  // Marked by the term (utils/lumpMarks.js): no weeks or months — its
  // أعمال السنة out of 40 is typed once, and stands for the months' average.
  const lump = lumpIn(subject, scheme);
  const months = lump ? [] : monthsOfTerm(term);
  const { start, end } = termSpan(term);
  const inTerm = { $gte: start, $lte: end };
  const where = { classroom: classroom._id, subject: subject._id };

  // The weeks the teacher recorded something for — the weeks the register
  // lists.
  const weekStarts = lump ? [] : await recordedWeeks(classroom._id, subject._id, inTerm, scheme);

  const key = String(student._id);
  const weeks = await Promise.all(
    weekStarts.map(async (weekStart) => {
      const scores = await computeWeekScores(classroom._id, subject._id, [student._id], weekStart, scheme);
      const mine = scores[key] || {};
      return {
        weekStart,
        homeworkScore: mine.homeworkScore ?? null,
        weeklyEvalScore: mine.weeklyEvalScore ?? null,
        attendanceScore: mine.attendanceScore ?? null,
        classworkScore: rules.classwork ? mine.classworkScore ?? null : undefined,
        total: mine.total ?? null,
        // The columns that read «غ», and those that read «م» — no mark — and
        // whether the whole week is م, with no total (utils/absentMark.js).
        absent: mine.absent || {},
        withdrawn: mine.withdrawn || {},
        withdrawnWeek: Boolean(mine.withdrawnWeek),
        // The columns taken off that week (utils/markingSkips.js) — the week
        // is out of the rest (`outOf`), not short by them. weeklyEvalApplies
        // is what an app from before 2026-11 reads.
        weeklyEvalApplies: mine.weeklyEvalApplies ?? true,
        skipped: mine.skipped || [],
        outOf: mine.outOf ?? rules.weekTotal,
      };
    }),
  );

  const monthAverages = months.map((m) => {
    const inMonth = new Set(m.weekStarts.map((d) => d.getTime()));
    const monthWeeks = weeks.filter((w) => inMonth.has(new Date(w.weekStart).getTime()));
    const monthAvg = monthAverage(monthWeeks, scheme);
    return {
      schoolMonth: m.month,
      label: m.label,
      from: m.from,
      to: m.to,
      // The calendar month the school month starts in: what an app from
      // before school months names it by.
      month: m.from.getUTCMonth() + 1,
      year: m.from.getUTCFullYear(),
      // A week with no تقييم أسبوعي doesn't pull the month down for it.
      average: monthAvg,
      // Every week the pupil has in it is «م»: no average, reads م.
      withdrawn: monthAvg === null && monthWeeks.some((w) => w.withdrawnWeek),
    };
  });
  const work = lump
    ? (await termWorkOf({ classroom, subjectId: subject._id, term, students: [student._id] }))[key] || null
    : null;
  const weeksAverage = lump ? work?.grade ?? null : average(monthAverages.map((m) => m.average));

  const [homework, attendance, praise, tests, monthly, exams] = await Promise.all([
    Homework.find({ ...where, createdAt: inTerm }).select("_id"),
    // A daily register's absences belong to the day, not a subject.
    Attendance.find({
      student: student._id,
      ...(daily ? {} : { subject: subject._id }),
      date: inTerm,
      ...Attendance.GRADED_ONLY,
    }).select("status excused date"),
    Behavior.countDocuments({ student: student._id, subject: subject._id, type: "positive", date: inTerm }),
    scheme === "weekly40"
      ? TermTest.find({ student: student._id, subject: subject._id, academicYear: classroom.academicYear, term })
          .select("testNo grade absent withdrawn")
      : [],
    scheme === "weekly40"
      ? []
      : MonthlyGrade.find({
          student: student._id,
          subject: subject._id,
          $or: TEST_MONTHS[term].map((month) => ({ month, year: yearForMonth(month, classroom.academicYear) })),
        }).select("month year grade absent withdrawn"),
    Result.find({ student: student._id, subject: subject._id })
      .populate("exam", "title")
      .select("exam grade"),
  ]);

  const results = homework.length
    ? await HomeworkResult.find({ student: student._id, homework: { $in: homework.map((h) => h._id) } })
        .select("status")
    : [];

  const absentDays = new Set(
    attendance
      .filter((a) => a.status === "absent" && !a.excused)
      .map((a) => new Date(a.date).toISOString().slice(0, 10)),
  ).size;

  const out = {
    subjectId: subject._id,
    subject: subject.name,
    // Added up into the pupil's total (utils/subjectsInTotal.js); the app
    // shows only these on «أدائي».
    inTotal: isInTotal(subject.name),
    weeks,
    monthAverages,
    weeksAverage,
    homework: {
      set: homework.length,
      submitted: results.filter((r) => r.status === "submitted").length,
      missing: results.filter((r) => r.status === "missing").length,
    },
    attendance: {
      present: attendance.filter((a) => a.status === "present").length,
      late: attendance.filter((a) => a.status === "late").length,
      absent: attendance.filter((a) => a.status === "absent").length,
      absentDays,
    },
    praise,
    exams: exams.map((r) => ({ _id: r._id, exam: r.exam?.title || "", grade: r.grade, outOf: 100 })),
  };

  if (scheme === "weekly40") {
    // A test that is «م» has no mark: nothing to add up (utils/absentMark.js).
    const left = (n) => tests.some((t) => t.testNo === n && isWithdrawn(t.withdrawn, t.grade));
    const test = (n) => (left(n) ? null : tests.find((t) => t.testNo === n)?.grade ?? null);
    const test1 = test(1);
    const test2 = test(2);
    const testsTotal = test1 === null && test2 === null ? null : (test1 || 0) + (test2 || 0);
    const missed = (n) => tests.some((t) => t.testNo === n && isAbsent(t.absent, t.grade));
    out.tests = {
      test1,
      test2,
      total: testsTotal,
      absent: { test1: missed(1), test2: missed(2) },
      withdrawn: { test1: left(1), test2: left(2) },
    };
    out.yearWork =
      weeksAverage === null && testsTotal === null ? null : round1((weeksAverage || 0) + (testsTotal || 0));
    if (lump) {
      // The typed أعمال السنة out of 40, with its غ / م.
      out.lumpMarks = true;
      out.work = work
        ? { grade: work.grade, outOf: WORK_MAX, absent: work.absent, withdrawn: work.withdrawn }
        : null;
    }
  } else {
    out.monthlyTests = monthly
      .map((m) => ({
        month: m.month,
        year: m.year,
        grade: m.grade,
        outOf: 15,
        absent: isAbsent(m.absent, m.grade),
        withdrawn: isWithdrawn(m.withdrawn, m.grade),
      }))
      .sort((a, b) => a.year - b.year || a.month - b.month);
  }

  // Who teaches it: the class assignment first, then the timetable.
  const assignment = await ClassAssignment.findOne(where).populate("teacher", "firstName lastName");
  const lesson = assignment ? null : await Schedule.findOne(where).populate("teacher", "firstName lastName");
  const teacher = assignment?.teacher || lesson?.teacher;
  out.teacher = teacher ? `${teacher.firstName} ${teacher.lastName}` : "";

  out.hasData = Boolean(
    weeks.length > 0 ||
    out.homework.set > 0 ||
    attendance.length > 0 ||
    exams.length > 0 ||
    Boolean(out.work) ||
    (out.tests && out.tests.total !== null) ||
    (out.monthlyTests && out.monthlyTests.length > 0),
  );

  return out;
};

// Every subject taught to the student's grade, for one term — less one that
// is taught but not marked (Subject.noMarks).
const studentPerformance = async ({ student, term, today }) => {
  const classroom = student.classroom;
  const scheme = await schemeForClassroom(classroom);
  const rules = SCHEMES[scheme];
  const daily = await isDailyMode(student.school);
  const chosenTerm = [1, 2].includes(Number(term)) ? Number(term) : termOfDate(today);

  // The other languages of the class's «مادة ثانية» aren't the student's.
  const otherLanguages = await otherLanguagesFor(student);
  const subjects = await Subject.find({
    school: student.school,
    noMarks: { $ne: true },
    ...Subject.coveringGrade(student.grade?._id || student.grade),
    ...(otherLanguages.length ? { _id: { $nin: otherLanguages } } : {}),
  }).sort({ name: 1 });

  const perSubject = await Promise.all(
    subjects.map((subject) =>
      subjectPerformance({ student, classroom, subject, scheme, term: chosenTerm, daily }),
    ),
  );

  return {
    scheme,
    term: chosenTerm,
    academicYear: classroom.academicYear,
    max: rules.max,
    weekTotal: rules.weekTotal,
    termTestMax: rules.termTestMax || null,
    termTotal: rules.termTotal || null,
    subjects: perSubject,
  };
};

module.exports = { studentPerformance };
