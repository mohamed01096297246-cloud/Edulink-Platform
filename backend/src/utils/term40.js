const TermTest = require("../models/TermTest");
const Attendance = require("../models/Attendance");
const { computeMonthScores, monthAverage } = require("./weekScores");
const { monthsOfTerm, termSpan } = require("./schoolMonths");
const { isDailyMode } = require("./dailyAttendance");
const { averageToHalf } = require("./halfMarks");
const { isAbsent, isWithdrawn } = require("./absentMark");
const { isLump, termWorkOf } = require("./lumpMarks");

// The weekly40 scheme's month and term arithmetic (utils/gradebook.js),
// exactly as the paper register does it:
//   a month   = the average of its weeks' totals (each out of 40), a month
//               being four school weeks (utils/schoolMonths.js)
//   the term  = the average of its months (out of 40)
//             + الاختبار الأول (15) + الاختبار الثاني (15)
//             = أعمال السنة, out of 70
// plus the number of days the student was absent from the subject's
// lessons over the term. Shared by the printed register and anything that
// shows the same numbers on screen.

const round1 = (n) =>
  n === null || n === undefined || Number.isNaN(n) ? null : Math.round(n * 10) / 10;

// A month's average and the term's, as a whole mark or a half.
const average = averageToHalf;

const sum = (values) => {
  const nums = values.filter((v) => v !== null && v !== undefined);
  return nums.length ? round1(nums.reduce((a, b) => a + b, 0)) : null;
};

exports.computeTerm40 = async ({ classroom, subjectId, students, term }) => {
  const studentIds = students.map((s) => s._id);
  // A subject marked by the term (Subject.lumpMarks) has no months: its
  // أعمال السنة out of 40 is typed once (TermWork) and stands where the
  // months' average stands (utils/lumpMarks.js).
  const lump = await isLump(subjectId, classroom);
  const months = lump ? [] : monthsOfTerm(term);

  // Each month's average per student, over the weeks recorded in it.
  const monthAverages = {};
  // What reads «م» on a pupil's row (utils/absentMark.js): month1…, test1,
  // test2, and — when nothing else on it is a mark — weeksAverage and the
  // totals.
  const withdrawnOf = {};
  const work = lump ? await termWorkOf({ classroom, subjectId, term, students: studentIds }) : {};
  for (const month of months) {
    // eslint-disable-next-line no-await-in-loop -- four months of four weeks.
    const weeklyScores = (
      await computeMonthScores(classroom._id, subjectId, studentIds, month, "weekly40")
    ).filter(({ scores }) => scores);
    studentIds.forEach((id) => {
      const key = id.toString();
      if (!monthAverages[key]) monthAverages[key] = {};
      // A week with no تقييم أسبوعي doesn't pull the month down for it.
      monthAverages[key][month.month] = weeklyScores.length
        ? monthAverage(weeklyScores.map(({ weekStart, scores }) => ({ weekStart, ...scores[key] })), "weekly40")
        : null;
      // «م» every week of the month: no average, and the month reads م.
      if (
        monthAverages[key][month.month] === null &&
        weeklyScores.some(({ scores }) => scores[key]?.withdrawnWeek)
      ) {
        if (!withdrawnOf[key]) withdrawnOf[key] = {};
        withdrawnOf[key][`month${month.month}`] = true;
      }
    });
  }

  const tests = await TermTest.find({
    classroom: classroom._id,
    subject: subjectId,
    academicYear: classroom.academicYear,
    term,
  }).select("student testNo grade absent withdrawn");
  const testsOf = {};
  const missedOf = {};
  tests.forEach((t) => {
    const key = t.student.toString();
    if (!testsOf[key]) testsOf[key] = {};
    // «م»: منقطع — no mark, so nothing to add up; printed as م.
    if (isWithdrawn(t.withdrawn, t.grade)) {
      testsOf[key][t.testNo] = null;
      if (!withdrawnOf[key]) withdrawnOf[key] = {};
      withdrawnOf[key][`test${t.testNo}`] = true;
      return;
    }
    testsOf[key][t.testNo] = t.grade;
    // «غ»: missed the test — a 0, printed as غ (utils/absentMark.js).
    if (isAbsent(t.absent, t.grade)) {
      if (!missedOf[key]) missedOf[key] = {};
      missedOf[key][`test${t.testNo}`] = true;
    }
  });

  // Days absent: distinct days with an unexcused absence from this
  // subject's lessons during the term. A double lesson on one day is one
  // day, not two.
  const { start: termStart, end: termEnd } = termSpan(term);
  // On the daily register (one register a day, in the first period) an
  // absence belongs to the day, not to a subject — every subject's sheet
  // counts the days the student was away from school.
  const daily = await isDailyMode(classroom.school);
  const absences = await Attendance.find({
    student: { $in: studentIds },
    ...(daily ? {} : { subject: subjectId }),
    status: "absent",
    excused: { $ne: true },
    date: { $gte: termStart, $lte: termEnd },
    ...Attendance.GRADED_ONLY,
  }).select("student date");
  const absentDays = {};
  absences.forEach((a) => {
    const key = a.student.toString();
    if (!absentDays[key]) absentDays[key] = new Set();
    absentDays[key].add(new Date(a.date).toISOString().slice(0, 10));
  });

  // The typed أعمال السنة: «غ» is a 0 that reads غ, «م» no mark at all.
  Object.entries(work).forEach(([key, w]) => {
    if (w.absent) {
      if (!missedOf[key]) missedOf[key] = {};
      missedOf[key].work = true;
    }
    if (w.withdrawn) {
      if (!withdrawnOf[key]) withdrawnOf[key] = {};
      withdrawnOf[key].work = true;
      withdrawnOf[key].weeksAverage = true;
    }
  });

  const rows = {};
  studentIds.forEach((id) => {
    const key = id.toString();
    const monthly = monthAverages[key] || {};
    const weeksAverage = lump ? work[key]?.grade ?? null : average(Object.values(monthly));
    const test1 = testsOf[key]?.[1] ?? null;
    const test2 = testsOf[key]?.[2] ?? null;
    const testsTotal = sum([test1, test2]);
    const yearWork = sum([weeksAverage, testsTotal]);
    const withdrawn = { ...(withdrawnOf[key] || {}) };
    // A total with nothing in it but م reads م too.
    const anyWithdrawn = Object.keys(withdrawn).length > 0;
    if (anyWithdrawn && weeksAverage === null && Object.keys(withdrawn).some((k) => k.startsWith("month"))) {
      withdrawn.weeksAverage = true;
    }
    if (anyWithdrawn && testsTotal === null && (withdrawn.test1 || withdrawn.test2)) withdrawn.testsTotal = true;
    if (anyWithdrawn && yearWork === null) withdrawn.yearWork = true;
    rows[key] = {
      monthAverages: monthly,
      weeksAverage,
      test1,
      test2,
      absent: missedOf[key] || {},
      withdrawn,
      testsTotal,
      yearWork,
      absentDays: absentDays[key] ? absentDays[key].size : 0,
    };
  });

  return { months, rows, lump };
};
