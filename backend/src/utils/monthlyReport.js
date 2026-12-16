const Student = require("../models/Student");
const Subject = require("../models/Subject");
const School = require("../models/School");
const TermTest = require("../models/TermTest");
const MonthlyGrade = require("../models/MonthlyGrade");
const Attendance = require("../models/Attendance");
const Behavior = require("../models/Behavior");
const Homework = require("../models/Homework");
const HomeworkResult = require("../models/HomeworkResult");
const { SCHEMES, schemeForClassroom } = require("./gradebook");
const { computeMonthScores, monthAverage } = require("./weekScores");
const { reportMonth, previousReportMonth } = require("./reportMonths");
const { toHalf, averageToHalf } = require("./halfMarks");
const { isAbsent, isWithdrawn } = require("./absentMark");
const { isInTotal } = require("./subjectsInTotal");
const { otherLanguagesFor } = require("./secondLanguage");
const { adviceFor, levelOf } = require("./monthlyReportAdvice");

// «تقريري الشهري» — one student's month (utils/reportMonths.js: a school
// month, or on weekly40 the two months the term's tests close — «أكتوبر»
// weeks 2–5, «نوفمبر» weeks 7–11), read off the same marks the register prints, with
// what the app's screens don't say: where in each subject the marks went,
// how the month compares with the class's and with the month before, and
// what to do next month (utils/monthlyReportAdvice.js). The PDF is
// utils/monthlyReportPdf.js.

// The two term tests of weekly40 belong to the term's first two months
// (Future's monthly certificate: «شهر أكتوبر» is month 1 with test 1).
const TERM_TEST_OF_MONTH = { 1: 1, 2: 2, 5: 1, 6: 2 };
const COLUMN_LABELS = {
  homeworkScore: "الواجب",
  weeklyEvalScore: "التقييم الأسبوعي",
  attendanceScore: "مواظبة وسلوك",
  classworkScore: "كراسة الحصة",
};

const sum = (values) => values.reduce((a, b) => a + b, 0);
const mean = (values) => (values.length ? sum(values) / values.length : null);

// One pupil's entries for the month's recorded weeks, as monthAverage takes
// them.
const entriesOf = (weeks, key) =>
  weeks.filter((w) => w.scores && w.scores[key]).map((w) => ({ weekStart: w.weekStart, ...w.scores[key] }));

// A column's average over the month: the weeks it is open in, the teacher
// entered it for the class (`entered`, by week) and the pupil isn't «م» — a
// pupil left out where classmates have a mark counted as 0, as the
// register's total counts them. A column nobody has a mark in yet is null,
// not a 0 the student never got.
const columnAverage = (entries, key, entered) => {
  const values = entries
    .filter(
      (e) =>
        entered.has(new Date(e.weekStart).getTime()) &&
        !e.withdrawnWeek &&
        !(e.skipped || []).includes(key) &&
        !(e.withdrawn || {})[key],
    )
    .map((e) => e[key] ?? 0);
  return values.length ? toHalf(mean(values)) : null;
};

// The weeks the class has any mark in a column.
const enteredWeeks = (weeks, key) =>
  new Set(
    weeks
      .filter((w) => w.scores && Object.values(w.scores).some((e) => e[key] !== null && e[key] !== undefined))
      .map((w) => new Date(w.weekStart).getTime()),
  );

const testOf = (tests, key) => {
  const t = tests.find((x) => String(x.student) === key);
  if (!t) return null;
  if (isWithdrawn(t.withdrawn, t.grade)) return { grade: null, withdrawn: true, absent: false };
  return { grade: t.grade, absent: isAbsent(t.absent, t.grade), withdrawn: false };
};

// The month's test: weekly40's term test of that month, or the classic
// monthly test of the calendar month the school month ends in — month 1
// (20/9–15/10) is October's test, month 2 (18/10–12/11) November's. Until
// 2026-11-15 it was the month it starts in, which gave month 1 September's
// (none) and month 2 October's. A month weekly40 has no test for gives
// { tests: [], testMax: null }.
const monthTests = async ({ classroom, subject, scheme, month, roster }) => {
  if (scheme === "weekly40") {
    const testNo = TERM_TEST_OF_MONTH[month.month];
    if (!testNo) return { tests: [], testMax: null };
    const tests = await TermTest.find({
      classroom: classroom._id,
      subject: subject._id,
      academicYear: classroom.academicYear,
      term: month.term,
      testNo,
    }).select("student grade absent withdrawn");
    return { tests, testMax: SCHEMES[scheme].termTestMax };
  }
  const tests = await MonthlyGrade.find({
    student: { $in: roster },
    subject: subject._id,
    month: month.to.getUTCMonth() + 1,
    year: month.to.getUTCFullYear(),
  }).select("student grade absent withdrawn");
  return { tests, testMax: 15 };
};

const subjectMonth = async ({ student, classroom, subject, scheme, month, previous, roster }) => {
  const rules = SCHEMES[scheme];
  const key = String(student._id);
  const columns = Object.keys(rules.max).filter((k) => COLUMN_LABELS[k]);

  const [weeks, before, { tests, testMax }] = await Promise.all([
    computeMonthScores(classroom._id, subject._id, roster, month, scheme),
    previous ? computeMonthScores(classroom._id, subject._id, [student._id], previous, scheme) : null,
    monthTests({ classroom, subject, scheme, month, roster }),
  ]);

  // A pupil the teacher entered nothing for all month — one who joined the
  // class after it — has no month here rather than a 0.
  const entered = (entries) => entries.some((e) => columns.some((c) => e[c] !== null && e[c] !== undefined));
  const markOf = (entries) => (entered(entries) ? monthAverage(entries, scheme) : null);
  const mine = entriesOf(weeks, key);
  const hasMarks = entered(mine);
  const monthMark = markOf(mine);
  const classMarks = roster
    .map((id) => monthAverage(entriesOf(weeks, String(id)), scheme))
    .filter((v) => v !== null);

  // Every pupil's month mark and test, for the student's rank in the class.
  const classScores = roster.map((id) => {
    const t = testMax ? testOf(tests, String(id)) : null;
    return { id: String(id), mark: markOf(entriesOf(weeks, String(id))), test: t && t.grade !== null ? t.grade : null };
  });

  const test = testMax ? testOf(tests, key) : null;
  const classTests = testMax
    ? roster.map((id) => testOf(tests, String(id))).filter((t) => t && t.grade !== null).map((t) => t.grade)
    : [];

  const recordedWeeks = weeks.filter((w) => w.scores).length;
  const weekRows = weeks.map((w) => {
    const e = w.scores && w.scores[key];
    return {
      weekStart: w.weekStart,
      recorded: Boolean(w.scores),
      total: e && !e.withdrawnWeek ? e.total : null,
      outOf: e ? e.outOf : rules.weekTotal,
      withdrawn: Boolean(e && e.withdrawnWeek),
    };
  });

  // Marks recorded «غ» this month: what they cost is what the pupil earns in
  // that column on the weeks they were there.
  const absences = [];
  columns.forEach((col) => {
    if (!hasMarks) return;
    const missed = mine.filter((e) => (e.absent || {})[col] && !(e.skipped || []).includes(col));
    if (!missed.length) return;
    const open = mine.filter((e) => !(e.withdrawn || {})[col] && !(e.skipped || []).includes(col));
    const present = open.filter((e) => !(e.absent || {})[col]).map((e) => e[col] ?? 0);
    // What the zeros took off the month's column: the pupil's usual mark on
    // those weeks, spread over the weeks the column is averaged over.
    const cost = present.length ? (mean(present) * missed.length) / open.length : null;
    absences.push({ column: col, label: COLUMN_LABELS[col], count: missed.length, cost });
  });
  if (test && test.absent) absences.push({ column: "test", label: "اختبار الشهر", count: 1, cost: null });

  return {
    subjectId: subject._id,
    subject: subject.name,
    weekTotal: rules.weekTotal,
    monthMark,
    previousMark: before ? monthAverage(entriesOf(before, key), scheme) : null,
    withdrawnMonth: monthMark === null && mine.some((e) => e.withdrawnWeek),
    classAverage: averageToHalf(classMarks),
    classTop: classMarks.length ? Math.max(...classMarks) : null,
    classCount: classMarks.length,
    columns: columns.map((col) => ({
      key: col,
      label: COLUMN_LABELS[col],
      max: rules.max[col],
      average: hasMarks ? columnAverage(mine, col, enteredWeeks(weeks, col)) : null,
      full: mine.length > 0 && mine.every((e) => (e.skipped || []).includes(col) || e[col] === rules.max[col]),
    })),
    test: testMax ? { ...(test || { grade: null, absent: false, withdrawn: false }), max: testMax } : null,
    classTestAverage: averageToHalf(classTests),
    classScores,
    weeks: weekRows,
    recordedWeeks,
    absences,
  };
};

// Days with an unexcused absence, as the app's «يومي» counts them.
const absentDaysIn = async (student, from, to) => {
  const records = await Attendance.find({
    student: student._id,
    date: { $gte: from, $lte: to },
    ...Attendance.GRADED_ONLY,
  }).select("status excused date");
  const days = new Set(
    records.filter((r) => r.status === "absent" && !r.excused).map((r) => new Date(r.date).toISOString().slice(0, 10)),
  );
  return days.size;
};

const missingHomeworkIn = async (student, classroom, from, to) => {
  const set = await Homework.find({ classroom: classroom._id, createdAt: { $gte: from, $lte: to } }).select("_id");
  if (!set.length) return 0;
  return HomeworkResult.countDocuments({
    student: student._id,
    homework: { $in: set.map((h) => h._id) },
    status: "missing",
  });
};

// The share of the month's marks a pupil earned over the subjects given:
// each month mark out of a week's total, each test out of its own.
const overallOf = (subjects, markOf, testOf_) => {
  let earned = 0;
  let possible = 0;
  subjects.forEach((s) => {
    const m = markOf(s);
    if (m !== null && m !== undefined) {
      earned += m;
      possible += s.weekTotal;
    }
    const t = testOf_(s);
    if (t !== null && t !== undefined && s.test) {
      earned += t;
      possible += s.test.max;
    }
  });
  return possible ? { earned: toHalf(earned), possible, percent: Math.round((earned / possible) * 100) } : null;
};

// From this school month on, the report gives the student's rank in the
// class where it gave the class's average (Mohamed, 2026-11-15: first from
// month 2, then the same day «توصل للطلبة في التقرير بتاع الشهر اللي اخدوا
// اختبار الشهر» — month 1 too). A report opens once its test is in, so the
// rank always counts the test.
const RANK_FROM_MONTH = 1;

// From this school month on, every school's report waits for the month's
// test (Mohamed, 2026-11-15: «ما تفتحش لأي حد تقرير الشهر التاني إلا لما
// يترصد الاختبار التاني»). Before it, only a school with
// School.features.reportAfterTest waits.
const TEST_GATE_FROM_MONTH = 2;

// Where `mine` stands among `scores` (nulls — no marks — left out): 1 plus
// the pupils above it, `shared` when another pupil has the same.
const rankAmong = (scores, mine) => {
  if (mine === null || mine === undefined) return null;
  const list = scores.filter((v) => v !== null && v !== undefined);
  const same = (v) => Math.abs(v - mine) < 1e-9;
  return {
    rank: 1 + list.filter((v) => v > mine && !same(v)).length,
    of: list.length,
    shared: list.filter(same).length > 1,
  };
};

// A pupil's total for the month over every subject — the month marks plus
// the month's tests, as «مجموعك» counts them — which the rank goes by
// (Mohamed, 2026-11-15: «الترتيب بناء على المجموع مش النسبة»).
const overallTotal = (subjects, id) => {
  let earned = 0;
  let possible = 0;
  subjects.forEach((s) => {
    const c = s.classScores.find((x) => x.id === id);
    if (!c) return;
    if (c.mark !== null) {
      earned += c.mark;
      possible += s.weekTotal;
    }
    if (c.test !== null && s.test) {
      earned += c.test;
      possible += s.test.max;
    }
  });
  return possible ? earned : null;
};

// The student, their class and its scheme, the subjects a report covers and
// the class's pupils.
const reportContext = async (studentId) => {
  const student = await Student.findById(studentId)
    .populate("classroom", "name grade school academicYear")
    .populate("grade", "name stage");
  if (!student || !student.classroom) return null;
  const classroom = student.classroom;
  const scheme = await schemeForClassroom(classroom);

  const otherLanguages = await otherLanguagesFor(student);
  const taught = await Subject.find({
    school: student.school,
    noMarks: { $ne: true },
    ...Subject.coveringGrade(student.grade?._id || student.grade),
    ...(otherLanguages.length ? { _id: { $nin: otherLanguages } } : {}),
  }).sort({ name: 1 });
  // The subjects in the total, as «أدائي» lists them; a school whose
  // subjects carry other names gets all of them.
  const counted = taught.filter((s) => isInTotal(s.name));
  const subjects = counted.length ? counted : taught;

  const roster = (await Student.find({ classroom: classroom._id, active: true }).select("_id")).map((s) => s._id);
  if (!roster.some((id) => String(id) === String(student._id))) roster.push(student._id);
  return { student, classroom, scheme, subjects, roster };
};

// The subjects whose test of the month the class has nothing entered for
// yet, among those the report would show (marks this month). The report of a
// month with a test opens only once this is empty: printed before, it reads
// as the month's result with the test missing.
const testsWaiting = async ({ studentId, monthNumber }) => {
  const ctx = await reportContext(studentId);
  const month = ctx && reportMonth(monthNumber, ctx.scheme);
  if (!month) return [];
  const waiting = await Promise.all(
    ctx.subjects.map(async (subject) => {
      const { tests, testMax } = await monthTests({ ...ctx, subject, month });
      if (!testMax) return null;
      const entered = ctx.roster.some((id) => {
        const t = testOf(tests, String(id));
        return t && (t.grade !== null || t.withdrawn);
      });
      if (entered) return null;
      // No test yet: it holds the report up only if the subject is in it.
      const weeks = await computeMonthScores(ctx.classroom._id, subject._id, ctx.roster, month, ctx.scheme);
      return weeks.some((w) => w.scores) ? subject.name : null;
    }),
  );
  return waiting.filter(Boolean);
};

// `studentId`, and the school month's number (1–8; utils/reportMonths.js
// says which have a report). The student's own record only — the caller
// decides whose that is.
const buildMonthlyReport = async ({ studentId, monthNumber, now = new Date() }) => {
  const ctx = await reportContext(studentId);
  if (!ctx) return null;
  const { student, classroom, scheme, subjects, roster } = ctx;
  const month = reportMonth(monthNumber, scheme);
  if (!month) throw new Error("شهر غير معروف");
  const previous = previousReportMonth(month, scheme);
  const school = await School.findById(student.school).select("name");

  const perSubject = (
    await Promise.all(
      subjects.map((subject) => subjectMonth({ student, classroom, subject, scheme, month, previous, roster })),
    )
  ).filter((s) => s.recordedWeeks > 0 || (s.test && (s.test.grade !== null || s.test.withdrawn)));

  const dayAfter = new Date(month.to.getTime() + 24 * 60 * 60 * 1000 - 1);
  const [absentDays, missingHomework, praise] = await Promise.all([
    absentDaysIn(student, month.from, dayAfter),
    missingHomeworkIn(student, classroom, month.from, dayAfter),
    Behavior.countDocuments({ student: student._id, type: "positive", date: { $gte: month.from, $lte: dayAfter } }),
  ]);

  // Where the month's marks went, column by column over every subject: the
  // part of the plan a student can see at once.
  const lostBy = new Map();
  const lose = (key, label, max, got) => {
    const entry = lostBy.get(key) || { key, label, lost: 0, possible: 0 };
    entry.lost += max - got;
    entry.possible += max;
    lostBy.set(key, entry);
  };
  perSubject.forEach((s) => {
    s.columns.forEach((c) => c.average !== null && lose(c.key, c.label, c.max, c.average));
    if (s.test && s.test.grade !== null) lose("test", "اختبار الشهر", s.test.max, s.test.grade);
  });
  const lost = [...lostBy.values()].map((l) => ({ ...l, lost: toHalf(l.lost) }));

  // The month week by week, every subject together: each week's marks out
  // of what that week was out of.
  const weekTrend = month.weekStarts.map((weekStart, i) => {
    let earned = 0;
    let possible = 0;
    perSubject.forEach((s) => {
      const w = s.weeks[i];
      if (s.monthMark === null || !w || w.total === null) return;
      earned += w.total;
      possible += w.outOf;
    });
    return { weekStart, percent: possible ? Math.round((earned / possible) * 100) : null };
  });

  const overall = overallOf(perSubject, (s) => s.monthMark, (s) => s.test?.grade ?? null);
  const previousOverall = previous ? overallOf(perSubject, (s) => s.previousMark, () => null) : null;
  const monthOnly = overallOf(perSubject, (s) => s.monthMark, () => null);
  let classOverall = overallOf(perSubject, (s) => s.classAverage, (s) => (s.test ? s.classTestAverage : null));

  // From month 2: the overall rank in the class (one line of the summary —
  // not per subject, Mohamed 2026-11-15), and no class average anywhere in
  // the report.
  const ranked = month.month >= RANK_FROM_MONTH;
  const me = String(student._id);
  let classRank = null;
  if (ranked) {
    perSubject.forEach((s) => {
      s.classAverage = null;
      s.classTestAverage = null;
    });
    classRank = overall ? rankAmong(roster.map((id) => overallTotal(perSubject, String(id))), overallTotal(perSubject, me)) : null;
    classOverall = null;
  }
  perSubject.forEach((s) => delete s.classScores);

  const report = {
    student: {
      id: student._id,
      // A first name is often two («معاذ محمد»); the report calls them by one.
      firstName: String(student.firstName).trim().split(/\s+/)[0],
      name: `${student.firstName} ${student.lastName}`,
      female: student.gender === "female",
      classroom: classroom.name,
      grade: student.grade?.name || "",
      school: school?.name || "",
    },
    month: { number: month.month, label: month.label, from: month.from, to: month.to, term: month.term },
    scheme,
    // Until the month's last day is over, its weeks may still fill in.
    complete: now > dayAfter,
    subjects: perSubject,
    overall: overall ? { ...overall, level: levelOf(overall.percent) } : null,
    // Last month's weeks against this month's, tests left out of both.
    change:
      previousOverall && monthOnly ? { from: previousOverall.percent, to: monthOnly.percent } : null,
    classOverall,
    ranked,
    classRank,
    lost,
    weekTrend,
    absentDays,
    missingHomework,
    praise,
    generatedAt: now,
  };
  report.advice = adviceFor(report);
  return report;
};

module.exports = { buildMonthlyReport, testsWaiting, rankAmong, TEST_GATE_FROM_MONTH };
