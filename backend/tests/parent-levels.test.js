require("./helpers/setup");
const f = require("./helpers/factory");
const Schedule = require("../src/models/Schedule");
const WeeklyEvaluation = require("../src/models/WeeklyEvaluation");

// «مستوى أولادي» for a primary-stage child: the dashboard says so, and the
// parent reads the child's subjects, weeks and monthly tests — the numbers
// the student's «أدائي» reads.
const lesson = (s, c, sub, t, period) =>
  Schedule.create({ school: s._id, classroom: c._id, subject: sub._id, teacher: t._id, day: "sun", period, startTime: "08:00", endTime: "08:45" });

test("a primary child's parent gets the levels: subjects, weeks and monthly tests", async () => {
  const s = await f.school({ features: { parentLevels: true } });
  // No stage set, as at Al-Rahma: the grade's name places it.
  const g = await f.grade(s, { name: "الصف الرابع الابتدائي" });
  const c = await f.classroom(g);
  const math = await f.subject(s, [g], { name: "رياضيات" });
  const religion = await f.subject(s, [g], { name: "الدين" });
  const teacher = await f.user("teacher", s, { firstName: "سعاد", lastName: "علي", subjects: [math._id, religion._id], teachingGrades: [g._id] });
  await lesson(s, c, math, teacher, 1);
  await lesson(s, c, religion, teacher, 2);
  const { student, parent } = await f.student(c);

  const t = await f.signIn(teacher);
  const saved = await t.post("/api/monthly-grades/bulk", {
    classroomId: String(c._id),
    subjectId: String(math._id),
    month: 10,
    gradesList: [{ studentId: String(student._id), grade: 12 }],
  });
  expect(saved.status).toBe(200);
  await WeeklyEvaluation.create({
    student: student._id,
    subject: math._id,
    classroom: c._id,
    teacher: teacher._id,
    school: s._id,
    weekStart: new Date("2026-10-25T00:00:00.000Z"),
    score: 8,
  });

  const p = await f.signIn(parent);
  const info = (await p.get("/api/parent/dashboard")).body.children[0].studentInfo;
  expect(info).toMatchObject({ stage: "primary", levelsReport: true });

  const res = await p.get(`/api/parent/performance/${student._id}?term=1`);
  expect(res.status).toBe(200);
  expect(res.body.data).toMatchObject({ scheme: "classic", term: 1, weekTotal: 25 });
  const bySubject = Object.fromEntries(res.body.data.subjects.map((x) => [x.subject, x]));
  expect(bySubject["رياضيات"]).toMatchObject({
    inTotal: true,
    hasData: true,
    teacher: "سعاد علي",
    monthlyTests: [expect.objectContaining({ month: 10, grade: 12, outOf: 15 })],
  });
  expect(bySubject["رياضيات"].weeks).toEqual([
    expect.objectContaining({ weekStart: "2026-10-25T00:00:00.000Z", weeklyEvalScore: 8, total: 8 }),
  ]);
  // Outside the total: sent, and the app leaves it out, as on «أدائي».
  expect(bySubject["الدين"].inTotal).toBe(false);
});

test("a primary child in a school without the switch keeps the activity summary", async () => {
  const s = await f.school();
  const g = await f.grade(s, { name: "الصف الأول الابتدائي" });
  const c = await f.classroom(g);
  const { parent } = await f.student(c);

  const info = (await (await f.signIn(parent)).get("/api/parent/dashboard")).body.children[0].studentInfo;
  expect(info).toMatchObject({ stage: "primary", levelsReport: false });
});

test("a preparatory child keeps the activity summary", async () => {
  const s = await f.school({ gradebook: { preparatory: "weekly40" } });
  const g = await f.grade(s, { stage: "preparatory" });
  const c = await f.classroom(g);
  const { parent } = await f.student(c);

  const info = (await (await f.signIn(parent)).get("/api/parent/dashboard")).body.children[0].studentInfo;
  expect(info).toMatchObject({ stage: "preparatory", levelsReport: false });
});

test("another family's child, or a parent with the report switched off, is refused", async () => {
  const s = await f.school();
  const g = await f.grade(s, { stage: "primary" });
  const c = await f.classroom(g);
  const { student, parent } = await f.student(c);

  const stranger = await f.user("parent", s);
  expect((await (await f.signIn(stranger)).get(`/api/parent/performance/${student._id}`)).status).toBe(403);

  parent.appFeatures = { report: false };
  await parent.save();
  expect((await (await f.signIn(parent)).get(`/api/parent/performance/${student._id}`)).status).toBe(403);
});
