const MonthlyGrade = require("../models/MonthlyGrade");
const TermTest = require("../models/TermTest");
const TermWork = require("../models/TermWork");
const { schemeForClassroom } = require("./gradebook");
const { isAbsent, isWithdrawn } = require("./absentMark");
const { WORK_MAX } = require("./lumpMarks");

// A child's test marks this school year, grouped the way the register lists
// them: on the classic register each calendar month's monthly test
// (MonthlyGrade), on weekly40 the term's two tests (TermTest). Newest group
// first. Only what a teacher has recorded, so a subject whose test isn't in
// yet is simply absent; a subject taught but not marked (Subject.noMarks)
// never shows. Read by the parent's الدرجات and the student's درجاتي.

const MONTH_NAMES = [
  "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
  "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
];
const TERM_NAMES = { 1: "الترم الأول", 2: "الترم الثاني" };
const TEST_NAMES = { 1: "الاختبار الأول", 2: "الاختبار الثاني" };
// Both kinds of test are out of 15 (models/MonthlyGrade, models/TermTest).
const TEST_OUT_OF = 15;

// "2026/2027" → [2026, 2027]. A class without one reads as the school year
// today falls in, which turns in September.
const schoolYears = (academicYear) => {
  const [first, second] = String(academicYear || "").split("/").map(Number);
  if (first) return [first, second || first + 1];
  const now = new Date();
  const start = now.getUTCMonth() + 1 >= 9 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  return [start, start + 1];
};

// A subject marked by the term (Subject.lumpMarks, utils/lumpMarks.js):
// what the pupil cares about is its total — Mohamed, 2026-12-16: «لا يهمه
// الا المجموع واختبار الشهر». So once its three marks are in for a term (the
// two tests and أعمال السنة), the term gets one more card, that total out of
// 70, beside the tests' own cards. «غ» adds 0; «م» adds nothing, and a total
// with nothing but م reads م.
const lumpTotals = (tests, works) => {
  const out = [];
  for (const w of works) {
    if (!w.subject?.lumpMarks) continue;
    const parts = [
      w,
      ...[1, 2].map((n) =>
        tests.find((t) => t.term === w.term && t.testNo === n && String(t.subject?._id) === String(w.subject._id)),
      ),
    ];
    if (parts.some((p) => !p)) continue;
    const counted = parts.filter((p) => !isWithdrawn(p.withdrawn, p.grade));
    out.push({
      key: `term${w.term}-total`,
      order: w.term * 10 + 3,
      title: `${TERM_NAMES[w.term]} — مجموع المادة (الاختبارين + أعمال السنة)`,
      subject: w.subject,
      grade: Math.round(counted.reduce((sum, p) => sum + p.grade, 0) * 100) / 100,
      outOf: TEST_OUT_OF * 2 + WORK_MAX,
      absent: false,
      withdrawn: counted.length === 0,
    });
  }
  return out;
};

// `student.classroom` must be populated with academicYear, grade and school.
const testMarksOf = async (student) => {
  const classroom = student.classroom;
  const scheme = classroom ? await schemeForClassroom(classroom) : "classic";
  const [first, second] = schoolYears(classroom?.academicYear);

  let marks;
  if (scheme === "weekly40") {
    const academicYear = `${first}/${second}`;
    const [tests, works] = await Promise.all([
      TermTest.find({ student: student._id, academicYear })
        .populate("subject", "name noMarks lumpMarks")
        .select("subject term testNo grade absent withdrawn"),
      TermWork.find({ student: student._id, academicYear })
        .populate("subject", "name noMarks lumpMarks")
        .select("subject term grade absent withdrawn"),
    ]);
    marks = [
      ...tests.map((t) => ({
        key: `term${t.term}-test${t.testNo}`,
        order: t.term * 10 + t.testNo,
        title: `${TERM_NAMES[t.term]} — ${TEST_NAMES[t.testNo]}`,
        subject: t.subject,
        grade: t.grade,
        absent: isAbsent(t.absent, t.grade),
        withdrawn: isWithdrawn(t.withdrawn, t.grade),
      })),
      ...lumpTotals(tests, works),
    ];
  } else {
    const monthly = await MonthlyGrade.find({
      student: student._id,
      $or: [
        { year: first, month: { $gte: 9 } },
        { year: second, month: { $lte: 8 } },
      ],
    })
      .populate("subject", "name noMarks")
      .select("subject month year grade absent withdrawn");
    marks = monthly.map((m) => ({
      key: `${m.year}-${m.month}`,
      order: m.year * 100 + m.month,
      title: `${MONTH_NAMES[m.month - 1]} ${m.year}`,
      subject: m.subject,
      grade: m.grade,
      absent: isAbsent(m.absent, m.grade),
      withdrawn: isWithdrawn(m.withdrawn, m.grade),
    }));
  }

  const groups = new Map();
  marks
    .filter((m) => m.subject && !m.subject.noMarks)
    .forEach((m) => {
      if (!groups.has(m.key)) groups.set(m.key, { key: m.key, title: m.title, order: m.order, subjects: [] });
      const outOf = m.outOf || TEST_OUT_OF;
      groups.get(m.key).subjects.push({
        subjectId: m.subject._id,
        name: m.subject.name,
        grade: m.grade,
        outOf,
        percent: Math.round((m.grade / outOf) * 100),
        // «غ»: missed the test — a 0, shown as absent; «م»: منقطع — no
        // mark, shown as م (utils/absentMark.js).
        absent: Boolean(m.absent),
        withdrawn: Boolean(m.withdrawn),
      });
    });

  return {
    scheme,
    outOf: TEST_OUT_OF,
    groups: [...groups.values()]
      .sort((a, b) => b.order - a.order)
      .map(({ key, title, subjects }) => ({
        key,
        title,
        subjects: subjects.sort((a, b) => a.name.localeCompare(b.name, "ar")),
      })),
  };
};

module.exports = { testMarksOf };
