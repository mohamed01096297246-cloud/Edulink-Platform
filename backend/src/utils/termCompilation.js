const Classroom = require("../models/Classroom");
const Subject = require("../models/Subject");
const Schedule = require("../models/Schedule");
const Student = require("../models/Student");
const TermTest = require("../models/TermTest");
const TermWork = require("../models/TermWork");
const { computeMonthScores, monthTotals } = require("./weekScores");
const { averageToTenth, toTenth } = require("./halfMarks");
const { weekNumberStart } = require("./schoolMonths");
const { rosterWhere } = require("./secondLanguage");

// «تجميع درجات الترم» on the weekly40 scheme, as Mohamed set it out on
// 2026-12-20/21 for the term-1 marks sheets, the way the paper register adds
// it up:
//   الشهر (40)       = the average of the month's weeks — the term's sixteen
//                      weeks four to a month — where a week that held the
//                      month's test counts in nothing, nor does the first
//                      week or the sixteenth
//   أعمال السنة (40) = the average of the months
//   الاختبارات (30)  = الاختبار الأول (15) + الاختبار الثاني (15)
//   المجموع (70)     = the two together
// These months are the sheet's own, weeks 1–4, 5–8, 9–12, 13–16 — not the
// app's school months (utils/schoolMonths.js, weeks 2–5, 6–9…). A month's
// weeks are averaged the register's way (weekScores.monthTotals): a column
// taken off a week is the average of the month's weeks that had it, and a
// withdrawn (م) week counts nowhere. أعمال السنة is rounded once, at the end,
// to one decimal by the school control's rule (halfMarks.toTenth: 39.25 →
// 39.3), not to the half the app uses elsewhere: it is the average of the
// months as they stand, unrounded (Mohamed, 2026-12-28: «المجموع النهائي بتاع
// ال40 ده بس اللي يتقرب، مش المتوسطات نفسها»). The months are shown to one
// decimal by the same rule, for reading only.
//
// Each school year: set the weeks here, as FIRST_WEEK_START in schoolMonths.
const TERM_WEEKS = {
  1: {
    // The weeks the sheet shows, week 1 having no marks.
    shown: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    counted: [2, 3, 4, 5, 7, 8, 9, 10, 11, 13, 14, 15],
    // Why each shown week outside `counted` is left out.
    off: { 6: "أسبوع اختبار شهر أكتوبر", 12: "أسبوع اختبار شهر نوفمبر", 16: "الأسبوع 16" },
    // Each month's counted weeks (its weeks 1–4, 5–8, 9–12, 13–16 less the
    // ones off).
    months: [
      { title: "الشهر الأول", weeks: [2, 3, 4] },
      { title: "الشهر الثاني", weeks: [5, 7, 8] },
      { title: "الشهر الثالث", weeks: [9, 10, 11] },
      { title: "الشهر الرابع", weeks: [13, 14, 15] },
    ],
  },
};

// A week one teacher counts in his own month where the term's rule leaves it
// out. Mohamed, 2026-12-30, of 2F دراسات, whose teacher averages the fourth
// month over weeks 13–16: «طالما هو حاسب متوسط على السادس عشر خلاص مشيها في
// المادة بتاعته هو بس … مش في كل المواد ومش لكل المعلمين … لان مش كلهم راصدين
// الاسبوع 16». By class + subject: his دراسات classes, 2A, 2F and 2G; the
// same day «احسب 16 لهبة» added her Math classes, 1A, 1B and 1C. The
// week counts in its month (`month`, 0-based) once the class has it recorded,
// and isn't owed: a class without it stays on the term's weeks.
const EXTRA_WEEKS = {
  1: [
    { classroom: "6ab3b1ebb4dcc4c8c30e0ade", subject: "6ab50ecd49c3b37081c03f4c", week: 16, month: 3 }, // 2F دراسات
    { classroom: "6ab3b1ebb4dcc4c8c30e0adf", subject: "6ab50ecd49c3b37081c03f4c", week: 16, month: 3 }, // 2A دراسات
    { classroom: "6ab3b68c0642f75adc3c07a1", subject: "6ab50ecd49c3b37081c03f4c", week: 16, month: 3 }, // 2G دراسات
    { classroom: "6ab234bf4f5e0cb9cdf8a9d4", subject: "6ab50ecd49c3b37081c03f4f", week: 16, month: 3 }, // 1A Math
    { classroom: "6ab2350ffa2cedfe6beef2b7", subject: "6ab50ecd49c3b37081c03f4f", week: 16, month: 3 }, // 1B Math
    { classroom: "6ab2353bfa2cedfe6beef2be", subject: "6ab50ecd49c3b37081c03f4f", week: 16, month: 3 }, // 1C Math
  ],
};

// The subjects in the total, in the certificate's order (Future: the language
// classes name them in English, the Arabic ones in Arabic).
const SUBJECTS = [
  { names: ["لغة عربية"], title: "اللغة العربية" },
  { names: ["English"], title: "اللغة الإنجليزية" },
  { names: ["دراسات"], title: "الدراسات الاجتماعية" },
  { names: ["Math", "رياضيات"], title: "الرياضيات" },
  { names: ["Science", "علوم"], title: "العلوم" },
];

// The subjects outside the total (Subject.lumpMarks, «رصد مجمّع»), after the
// ones in it, on Mohamed's 2026-12-22 «خلي ملفات الاكسيل تشمل المواد دي».
// They have no weeks: أعمال السنة /40 is typed once for the term (TermWork)
// and with the two tests makes the 70, as on the admin «رصد الدرجات» sheet.
// Any other «رصد مجمّع» subject follows these under its own name.
const OUTSIDE_SUBJECTS = [
  { names: ["دين"], title: "التربية الدينية" },
  { names: ["لغة فرنسية"], title: "اللغة الفرنسية" },
  { names: ["لغة ألمانية"], title: "اللغة الألمانية" },
  { names: ["ICT"], title: "ICT" },
  { names: ["حاسب الي"], title: "الحاسب الآلي" },
  { names: ["تربية فنية"], title: "التربية الفنية" },
];

const COLUMNS = ["weeklyEvalScore", "homeworkScore", "attendanceScore"];
const ABSENT = "غ";
const WITHDRAWN = "م";
const TAKEN_OFF = "—";

const isNumber = (v) => typeof v === "number" && !Number.isNaN(v);

// One column of one week as the register prints it.
const columnCell = (entry, key) => {
  if ((entry.skipped || []).includes(key)) return TAKEN_OFF;
  const value = entry[key];
  if (value === null || value === undefined) return "";
  if ((entry.withdrawn || {})[key]) return WITHDRAWN;
  if ((entry.absent || {})[key]) return ABSENT;
  return value;
};

// Nothing at all in the week's open columns: the teacher hasn't reached the
// pupil — not a 0, so the term's أعمال is left blank rather than pulled down.
const isEmptyWeek = (entry) =>
  COLUMNS.filter((k) => !(entry.skipped || []).includes(k)).every(
    (k) => entry[k] === null || entry[k] === undefined,
  );

const testCell = (doc) => {
  if (!doc) return null;
  if (doc.withdrawn) return WITHDRAWN;
  if (doc.absent) return ABSENT;
  return doc.grade;
};

// Test 1 + test 2: blank while either is missing; غ counts 0 (and both غ
// read غ); م counts nowhere.
const testsSum = (tests) => {
  if (tests.some((t) => t === null)) return "";
  if (tests.every((t) => t === WITHDRAWN)) return WITHDRAWN;
  if (tests.every((t) => t === ABSENT)) return ABSENT;
  return tests.filter(isNumber).reduce((a, b) => a + b, 0);
};

// Added to three places, so 39.3 + 25.5 reads 64.8 and not 64.80000000000001
// (a test can be a quarter, 12.25, so it isn't cut to one decimal).
const termSum = (work, tests) => {
  if (work === WITHDRAWN && tests === WITHDRAWN) return WITHDRAWN;
  if (!isNumber(work)) return "";
  if (isNumber(tests)) return Math.round((work + tests) * 1000) / 1000;
  if (tests === ABSENT) return work;
  return "";
};

// A subject outside the total: أعمال السنة + the two tests. Blank while
// either is; غ counts 0 (and غ in both reads غ); م counts nowhere.
const outsideSum = (work, tests) => {
  if (work === "" || tests === "") return "";
  if (work === WITHDRAWN && tests === WITHDRAWN) return WITHDRAWN;
  if (work === ABSENT && tests === ABSENT) return ABSENT;
  const parts = [work, tests].filter(isNumber);
  if (!parts.length) return ABSENT;
  return Math.round(parts.reduce((a, b) => a + b, 0) * 1000) / 1000;
};

// One month of one pupil, from their entries of its counted weeks the class
// has recorded (`entryOf`, by week number): the month's average, unrounded
// (shown to one decimal; أعمال السنة is worked from it as it stands); "" while
// a week the class has is still empty for the pupil; م when every week is م;
// null when the class has none of its weeks yet, so the month is left out of
// أعمال السنة rather than counted as nothing.
const monthCell = (monthWeeks, entryOf, emptyWeeks) => {
  if (monthWeeks.some((n) => emptyWeeks.has(n))) return "";
  const entries = monthWeeks.map((n) => entryOf[n]).filter(Boolean);
  if (!entries.length) return null;
  if (entries.every((e) => e.withdrawnWeek)) return WITHDRAWN;
  const totals = monthTotals(entries, "weekly40");
  return totals.length ? totals.reduce((a, b) => a + b, 0) / totals.length : null;
};

// A month as the sheet shows it: one decimal by the control's rule.
const shownMonth = (m) => (isNumber(m) ? toTenth(m) : m);

// أعمال السنة: the average of the unrounded months, rounded once to one
// decimal; blank while any month is; م when every month is م.
const termWork = (months) => {
  if (months.some((m) => m === "")) return "";
  const nums = months.filter(isNumber);
  if (nums.length) return averageToTenth(nums);
  return months.some((m) => m === WITHDRAWN) ? WITHDRAWN : "";
};

const computeTermCompilation = async (classroomId, term = 1) => {
  const weeks = TERM_WEEKS[term];
  if (!weeks) return null;
  const classroom = await Classroom.findById(classroomId).populate("grade", "name").lean();
  if (!classroom) return null;

  const scheduled = await Schedule.find({ classroom: classroom._id }).distinct("subject");
  const subjectDocs = await Subject.find({ _id: { $in: scheduled } }).select("name lumpMarks").lean();
  const pupils = await Student.find({ classroom: classroom._id, active: true })
    .select("firstName lastName")
    .lean();
  const named = pupils
    .map((p) => ({ id: String(p._id), name: `${p.firstName} ${p.lastName}`.replace(/\s+/g, " ").trim() }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));

  const weekStarts = weeks.shown.map(weekNumberStart);
  const subjects = [];
  for (const [row, spec] of SUBJECTS.entries()) {
    const doc = subjectDocs.find((s) => spec.names.includes(s.name));
    if (!doc) continue;
    // eslint-disable-next-line no-await-in-loop -- five subjects.
    const roster = await Student.find({
      classroom: classroom._id,
      active: true,
      // eslint-disable-next-line no-await-in-loop
      ...(await rosterWhere(classroom._id, doc._id)),
    })
      .select("_id")
      .lean();
    const ids = roster.map((p) => p._id);
    // eslint-disable-next-line no-await-in-loop
    const scored = await computeMonthScores(classroom._id, doc._id, ids, { weekStarts }, "weekly40");
    // eslint-disable-next-line no-await-in-loop
    const testDocs = await TermTest.find({ student: { $in: ids }, subject: doc._id, term }).lean();

    // A week is recorded for the class when most of its pupils have a mark in it.
    const recordedFor = {};
    scored.forEach((week, i) => {
      recordedFor[weeks.shown[i]] = week.scores
        ? ids.filter((id) => !isEmptyWeek(week.scores[String(id)] || {})).length
        : 0;
    });
    const missingWeeks = weeks.counted.filter((n) => recordedFor[n] < ids.length / 2);
    // This class + subject's own extra weeks (EXTRA_WEEKS), once recorded.
    const extra = (EXTRA_WEEKS[term] || []).filter(
      (x) => x.classroom === String(classroom._id) && x.subject === String(doc._id) && recordedFor[x.week] >= ids.length / 2,
    );
    const counted = [...weeks.counted, ...extra.map((x) => x.week)];
    const monthWeeks = weeks.months.map((m, i) => [
      ...m.weeks,
      ...extra.filter((x) => x.month === i).map((x) => x.week),
    ]);
    const testCounts = [1, 2].map((n) => testDocs.filter((t) => t.testNo === n).length);
    const missingTests = [1, 2].filter((n) => testCounts[n - 1] < ids.length / 2);

    const cells = {};
    for (const id of ids.map(String)) {
      const byWeek = {};
      const entryOf = {};
      const emptyWeeks = new Set();
      scored.forEach((week, i) => {
        const n = weeks.shown[i];
        if (!week.scores) return;
        const entry = { weekStart: week.weekStart, ...(week.scores[id] || {}) };
        const empty = isEmptyWeek(entry);
        byWeek[n] = {
          cols: COLUMNS.map((k) => columnCell(entry, k)),
          total: empty ? "" : entry.withdrawnWeek ? WITHDRAWN : entry.total,
        };
        if (!counted.includes(n)) return;
        if (empty) emptyWeeks.add(n);
        else entryOf[n] = entry;
      });
      const exactMonths = monthWeeks.map((w) => monthCell(w, entryOf, emptyWeeks));
      const months = exactMonths.map(shownMonth);
      const work = termWork(exactMonths);
      const tests = [1, 2].map((n) => testCell(testDocs.find((t) => String(t.student) === id && t.testNo === n)));
      const testTotal = testsSum(tests);
      cells[id] = { weeks: byWeek, months, tests, work, testTotal, sum: termSum(work, testTotal) };
    }
    subjects.push({
      row,
      id: String(doc._id),
      name: doc.name,
      title: spec.title,
      complete: missingWeeks.length === 0 && missingTests.length === 0,
      missingWeeks,
      missingTests,
      extraWeeks: extra.map((x) => x.week),
      lastWeek: [...weeks.shown].reverse().find((n) => recordedFor[n] >= ids.length / 2) || null,
      cells,
    });
  }

  // The subjects outside the total: each pupil's two tests and the term's
  // أعمال السنة, as typed. French and German list only their own pupils
  // (utils/secondLanguage.js), like every other sheet.
  const outsideDocs = subjectDocs
    .filter((s) => s.lumpMarks)
    .map((doc) => {
      const at = OUTSIDE_SUBJECTS.findIndex((o) => o.names.includes(doc.name));
      return {
        doc,
        order: at === -1 ? OUTSIDE_SUBJECTS.length : at,
        title: at === -1 ? doc.name : OUTSIDE_SUBJECTS[at].title,
      };
    })
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, "ar"));
  const year = classroom.academicYear ? { academicYear: classroom.academicYear } : {};
  const outside = [];
  for (const [row, { doc, title }] of outsideDocs.entries()) {
    // eslint-disable-next-line no-await-in-loop -- a handful of subjects.
    const roster = await Student.find({
      classroom: classroom._id,
      active: true,
      // eslint-disable-next-line no-await-in-loop
      ...(await rosterWhere(classroom._id, doc._id)),
    })
      .select("_id")
      .lean();
    const ids = roster.map((p) => p._id);
    const where = { student: { $in: ids }, subject: doc._id, term, ...year };
    // eslint-disable-next-line no-await-in-loop
    const [testDocs, workDocs] = await Promise.all([TermTest.find(where).lean(), TermWork.find(where).lean()]);

    const half = ids.length / 2;
    const missingTests = [1, 2].filter((n) => testDocs.filter((t) => t.testNo === n).length < half);
    const missingWork = workDocs.length < half;
    const cells = {};
    for (const id of ids.map(String)) {
      const tests = [1, 2].map((n) => testCell(testDocs.find((t) => String(t.student) === id && t.testNo === n)));
      const testTotal = testsSum(tests);
      const w = testCell(workDocs.find((d) => String(d.student) === id));
      const work = w === null ? "" : w;
      cells[id] = { tests, testTotal, work, sum: outsideSum(work, testTotal) };
    }
    outside.push({
      row,
      id: String(doc._id),
      name: doc.name,
      title,
      complete: missingTests.length === 0 && !missingWork,
      missingWeeks: [],
      missingTests,
      missingWork,
      lastWeek: null,
      cells,
    });
  }

  return {
    classroom: { id: String(classroom._id), name: classroom.name, grade: classroom.grade?.name || "" },
    term,
    weeks,
    pupils: named,
    subjects,
    outside,
  };
};

// What a subject's state reads on the sheet.
const stateLabel = (subject) => {
  if (subject.complete) return "كاملة";
  const parts = [];
  const w = subject.missingWeeks;
  if (w.length) parts.push(`${w.length === 1 ? "ناقص أسبوع" : "ناقص أسابيع"} ${w.join("، ")}`);
  const t = subject.missingTests;
  // A subject outside the total with nothing in it yet reads as one line.
  if (subject.missingWork && t.length === 2) return "ناقص الاختبارين وأعمال السنة";
  if (t.length) parts.push(`ناقص ${t.map((n) => `اختبار ${n}`).join(" و")}`);
  if (subject.missingWork) parts.push("ناقص أعمال السنة");
  return parts.join(" — ");
};

const outsideOf = (data) => data.outside || [];

// ---- the sheets' tables: one header row, then a row a pupil ----

// التجميع: per subject أعمال / الاختبارات / المجموع — the subjects in the
// total, then (with `outside`) the ones outside it. The files built before
// 2026-12-22 ask without it, so their columns stay where their headers are.
const summaryTable = (data, { outside = false } = {}) => {
  const all = [...data.subjects, ...(outside ? outsideOf(data) : [])];
  const header = ["م", "الطالب"];
  for (const s of all) header.push(`${s.title} أعمال`, `${s.title} اختبارات`, `${s.title} المجموع`);
  const rows = data.pupils.map((p, i) => {
    const row = [i + 1, p.name];
    for (const s of all) {
      const c = s.cells[p.id];
      row.push(...(c ? [c.work, c.testTotal, c.sum] : ["", "", ""]));
    }
    return row;
  });
  return [header, ...rows];
};

// مواد خارج المجموع: per subject each test, their sum, أعمال السنة and the
// total; a pupil the subject doesn't list (the other second language) blank.
const outsideTable = (data) => {
  const header = ["م", "الطالب"];
  for (const s of outsideOf(data)) {
    header.push(`${s.title} اختبار 1`, `${s.title} اختبار 2`, `${s.title} مجموع الاختبارين`, `${s.title} أعمال السنة`, `${s.title} المجموع`);
  }
  const blank = (v) => (v === null || v === undefined ? "" : v);
  const rows = data.pupils.map((p, i) => {
    const row = [i + 1, p.name];
    for (const s of outsideOf(data)) {
      const c = s.cells[p.id];
      row.push(...(c ? [...c.tests.map(blank), c.testTotal, c.work, c.sum] : ["", "", "", "", ""]));
    }
    return row;
  });
  return [header, ...rows];
};

// One subject's weeks: each shown week's columns and total, then the months
// and their average (أعمال السنة), then the tests, their sum and the total —
// the paper register's order.
const subjectTable = (data, row) => {
  const s = data.subjects.find((x) => x.row === row);
  if (!s) return null;
  const blank = (v) => (v === null || v === undefined ? "" : v);
  const header = ["م", "الطالب"];
  for (const n of data.weeks.shown) header.push(`${n} تقييم`, `${n} واجب`, `${n} مواظبة`, `${n} المجموع`);
  header.push(...data.weeks.months.map((m) => m.title), "المتوسط");
  header.push("اختبار 1", "اختبار 2", "مجموع الاختبارين", "المجموع");
  const rows = data.pupils
    .filter((p) => s.cells[p.id])
    .map((p, i) => {
      const c = s.cells[p.id];
      const out = [i + 1, p.name];
      for (const n of data.weeks.shown) {
        const w = c.weeks[n];
        out.push(...(w ? [...w.cols, w.total] : ["", "", "", ""]));
      }
      out.push(...c.months.map(blank), c.work);
      out.push(...c.tests.map(blank), c.testTotal, c.sum);
      return out;
    });
  return [header, ...rows];
};

// حالة الرصد: a row a subject.
const statusTable = (data) => [
  ["المادة", "الحالة", "آخر أسبوع مرصود"],
  ...[...data.subjects, ...outsideOf(data)].map((s) => [s.title, stateLabel(s), s.lastWeek ?? ""]),
];

const csvCell = (v) => {
  if (v === null || v === undefined) return "";
  const text = String(v);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// UTF-8 with a BOM, so Excel reads the Arabic.
const toCsv = (table) => `\ufeff${table.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;

module.exports = {
  TERM_WEEKS,
  EXTRA_WEEKS,
  SUBJECTS,
  OUTSIDE_SUBJECTS,
  computeTermCompilation,
  summaryTable,
  subjectTable,
  outsideTable,
  statusTable,
  stateLabel,
  toCsv,
};
