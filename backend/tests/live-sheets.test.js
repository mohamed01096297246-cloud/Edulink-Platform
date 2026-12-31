require("./helpers/setup");
const f = require("./helpers/factory");
const Schedule = require("../src/models/Schedule");
const LiveSheetKey = require("../src/models/LiveSheetKey");
const { issueLiveSheetKey } = require("../src/utils/liveSheetKey");

const { toTenth } = require("../src/utils/halfMarks");

// The live term-1 marks sheet (Excel, Power Query): a class's weeks and its
// «تجميع» as CSV, read with a key issued for that class only. Each month
// (weeks 1–4, 5–8, 9–12, 13–16) averages its weeks without the weeks of the
// month's tests (6, 12), the first week, or the sixteenth; أعمال السنة
// averages the months; both to one decimal by the school control's rule.
const week = (n) => new Date(Date.UTC(2026, 8, 13 + 7 * (n - 1))).toISOString().slice(0, 10);

const csvRows = (text) =>
  text
    .replace(/^\ufeff/, "")
    .trim()
    .split(/\r\n/)
    .map((line) => line.split(","));

// Week 2: 20 of 40; week 6 (October's test week): 0; week 13: 10.
const SOME_WEEKS = [[2, 10, 10], [6, 0, 0], [13, 5, 5]];

const setUp = async (weeks = SOME_WEEKS) => {
  const s = await f.school({ gradebook: { preparatory: "weekly40" } });
  const g = await f.grade(s, { stage: "preparatory" });
  const c = await f.classroom(g);
  const other = await f.classroom(g);
  const sub = await f.subject(s, [g], { name: "لغة عربية" });
  const teacher = await f.user("teacher", s, { subjects: [sub._id], teachingGrades: [g._id] });
  await Schedule.create({ school: s._id, classroom: c._id, subject: sub._id, teacher: teacher._id, day: "sun", period: 1, startTime: "08:00", endTime: "08:45" });
  const { student } = await f.student(c, { firstName: "سارة أحمد", gender: "female" });
  const t = await f.signIn(teacher);
  for (const [n, homeworkScore, attendanceScore] of weeks) {
    const saved = await t.post("/api/coursework/week/bulk", {
      classroomId: String(c._id),
      weekStart: week(n),
      list: [{ studentId: String(student._id), homeworkScore, attendanceScore }],
    });
    expect(saved.status).toBe(200);
  }
  for (const [testNo, grade] of [[1, 12], [2, 13]]) {
    const saved = await t.post("/api/term-tests/bulk", {
      classroomId: String(c._id),
      term: 1,
      testNo,
      gradesList: [{ studentId: String(student._id), grade }],
    });
    expect(saved.status).toBe(200);
  }
  return { c, other, sub };
};

const get = (classroomId, part, key) =>
  f.request(f.app).get(`/api/live-sheets/term-compilation/${classroomId}/${part}`).query({ key });

test("the summary averages the counted weeks only and adds the two tests", async () => {
  const { c } = await setUp();
  const key = await issueLiveSheetKey({ kind: "term-compilation", classroom: c._id });

  const res = await get(c._id, "summary", key);
  expect(res.status).toBe(200);
  expect(res.headers["content-type"]).toContain("text/csv");
  const [header, row] = csvRows(res.text);
  expect(header.slice(0, 5)).toEqual(["م", "الطالب", "اللغة العربية أعمال", "اللغة العربية اختبارات", "اللغة العربية المجموع"]);
  // The first month (week 2) 20, the fourth (week 13) 10, the two months
  // with nothing recorded left out: (20 + 10) / 2 — week 6's 0 is not in it.
  expect(row.slice(2, 5)).toEqual(["15", "25", "40"]);

  // The weeks table still shows week 6, for checking against the paper, then
  // the months, their average, the tests and the total.
  const weeks = csvRows((await get(c._id, "subject-0", key)).text);
  const at = (col) => weeks[1][weeks[0].indexOf(col)];
  expect(at("2 المجموع")).toBe("20");
  expect(at("6 المجموع")).toBe("0");
  expect(at("13 المجموع")).toBe("10");
  expect(weeks[0].slice(-9)).toEqual([
    "الشهر الأول", "الشهر الثاني", "الشهر الثالث", "الشهر الرابع", "المتوسط",
    "اختبار 1", "اختبار 2", "مجموع الاختبارين", "المجموع",
  ]);
  expect(weeks[1].slice(-9)).toEqual(["20", "", "", "10", "15", "12", "13", "25", "40"]);

  const status = csvRows((await get(c._id, "status", key)).text);
  expect(status[1][0]).toBe("اللغة العربية");
  expect(status[1][1]).toContain("ناقص");
});

test("only أعمال السنة is rounded, once, by the control's rule; a month is shown to one decimal", async () => {
  // The control officer's examples: the second decimal decides, 1–4 dropped.
  expect([39.24, 39.25, 37.74, 37.75, 39.875, 39.625, 39.125, 38.375, 39.5].map(toTenth)).toEqual([
    39.2, 39.3, 37.7, 37.8, 39.9, 39.6, 39.1, 38.4, 39.5,
  ]);
  expect(toTenth(null)).toBeNull();

  // The first month 20, 19.5, 19.5 → 19.667, shown 19.7 (not the half 19.5);
  // the fourth 10. أعمال السنة is worked from the months as they stand, not
  // as shown (Mohamed, 2026-12-28): (19.667 + 10) / 2 = 14.83 → 14.8, where
  // rounding the month first would give (19.7 + 10) / 2 = 14.85 → 14.9.
  const { c } = await setUp([[2, 10, 10], [3, 9.5, 10], [4, 10, 9.5], [13, 5, 5]]);
  const key = await issueLiveSheetKey({ kind: "term-compilation", classroom: c._id });
  const weeks = csvRows((await get(c._id, "subject-0", key)).text);
  expect(weeks[1].slice(-9)).toEqual(["19.7", "", "", "10", "14.8", "12", "13", "25", "39.8"]);
  const [, row] = csvRows((await get(c._id, "summary", key)).text);
  expect(row.slice(2, 5)).toEqual(["14.8", "25", "39.8"]);
});

test("week 16 counts in the fourth month only for the class + subject listed in EXTRA_WEEKS, once recorded", async () => {
  // Mohamed, 2026-12-30: one teacher averages his fourth month over weeks
  // 13–16 — «مشيها في المادة بتاعته هو بس … مش في كل المواد ومش لكل المعلمين».
  const { EXTRA_WEEKS } = require("../src/utils/termCompilation");
  // Week 2: 20, week 13: 10, week 16: 20.
  const listed = await setUp([[2, 10, 10], [13, 5, 5], [16, 10, 10]]);
  const unlisted = await setUp([[2, 10, 10], [13, 5, 5], [16, 10, 10]]);
  const noWeek16 = await setUp([[2, 10, 10], [13, 5, 5]]);
  const extra = [listed, noWeek16].map(({ c, sub }) => ({ classroom: String(c._id), subject: String(sub._id), week: 16, month: 3 }));
  EXTRA_WEEKS[1].push(...extra);
  try {
    const months = async ({ c }) => {
      const key = await issueLiveSheetKey({ kind: "term-compilation", classroom: c._id });
      const weeks = csvRows((await get(c._id, "subject-0", key)).text);
      const status = csvRows((await get(c._id, "status", key)).text);
      return { tail: weeks[1].slice(-9, -4), state: status[1][1] };
    };
    // Listed: the fourth month (10 + 20) / 2 = 15, أعمال (20 + 15) / 2 = 17.5.
    expect((await months(listed)).tail).toEqual(["20", "", "", "15", "17.5"]);
    // Not listed: week 16 left out, as for every other teacher.
    expect((await months(unlisted)).tail).toEqual(["20", "", "", "10", "15"]);
    // Listed but week 16 not recorded: the term's weeks, and 16 isn't owed.
    const plain = await months(noWeek16);
    expect(plain.tail).toEqual(["20", "", "", "10", "15"]);
    expect(plain.state).not.toContain("16");
  } finally {
    EXTRA_WEEKS[1].splice(EXTRA_WEEKS[1].length - extra.length, extra.length);
  }
});

test("the subjects outside the total follow the five: each test, أعمال السنة as typed, and the 70", async () => {
  // Mohamed, 2026-12-22: «خلي ملفات الاكسيل تشمل المواد دي».
  const s = await f.school({ gradebook: { preparatory: "weekly40" }, features: { adminMarks: true } });
  const g = await f.grade(s, { stage: "preparatory" });
  const c = await f.classroom(g);
  const arabic = await f.subject(s, [g], { name: "لغة عربية" });
  const art = await f.subject(s, [g], { name: "تربية فنية", lumpMarks: true });
  const religion = await f.subject(s, [g], { name: "دين", lumpMarks: true });
  const french = await f.subject(s, [g], { name: "لغة فرنسية", lumpMarks: true });
  const german = await f.subject(s, [g], { name: "لغة ألمانية", lumpMarks: true });
  const teacher = await f.user("teacher", s, { subjects: [arabic, art, religion, french, german].map((x) => x._id), teachingGrades: [g._id] });
  const lesson = (subject, period, extra = {}) =>
    Schedule.create({ school: s._id, classroom: c._id, subject: subject._id, teacher: teacher._id, day: "sun", period, startTime: "08:00", endTime: "08:45", ...extra });
  await lesson(arabic, 1);
  await lesson(art, 2);
  await lesson(religion, 3);
  await lesson(french, 4, { secondLanguage: true });
  await lesson(german, 5, { secondLanguage: true });
  const { student: amal } = await f.student(c, { firstName: "أمل", gender: "female", secondLanguage: french._id });
  const { student: basem } = await f.student(c, { firstName: "باسم", secondLanguage: german._id });
  const admin = await f.signIn(await f.user("admin", s));
  const save = async (subject, list) => {
    const res = await admin.put("/api/admin-marks/term", { classroom: String(c._id), subject: String(subject._id), term: 1, list });
    expect(res.status).toBe(200);
  };
  await save(religion, [
    { student: String(amal._id), marks: { test1: 12, test2: 13.5, work: 38 } },
    { student: String(basem._id), marks: { test1: "غ", test2: "غ", work: "غ" } },
  ]);
  await save(french, [{ student: String(amal._id), marks: { test1: 14, test2: 15, work: 39.9 } }]);
  await save(german, [{ student: String(basem._id), marks: { test1: 10, test2: "غ", work: 40 } }]);
  const key = await issueLiveSheetKey({ kind: "term-compilation", classroom: c._id });

  // The files built before keep their columns: «summary» is still the five.
  const [oldHeader] = csvRows((await get(c._id, "summary", key)).text);
  expect(oldHeader).toHaveLength(5);

  // The control's order (الدين، the languages, then التربية الفنية), each
  // أعمال / اختبارات / المجموع; French and German only for their own pupils.
  const [header, rowA, rowB] = csvRows((await get(c._id, "summary-all", key)).text);
  expect(header.slice(5).filter((_, i) => i % 3 === 0)).toEqual([
    "التربية الدينية أعمال", "اللغة الفرنسية أعمال", "اللغة الألمانية أعمال", "التربية الفنية أعمال",
  ]);
  expect(rowA.slice(5)).toEqual(["38", "25.5", "63.5", "39.9", "29", "68.9", "", "", "", "", "", ""]);
  expect(rowB.slice(5)).toEqual(["غ", "غ", "غ", "", "", "", "40", "10", "50", "", "", ""]);

  // Their own sheet: each test, the two together, أعمال السنة, the total.
  const outside = csvRows((await get(c._id, "outside", key)).text);
  expect(outside[0].slice(2, 7)).toEqual([
    "التربية الدينية اختبار 1", "التربية الدينية اختبار 2", "التربية الدينية مجموع الاختبارين",
    "التربية الدينية أعمال السنة", "التربية الدينية المجموع",
  ]);
  expect(outside[1].slice(2)).toEqual(["12", "13.5", "25.5", "38", "63.5", "14", "15", "29", "39.9", "68.9", "", "", "", "", "", "", "", "", "", ""]);
  expect(outside[2].slice(2, 17)).toEqual(["غ", "غ", "غ", "غ", "غ", "", "", "", "", "", "10", "غ", "10", "40", "50"]);

  const status = Object.fromEntries(csvRows((await get(c._id, "status", key)).text).slice(1).map((r) => [r[0], r[1]]));
  expect(status["التربية الدينية"]).toBe("كاملة");
  expect(status["اللغة الفرنسية"]).toBe("كاملة");
  expect(status["اللغة الألمانية"]).toBe("كاملة");
  expect(status["التربية الفنية"]).toBe("ناقص الاختبارين وأعمال السنة");
});

test("a key opens its own class only, until it is revoked", async () => {
  const { c, other } = await setUp();
  const key = await issueLiveSheetKey({ kind: "term-compilation", classroom: c._id });
  expect((await get(c._id, "summary", "nonsense")).status).toBe(401);
  expect((await get(c._id, "summary", "")).status).toBe(401);
  expect((await get(other._id, "summary", key)).status).toBe(401);
  expect((await get(c._id, "nothing", key)).status).toBe(404);

  expect((await get(c._id, "summary", key)).status).toBe(200);
  await LiveSheetKey.updateOne({ key }, { revokedAt: new Date() });
  expect((await get(c._id, "summary", key)).status).toBe(401);
});
