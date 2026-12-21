require("./helpers/setup");
const f = require("./helpers/factory");
const School = require("../src/models/School");
const Schedule = require("../src/models/Schedule");
const ClassAssignment = require("../src/models/ClassAssignment");
const ExcelJS = require("exceljs");
const WeeklyEvaluation = require("../src/models/WeeklyEvaluation");
const TermTest = require("../src/models/TermTest");

// Future's preparatory register (weekly40), with the admin allowed to
// record marks from the web panel.
const future = async ({ on = true } = {}) => {
  const s = await f.school({ gradebook: { preparatory: "weekly40" }, features: { adminMarks: on } });
  const g = await f.grade(s, { stage: "preparatory" });
  const c = await f.classroom(g);
  const math = await f.subject(s, [g], { name: "Math" });
  const teacher = await f.user("teacher", s, { subjects: [math._id], teachingGrades: [g._id] });
  await ClassAssignment.create({ school: s._id, teacher: teacher._id, classroom: c._id, subject: math._id });
  await Schedule.create({ school: s._id, classroom: c._id, subject: math._id, teacher: teacher._id, day: "sun", period: 1, startTime: "08:00", endTime: "08:45" });
  const admin = await f.user("admin", s);
  const a = await f.student(c);
  const b = await f.student(c);
  return { s, g, c, math, teacher, admin, a: a.student, b: b.student, parentA: a.parent };
};

// The register's workbook, read back.
const readWorkbook = async (client, url) => {
  const res = await client
    .get(url)
    .buffer(true)
    .parse((stream, done) => {
      const chunks = [];
      stream.on("data", (chunk) => chunks.push(chunk));
      stream.on("end", () => done(null, Buffer.concat(chunks)));
    });
  expect(res.status).toBe(200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(res.body);
  return workbook.worksheets[0];
};

// The cells of the row that carries a student's name.
const rowOf = (sheet, name) => {
  let found = null;
  sheet.eachRow((row) => {
    if (row.getCell(2).value === name) found = row.values.slice(1);
  });
  return found;
};

// Week 7 — week 6 has no تقييم أسبوعي (tests/no-weekly-eval-week.test.js).
const WEEK = "2026-10-25";

test("a school without it can't reach it; with it, the admin sees its classes, subjects and weeks", async () => {
  const off = await future({ on: false });
  expect((await (await f.signIn(off.admin)).get("/api/admin-marks/options")).status).toBe(403);

  const r = await future();
  const res = await (await f.signIn(r.admin)).get("/api/admin-marks/options");
  expect(res.status).toBe(200);
  const cls = res.body.data.classes.find((c) => String(c._id) === String(r.c._id));
  expect(cls.scheme).toBe("weekly40");
  expect(cls.terms).toBe(true);
  expect(cls.subjects.map((x) => `${x.name}|${x.teacher}`)).toEqual([`Math|${r.teacher.firstName} ${r.teacher.lastName}`]);
  expect(res.body.data.weeks[res.body.data.weeks.length - 1]).toMatchObject({ weekStart: "2026-09-20", label: "الأسبوع الثاني" });
  // The other school's classes are not offered.
  expect(res.body.data.classes.some((c) => String(c._id) === String(off.c._id))).toBe(false);
});

test("the admin's week lands in the teacher's own register, under the teacher", async () => {
  const r = await future();
  const a = await f.signIn(r.admin);
  const sheet = (await a.get(`/api/admin-marks/week?classroom=${r.c._id}&subject=${r.math._id}&weekStart=${WEEK}`)).body.data;
  expect(sheet.columns.map((c) => `${c.label}/${c.max}`)).toEqual(["الواجب/10", "التقييم الأسبوعي/20", "مواظبة وسلوك/10"]);
  expect(sheet.total).toBe(40);
  expect(sheet.students).toHaveLength(2);

  const save = (list) => a.put("/api/admin-marks/week", { classroom: String(r.c._id), subject: String(r.math._id), weekStart: WEEK, list });
  expect((await save([{ student: String(r.a._id), marks: { weeklyEvalScore: 25 } }])).status).toBe(400);
  expect((await save([{ student: String(r.a._id), marks: { weeklyEvalScore: "سبعة" } }])).status).toBe(400);
  const ok = await save([
    { student: String(r.a._id), marks: { homeworkScore: 9, weeklyEvalScore: 17.5, attendanceScore: 10 } },
    { student: String(r.b._id), marks: { weeklyEvalScore: 12 } },
  ]);
  expect(ok.status).toBe(200);

  // The teacher's screen shows them, as theirs.
  const t = await f.signIn(r.teacher);
  const theirs = (await t.get(`/api/coursework/classroom/${r.c._id}/week?weekStart=${WEEK}`)).body.data.students;
  const rowA = theirs.find((x) => String(x.studentId) === String(r.a._id));
  expect([rowA.homeworkScore, rowA.weeklyEvalScore, rowA.attendanceScore, rowA.total]).toEqual([9, 17.5, 10, 36.5]);
  const stored = await WeeklyEvaluation.findOne({ student: r.a._id });
  expect(String(stored.teacher)).toBe(String(r.teacher._id));

  // And what the teacher then changes is what the admin sees next.
  await t.post("/api/weekly-evaluation/bulk", { classroomId: String(r.c._id), weekStart: WEEK, gradesList: [{ studentId: String(r.a._id), score: 19 }] });
  const again = (await a.get(`/api/admin-marks/week?classroom=${r.c._id}&subject=${r.math._id}&weekStart=${WEEK}`)).body.data.students;
  expect(again.find((x) => String(x._id) === String(r.a._id)).marks.weeklyEvalScore).toBe(19);

  // Clearing a mark removes it.
  expect((await save([{ student: String(r.b._id), marks: { weeklyEvalScore: null } }])).status).toBe(200);
  expect(await WeeklyEvaluation.countDocuments({ student: r.b._id })).toBe(0);
});

// Mohamed, 2026-10-28: «خليه يقبل النص عادي ف كل حاجة» — whatever the paper
// says, in range, typed with Arabic digits or not; and the teacher's own
// screen saves the class afterwards with those numbers in it.
test("any mark in range is taken, in Arabic digits too, and the teacher's save still goes through", async () => {
  const r = await future();
  const a = await f.signIn(r.admin);
  const ids = { classroom: String(r.c._id), subject: String(r.math._id) };
  const save = (list) => a.put("/api/admin-marks/week", { ...ids, weekStart: WEEK, list });
  const typed = await save([{ student: String(r.a._id), marks: { homeworkScore: 8.3, weeklyEvalScore: "١٧٫٣", attendanceScore: "9,7" } }]);
  expect(typed.status).toBe(200);
  const sheet = (await a.get(`/api/admin-marks/week?classroom=${r.c._id}&subject=${r.math._id}&weekStart=${WEEK}`)).body.data;
  expect(sheet.students.find((s) => String(s._id) === String(r.a._id)).marks).toEqual({ homeworkScore: 8.3, weeklyEvalScore: 17.3, attendanceScore: 9.7 });
  expect((await save([{ student: String(r.a._id), marks: { attendanceScore: 10.5 } }])).status).toBe(400);

  const test1 = await a.put("/api/admin-marks/test", { ...ids, term: 1, testNo: 1, list: [{ student: String(r.a._id), marks: { grade: 13.3 } }] });
  expect(test1.status).toBe(200);
  const tests = (await a.get(`/api/admin-marks/test?classroom=${r.c._id}&subject=${r.math._id}&term=1&testNo=1`)).body.data;
  expect(tests.students.find((s) => String(s._id) === String(r.a._id)).marks.grade).toBe(13.3);

  const t = await f.signIn(r.teacher);
  const classroomId = String(r.c._id);
  expect((await t.post("/api/weekly-evaluation/bulk", { classroomId, weekStart: WEEK, gradesList: [{ studentId: String(r.a._id), score: 17.3 }, { studentId: String(r.b._id), score: 12 }] })).status).toBe(200);
  expect((await t.post("/api/coursework/week/bulk", { classroomId, weekStart: WEEK, list: [{ studentId: String(r.a._id), homeworkScore: 8.3, attendanceScore: 9.7 }] })).status).toBe(200);
  expect((await t.post("/api/term-tests/bulk", { classroomId, term: 1, testNo: 1, gradesList: [{ studentId: String(r.a._id), grade: 13.3 }] })).status).toBe(200);
});

test("the term's tests too, and the teacher reads them back", async () => {
  const r = await future();
  const a = await f.signIn(r.admin);
  const put = (grade) =>
    a.put("/api/admin-marks/test", {
      classroom: String(r.c._id), subject: String(r.math._id), term: 1, testNo: 1,
      list: [{ student: String(r.a._id), marks: { grade } }],
    });
  expect((await put(16)).status).toBe(400);
  expect((await put(14.5)).status).toBe(200);
  const sheet = (await a.get(`/api/admin-marks/test?classroom=${r.c._id}&subject=${r.math._id}&term=1&testNo=1`)).body.data;
  expect(sheet.students.find((x) => String(x._id) === String(r.a._id)).marks.grade).toBe(14.5);

  const theirs = (await (await f.signIn(r.teacher)).get(`/api/term-tests/classroom/${r.c._id}?term=1&testNo=1`)).body.data;
  expect(JSON.stringify(theirs)).toContain("14.5");
  expect(String((await TermTest.findOne({ student: r.a._id })).teacher)).toBe(String(r.teacher._id));
});

test("«غ» is a 0 in every total, and reads غ to the parent, the student and in print", async () => {
  const r = await future();
  const a = await f.signIn(r.admin);
  const nameA = `${r.a.firstName} ${r.a.lastName}`;
  const week = (list) =>
    a.put("/api/admin-marks/week", { classroom: String(r.c._id), subject: String(r.math._id), weekStart: WEEK, list });
  const test1 = (grade) =>
    a.put("/api/admin-marks/test", {
      classroom: String(r.c._id), subject: String(r.math._id), term: 1, testNo: 1,
      list: [{ student: String(r.a._id), marks: { grade } }],
    });

  // Anything else that isn't a mark is still refused.
  expect((await week([{ student: String(r.a._id), marks: { weeklyEvalScore: "ع" } }])).status).toBe(400);
  expect(
    (await week([{ student: String(r.a._id), marks: { homeworkScore: "غ", weeklyEvalScore: " غائب ", attendanceScore: 10 } }]))
      .status,
  ).toBe(200);
  expect((await test1("غ")).status).toBe(200);

  // The admin's sheet reads it back as typed.
  const sheet = (await a.get(`/api/admin-marks/week?classroom=${r.c._id}&subject=${r.math._id}&weekStart=${WEEK}`)).body.data;
  expect(sheet.students.find((x) => String(x._id) === String(r.a._id)).marks).toEqual({
    homeworkScore: "غ",
    weeklyEvalScore: "غ",
    attendanceScore: 10,
  });
  const testSheet = (await a.get(`/api/admin-marks/test?classroom=${r.c._id}&subject=${r.math._id}&term=1&testNo=1`)).body.data;
  expect(testSheet.students.find((x) => String(x._id) === String(r.a._id)).marks.grade).toBe("غ");

  // A zero to the teacher, in the total too.
  const t = await f.signIn(r.teacher);
  const rowA = (await t.get(`/api/coursework/classroom/${r.c._id}/week?weekStart=${WEEK}`)).body.data.students.find(
    (x) => String(x.studentId) === String(r.a._id),
  );
  expect([rowA.homeworkScore, rowA.weeklyEvalScore, rowA.attendanceScore, rowA.total]).toEqual([0, 0, 10, 10]);
  // …that the teacher's own screens mark غ too.
  expect(rowA.absent).toMatchObject({ homeworkScore: true, weeklyEvalScore: true, attendanceScore: false });
  const theirEval = (await t.get(`/api/weekly-evaluation/classroom/${r.c._id}?weekStart=${WEEK}`)).body.data;
  expect(theirEval.absent).toEqual({ [String(r.a._id)]: true });
  const theirTest = (await t.get(`/api/term-tests/classroom/${r.c._id}?term=1&testNo=1`)).body.data;
  expect(theirTest.absent).toEqual({ [String(r.a._id)]: true });

  // The parent reads غ, not a poor mark.
  const p = await f.signIn(r.parentA);
  const evaluation = (await p.get(`/api/parent/week-evaluation/${r.a._id}?weekStart=${WEEK}`)).body.data.subjects[0];
  expect([evaluation.score, evaluation.absent]).toEqual([0, true]);
  const homework = (await p.get(`/api/parent/homework-week/${r.a._id}?weekStart=${WEEK}`)).body.data.subjects[0];
  expect([homework.score, homework.absent]).toEqual([0, true]);
  const tests = (await p.get(`/api/parent/monthly-tests/${r.a._id}`)).body.data.groups[0].subjects[0];
  expect([tests.grade, tests.absent]).toEqual([0, true]);

  // So does the student, in درجاتي and أدائي.
  const s = await f.signIn(await f.user("student", r.s, { studentProfile: r.a._id }));
  expect((await s.get("/api/student/grades")).body.data.tests.groups[0].subjects[0].absent).toBe(true);
  const mine = (await s.get("/api/student/performance?term=1")).body.data.subjects.find(
    (x) => String(x.subjectId) === String(r.math._id),
  );
  expect(mine.tests).toMatchObject({ test1: 0, total: 0, absent: { test1: true, test2: false } });
  expect(mine.weeks.find((w) => String(w.weekStart).startsWith(WEEK)).absent).toMatchObject({
    homeworkScore: true,
    weeklyEvalScore: true,
    attendanceScore: false,
  });

  // The printed register writes غ in the box and 0 into the total.
  const week40 = await readWorkbook(t, `/api/grade-register/week/${r.c._id}?weekStart=${WEEK}`);
  expect(rowOf(week40, nameA).slice(2)).toEqual(["غ", "غ", 10, 10]);
  const term = await readWorkbook(t, `/api/grade-register/term/${r.c._id}?term=1`);
  const termRow = rowOf(term, nameA);
  expect(termRow).toContain("غ");
  const pdf = await t.get(`/api/grade-register/week/${r.c._id}?weekStart=${WEEK}&format=pdf`);
  expect([pdf.status, pdf.headers["content-type"]]).toEqual([200, "application/pdf"]);

  // The teacher's screen saving the 0 back keeps it; a real mark takes it off.
  const evalAgain = (score) =>
    t.post("/api/weekly-evaluation/bulk", { classroomId: String(r.c._id), weekStart: WEEK, gradesList: [{ studentId: String(r.a._id), score }] });
  await evalAgain(0);
  expect((await p.get(`/api/parent/week-evaluation/${r.a._id}?weekStart=${WEEK}`)).body.data.subjects[0].absent).toBe(true);
  await evalAgain(12);
  await evalAgain(0);
  expect((await p.get(`/api/parent/week-evaluation/${r.a._id}?weekStart=${WEEK}`)).body.data.subjects[0].absent).toBe(false);

  // And the admin typing a number over غ makes it a mark again.
  expect((await test1(9)).status).toBe(200);
  expect((await TermTest.findOne({ student: r.a._id }).lean()).absent).toBeUndefined();
  expect((await week([{ student: String(r.a._id), marks: { homeworkScore: 7 } }])).status).toBe(200);
  expect((await p.get(`/api/parent/homework-week/${r.a._id}?weekStart=${WEEK}`)).body.data.subjects[0]).toMatchObject({
    score: 7,
    absent: false,
  });
});

test("where the school has a stage principal, the whole-school admin may look but the principal records", async () => {
  const r = await future();
  const principal = await f.user("admin", r.s, { isPrimaryAdmin: false, managedStages: ["preparatory"] });
  const body = { classroom: String(r.c._id), subject: String(r.math._id), weekStart: WEEK, list: [{ student: String(r.a._id), marks: { weeklyEvalScore: 15 } }] };

  const general = await f.signIn(r.admin);
  expect((await general.get(`/api/admin-marks/week?classroom=${r.c._id}&subject=${r.math._id}&weekStart=${WEEK}`)).status).toBe(200);
  expect((await general.put("/api/admin-marks/week", body)).status).toBe(403);
  expect((await (await f.signIn(principal)).put("/api/admin-marks/week", body)).status).toBe(200);
});

test("another school's class or a subject the class isn't taught are refused", async () => {
  const r = await future();
  const other = await future();
  const a = await f.signIn(r.admin);
  expect((await a.get(`/api/admin-marks/week?classroom=${other.c._id}&subject=${other.math._id}&weekStart=${WEEK}`)).status).toBe(404);
  const art = await f.subject(r.s, [r.g], { name: "Art" });
  expect((await a.get(`/api/admin-marks/week?classroom=${r.c._id}&subject=${art._id}&weekStart=${WEEK}`)).status).toBe(400);
  await School.updateOne({ _id: r.s._id }, { $set: { "features.adminMarks": false } });
  expect((await a.get("/api/admin-marks/options")).status).toBe(403);
});

// Al-Rahma's register (classic): the admin records the week's four columns
// and «اختبار الشهر» out of 15, into the very records the teacher's app
// reads (Mohamed, 2026-12-21: «ضفلي رصد من المنصة ف مدرسة الرحمة زي فيوتشر»).
test("a classic school's admin records the week and the month's test, as the teacher's own", async () => {
  const MonthlyGrade = require("../src/models/MonthlyGrade");
  const s = await f.school({ features: { adminMarks: true }, conductEnteredFrom: new Date("2026-10-18T00:00:00.000Z") });
  const g = await f.grade(s, { stage: "primary" });
  const c = await f.classroom(g);
  const arabic = await f.subject(s, [g], { name: "لغة عربيه" });
  const teacher = await f.user("teacher", s, { subjects: [arabic._id], teachingGrades: [g._id] });
  await Schedule.create({ school: s._id, classroom: c._id, subject: arabic._id, teacher: teacher._id, day: "sun", period: 1, startTime: "08:00", endTime: "08:45" });
  const admin = await f.signIn(await f.user("admin", s));
  const { student: a } = await f.student(c);
  const { student: b } = await f.student(c);

  const options = await admin.get("/api/admin-marks/options");
  expect(options.status).toBe(200);
  const cls = options.body.data.classes.find((x) => x._id === String(c._id));
  expect(cls).toMatchObject({ scheme: "classic", terms: false });
  expect(options.body.data.months.map((m) => m.month)).toContain(11);

  // The week: مواظبة وسلوك, الواجب, التقييم الأسبوعي, كراسة الحصة.
  const week = await admin.get(`/api/admin-marks/week?classroom=${c._id}&subject=${arabic._id}&weekStart=2026-11-22`);
  expect(week.status).toBe(200);
  expect(week.body.data.columns.map((x) => [x.key, x.max])).toEqual([
    ["attendanceScore", 5], ["weeklyEvalScore", 10], ["homeworkScore", 5], ["classworkScore", 5],
  ]);
  expect((await admin.put("/api/admin-marks/week", {
    classroom: String(c._id), subject: String(arabic._id), weekStart: "2026-11-22",
    list: [{ student: String(a._id), marks: { homeworkScore: 5, weeklyEvalScore: 9, classworkScore: 4, attendanceScore: 5 } }],
  })).status).toBe(200);
  const t = await f.signIn(teacher);
  const teacherWeek = await t.get(`/api/teacher/progress?date=2026-11-22`);
  const cols = Object.fromEntries(teacherWeek.body.classes[0].columns.map((x) => [x.key, x]));
  expect(cols.weekly.students).toBe(1);
  expect(cols.conduct.students).toBe(1);

  // The month's test: out of 15, غ allowed, filed for the teacher.
  const sheet = await admin.get(`/api/admin-marks/monthly?classroom=${c._id}&subject=${arabic._id}&month=11`);
  expect(sheet.status).toBe(200);
  expect(sheet.body.data.columns).toEqual([{ key: "grade", label: "درجة الاختبار", max: 15 }]);
  expect(sheet.body.data.students.map((x) => x.marks.grade)).toEqual([null, null]);
  expect((await admin.put("/api/admin-marks/monthly", {
    classroom: String(c._id), subject: String(arabic._id), month: 11,
    list: [{ student: String(a._id), marks: { grade: 13.5 } }, { student: String(b._id), marks: { grade: "غ" } }],
  })).status).toBe(200);
  expect((await admin.put("/api/admin-marks/monthly", {
    classroom: String(c._id), subject: String(arabic._id), month: 11,
    list: [{ student: String(a._id), marks: { grade: 16 } }],
  })).status).toBe(400);
  const saved = await MonthlyGrade.find({ subject: arabic._id, month: 11, year: 2026 }).lean();
  expect(saved).toHaveLength(2);
  expect(saved.every((x) => String(x.teacher) === String(teacher._id) && String(x.classroom) === String(c._id))).toBe(true);
  expect(saved.find((x) => String(x.student) === String(b._id))).toMatchObject({ grade: 0, absent: true });

  // The teacher's own «اختبار الشهر» screen shows them.
  const mine = await t.get(`/api/monthly-grades/classroom/${c._id}?month=11&subjectId=${arabic._id}`);
  expect(mine.status).toBe(200);
  expect(mine.body.data.grades[String(a._id)]).toBe(13.5);
  expect(mine.body.data.absent[String(b._id)]).toBe(true);

  // Cleared from the page: gone.
  expect((await admin.put("/api/admin-marks/monthly", {
    classroom: String(c._id), subject: String(arabic._id), month: 11,
    list: [{ student: String(a._id), marks: { grade: null } }],
  })).status).toBe(200);
  expect(await MonthlyGrade.countDocuments({ subject: arabic._id, month: 11 })).toBe(1);

  // Future's classes keep their term tests and have no month's test.
  const fut = await future();
  const futAdmin = await f.signIn(fut.admin);
  expect((await futAdmin.get(`/api/admin-marks/monthly?classroom=${fut.c._id}&subject=${fut.math._id}&month=11`)).status).toBe(400);
});
