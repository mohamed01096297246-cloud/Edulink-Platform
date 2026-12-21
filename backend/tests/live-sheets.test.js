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
  return { c, other };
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

test("a month and أعمال السنة are kept to one decimal by the control's rule", async () => {
  // The control officer's examples: the second decimal decides, 1–4 dropped.
  expect([39.24, 39.25, 37.74, 37.75, 39.875, 39.625, 39.125, 38.375, 39.5].map(toTenth)).toEqual([
    39.2, 39.3, 37.7, 37.8, 39.9, 39.6, 39.1, 38.4, 39.5,
  ]);
  expect(toTenth(null)).toBeNull();

  // The first month 20, 19.5, 19.5 → 19.67 → 19.7 (not the half 19.5); the
  // fourth 10; أعمال السنة (19.7 + 10) / 2 = 14.85 → 14.9.
  const { c } = await setUp([[2, 10, 10], [3, 9.5, 10], [4, 10, 9.5], [13, 5, 5]]);
  const key = await issueLiveSheetKey({ kind: "term-compilation", classroom: c._id });
  const weeks = csvRows((await get(c._id, "subject-0", key)).text);
  expect(weeks[1].slice(-9)).toEqual(["19.7", "", "", "10", "14.9", "12", "13", "25", "39.9"]);
  const [, row] = csvRows((await get(c._id, "summary", key)).text);
  expect(row.slice(2, 5)).toEqual(["14.9", "25", "39.9"]);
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
