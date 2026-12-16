require("./helpers/setup");
const f = require("./helpers/factory");
const ExcelJS = require("exceljs");
const Schedule = require("../src/models/Schedule");
const ClassAssignment = require("../src/models/ClassAssignment");
const Student = require("../src/models/Student");
const TermTest = require("../src/models/TermTest");
const TermWork = require("../src/models/TermWork");
const { moveMarks } = require("../src/utils/classMoves");

// «رصد مجمّع» (Subject.lumpMarks, utils/lumpMarks.js) — Mohamed, 2026-12-16:
// the subjects outside the total are marked by the term, not the week: the
// two tests and أعمال السنة typed once out of 40, 70 in all.

const WEEK = "2026-10-25";

const teach = async (s, g, c, subject, period) => {
  const t = await f.user("teacher", s, { subjects: [subject._id], teachingGrades: [g._id] });
  await ClassAssignment.create({ school: s._id, teacher: t._id, classroom: c._id, subject: subject._id });
  await Schedule.create({ school: s._id, classroom: c._id, subject: subject._id, teacher: t._id, day: "sun", period, startTime: "08:00", endTime: "08:45" });
  return t;
};

// Future's preparatory register, with Math marked weekly and دين by the term.
const future = async () => {
  const s = await f.school({ gradebook: { preparatory: "weekly40" }, features: { adminMarks: true } });
  const g = await f.grade(s, { stage: "preparatory" });
  const c = await f.classroom(g);
  const math = await f.subject(s, [g], { name: "Math" });
  const religion = await f.subject(s, [g], { name: "دين", lumpMarks: true });
  const mathTeacher = await teach(s, g, c, math, 1);
  const sheikh = await teach(s, g, c, religion, 2);
  const admin = await f.user("admin", s);
  const a = await f.student(c);
  const b = await f.student(c);
  return { s, g, c, math, religion, mathTeacher, sheikh, admin, a: a.student, b: b.student, parentA: a.parent };
};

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

const rowOf = (sheet, name) => {
  let found = null;
  sheet.eachRow((row) => {
    if (row.getCell(2).value === name) found = row.values.slice(1);
  });
  return found;
};

const allText = (sheet) => {
  const out = [];
  sheet.eachRow((row) => row.values.forEach((v) => typeof v === "string" && out.push(v)));
  return out;
};

const nameOf = (st) => `${st.firstName} ${st.lastName}`;

test("the admin types the term on one sheet — both tests and أعمال السنة out of 40 — and gets no weeks for it", async () => {
  const r = await future();
  const a = await f.signIn(r.admin);
  const ids = { classroom: String(r.c._id), subject: String(r.religion._id) };

  const options = (await a.get("/api/admin-marks/options")).body.data.classes.find((c) => String(c._id) === String(r.c._id));
  expect(options.subjects.map((x) => `${x.name}:${x.lump}`).sort()).toEqual(["Math:false", "دين:true"]);

  const week = await a.get(`/api/admin-marks/week?classroom=${r.c._id}&subject=${r.religion._id}&weekStart=${WEEK}`);
  expect(week.status).toBe(400);
  expect(week.body.lumpMarks).toBe(true);
  expect((await a.put("/api/admin-marks/week", { ...ids, weekStart: WEEK, list: [{ student: String(r.a._id), marks: { weeklyEvalScore: 10 } }] })).status).toBe(400);
  // A weekly subject has no term sheet.
  expect((await a.get(`/api/admin-marks/term?classroom=${r.c._id}&subject=${r.math._id}&term=1`)).status).toBe(400);

  const sheet = (await a.get(`/api/admin-marks/term?classroom=${r.c._id}&subject=${r.religion._id}&term=1`)).body.data;
  expect(sheet.columns.map((c) => `${c.key}:${c.label}/${c.max}`)).toEqual([
    "test1:الاختبار الأول/15",
    "test2:الاختبار الثاني/15",
    "work:أعمال السنة/40",
  ]);
  expect(sheet.total).toBe(70);
  expect(sheet.students).toHaveLength(2);

  const save = (list, term = 1) => a.put("/api/admin-marks/term", { ...ids, term, list });
  expect((await save([{ student: String(r.a._id), marks: { work: 41 } }])).status).toBe(400);
  expect((await save([{ student: String(r.a._id), marks: { test1: 16 } }])).status).toBe(400);
  expect((await save([{ student: String(r.a._id), marks: { weeklyEvalScore: 10 } }])).status).toBe(400);
  const ok = await save([
    { student: String(r.a._id), marks: { test1: 12, test2: "١٣٫٥", work: 38 } },
    { student: String(r.b._id), marks: { test1: "غ", work: "م" } },
  ]);
  expect(ok.status).toBe(200);

  // Filed under the subject's teacher, as every mark the admin types.
  const work = await TermWork.findOne({ student: r.a._id }).lean();
  expect([work.grade, work.term, work.academicYear, String(work.teacher)]).toEqual([38, 1, "2026/2027", String(r.sheikh._id)]);
  expect(String((await TermTest.findOne({ student: r.a._id, testNo: 1 }).lean()).teacher)).toBe(String(r.sheikh._id));

  const back = (await a.get(`/api/admin-marks/term?classroom=${r.c._id}&subject=${r.religion._id}&term=1`)).body.data.students;
  expect(back.find((x) => String(x._id) === String(r.a._id)).marks).toEqual({ test1: 12, test2: 13.5, work: 38 });
  expect(back.find((x) => String(x._id) === String(r.b._id)).marks).toEqual({ test1: "غ", test2: null, work: "م" });

  // The second term is its own sheet; a null clears a mark.
  expect((await save([{ student: String(r.a._id), marks: { work: 30 } }], 2)).status).toBe(200);
  expect(await TermWork.countDocuments({ student: r.a._id })).toBe(2);
  expect((await save([{ student: String(r.a._id), marks: { work: null } }], 2)).status).toBe(200);
  expect(await TermWork.countDocuments({ student: r.a._id })).toBe(1);
});

test("the teacher gets no week for it but still records its tests, and the register prints its term out of 70", async () => {
  const r = await future();
  const t = await f.signIn(r.sheikh);
  const classroomId = String(r.c._id);

  for (const url of [
    `/api/weekly-evaluation/classroom/${classroomId}?weekStart=${WEEK}`,
    `/api/coursework/classroom/${classroomId}/week?weekStart=${WEEK}`,
    `/api/grade-register/week/${classroomId}?weekStart=${WEEK}`,
    `/api/grade-register/month/${classroomId}?schoolMonth=2`,
  ]) {
    const res = await t.get(url);
    expect([url, res.status, res.body.lumpMarks]).toEqual([url, 400, true]);
  }
  const evalSave = await t.post("/api/weekly-evaluation/bulk", { classroomId, weekStart: WEEK, gradesList: [{ studentId: String(r.a._id), score: 10 }] });
  expect(evalSave.status).toBe(400);
  const conductSave = await t.post("/api/coursework/week/bulk", { classroomId, weekStart: WEEK, list: [{ studentId: String(r.a._id), attendanceScore: 10 }] });
  expect(conductSave.status).toBe(400);

  // Its tests are the teacher's as before.
  for (const [testNo, grade] of [[1, 12], [2, 13]]) {
    const res = await t.post("/api/term-tests/bulk", { classroomId, term: 1, testNo, gradesList: [{ studentId: String(r.a._id), grade }] });
    expect(res.status).toBe(200);
  }
  // The Math teacher's week goes on as it always did.
  const m = await f.signIn(r.mathTeacher);
  expect((await m.post("/api/weekly-evaluation/bulk", { classroomId, weekStart: WEEK, gradesList: [{ studentId: String(r.a._id), score: 18 }] })).status).toBe(200);

  const admin = await f.signIn(r.admin);
  await admin.put("/api/admin-marks/term", {
    classroom: classroomId,
    subject: String(r.religion._id),
    term: 1,
    list: [
      { student: String(r.a._id), marks: { work: 36 } },
      { student: String(r.b._id), marks: { test1: 10, test2: "غ", work: "غ" } },
    ],
  });

  const sheet = await readWorkbook(t, `/api/grade-register/term/${classroomId}?term=1`);
  const text = allText(sheet);
  expect(text).toEqual(expect.arrayContaining(["أعمال السنة (40)", "المجموع (70)"]));
  expect(text).not.toContain("متوسط الأسابيع");
  // م · الاسم · أعمال السنة · الأول · الثاني · مجموع الاختبار · المجموع · أيام الغياب
  expect(rowOf(sheet, nameOf(r.a)).slice(2)).toEqual([36, 12, 13, 25, 61, 0]);
  expect(rowOf(sheet, nameOf(r.b)).slice(2)).toEqual(["غ", 10, "غ", 10, 10, 0]);

  // Math's term register keeps its months.
  const mathSheet = await readWorkbook(m, `/api/grade-register/term/${classroomId}?term=1`);
  expect(allText(mathSheet)).toContain("متوسط الأسابيع");
});

test("the pupil and the parent see the subject's total out of 70 once its three marks are in", async () => {
  const r = await future();
  const admin = await f.signIn(r.admin);
  const put = (marks) =>
    admin.put("/api/admin-marks/term", {
      classroom: String(r.c._id),
      subject: String(r.religion._id),
      term: 1,
      list: [{ student: String(r.a._id), marks }],
    });
  await put({ test1: 12, test2: 13 });

  const p = await f.signIn(r.parentA);
  const groupsNow = (await p.get(`/api/parent/monthly-tests/${r.a._id}`)).body.data.groups;
  expect(groupsNow.map((gr) => gr.key)).toEqual(["term1-test2", "term1-test1"]);

  await put({ work: 38 });
  const groups = (await p.get(`/api/parent/monthly-tests/${r.a._id}`)).body.data.groups;
  expect(groups.map((gr) => gr.key)).toEqual(["term1-total", "term1-test2", "term1-test1"]);
  expect(groups[0].title).toBe("الترم الأول — مجموع المادة (الاختبارين + أعمال السنة)");
  expect(groups[0].subjects).toEqual([expect.objectContaining({ name: "دين", grade: 63, outOf: 70, percent: 90 })]);
  // The tests keep their 15.
  expect(groups[1].subjects[0]).toMatchObject({ grade: 13, outOf: 15 });

  const s = await f.signIn(await f.user("student", r.s, { studentProfile: r.a._id }));
  expect((await s.get("/api/student/grades")).body.data.tests.groups[0].subjects[0]).toMatchObject({ grade: 63, outOf: 70 });
  const mine = (await s.get("/api/student/performance?term=1")).body.data.subjects.find(
    (x) => String(x.subjectId) === String(r.religion._id),
  );
  expect(mine).toMatchObject({
    lumpMarks: true,
    weeks: [],
    monthAverages: [],
    weeksAverage: 38,
    work: { grade: 38, outOf: 40, absent: false, withdrawn: false },
    tests: { test1: 12, test2: 13, total: 25 },
    yearWork: 63,
    hasData: true,
  });

  // تقييم الأسبوع and درجة الواجب don't list a subject that has no week.
  const m = await f.signIn(r.mathTeacher);
  await m.post("/api/weekly-evaluation/bulk", { classroomId: String(r.c._id), weekStart: WEEK, gradesList: [{ studentId: String(r.a._id), score: 18 }] });
  const evaluation = (await p.get(`/api/parent/week-evaluation/${r.a._id}?weekStart=${WEEK}`)).body.data.subjects;
  expect(evaluation.map((x) => x.name)).toEqual(["Math"]);
  const homework = (await p.get(`/api/parent/homework-week/${r.a._id}?weekStart=${WEEK}`)).body.data.subjects;
  expect(homework.map((x) => x.name)).toEqual(["Math"]);
});

test("the grade-entry report owes it no week, and asks for its tests and أعمال السنة", async () => {
  const r = await future();
  const admin = await f.signIn(r.admin);
  await admin.put("/api/admin-marks/term", {
    classroom: String(r.c._id),
    subject: String(r.religion._id),
    term: 1,
    list: [
      { student: String(r.a._id), marks: { test1: 12, work: 30 } },
      { student: String(r.b._id), marks: { test1: 11 } },
    ],
  });

  const weekly = (await admin.get(`/api/analytics/grade-entry?period=week&date=2026-10-27`)).body;
  const subjects = weekly.teachers.flatMap((t) => t.classes.map((c) => c.subject));
  expect(subjects).toEqual(["Math"]);

  const tests = (await admin.get("/api/analytics/grade-entry?kind=tests&date=2026-10-15")).body;
  const row = tests.teachers.flatMap((t) => t.classes).find((c) => c.subject === "دين");
  expect(row.columns.map((c) => `${c.key}/${c.max}:${c.students}`)).toEqual(["test1/15:2", "test2/15:0", "work/40:1"]);
  expect(row.status).toBe("partial");
  const mathRow = tests.teachers.flatMap((t) => t.classes).find((c) => c.subject === "Math");
  expect(mathRow.columns.map((c) => c.key)).toEqual(["test1", "test2"]);

  // Nor is it offered on «رفع بند من الرصد».
  const skips = (await admin.get("/api/marking-skips/options")).body.data;
  const offered = JSON.stringify(skips);
  expect(offered).toContain("Math");
  expect(offered).not.toContain("دين");
});

test("on the classic register the flag changes nothing", async () => {
  const s = await f.school({ features: { adminMarks: true } });
  const g = await f.grade(s, { stage: "primary" });
  const c = await f.classroom(g);
  const religion = await f.subject(s, [g], { name: "الدين", lumpMarks: true });
  const t = await teach(s, g, c, religion, 1);
  const { student } = await f.student(c);

  const res = await (await f.signIn(t)).post("/api/weekly-evaluation/bulk", {
    classroomId: String(c._id),
    weekStart: WEEK,
    gradesList: [{ studentId: String(student._id), score: 8 }],
  });
  expect(res.status).toBe(200);
  const admin = await f.signIn(await f.user("admin", s));
  const options = (await admin.get("/api/admin-marks/options")).body.data.classes[0];
  expect(options.subjects[0].lump).toBe(false);
  expect((await admin.get(`/api/admin-marks/week?classroom=${c._id}&subject=${religion._id}&weekStart=${WEEK}`)).status).toBe(200);
});

test("the subject form sets it, and «بدون رصد درجات» takes it off", async () => {
  const s = await f.school();
  const g = await f.grade(s, { stage: "preparatory" });
  const admin = await f.signIn(await f.user("admin", s));
  const created = await admin.post("/api/subjects", { name: "لغة فرنسية", code: "FR1", grades: [String(g._id)], lumpMarks: true });
  expect(created.status).toBe(201);
  expect(created.body.subject.lumpMarks).toBe(true);
  const id = created.body.subject._id;
  expect((await admin.put(`/api/subjects/${id}`, { lumpMarks: false })).status).toBe(200);
  expect((await admin.get("/api/subjects")).body.find((x) => x._id === id).lumpMarks).toBe(false);
  await admin.put(`/api/subjects/${id}`, { lumpMarks: true });
  await admin.put(`/api/subjects/${id}`, { noMarks: true });
  expect((await admin.get("/api/subjects")).body.find((x) => x._id === id)).toMatchObject({ noMarks: true, lumpMarks: false });
});

test("a pupil moved to another class takes أعمال السنة along, once the new class has its own", async () => {
  const r = await future();
  const c2 = await f.classroom(r.g);
  await ClassAssignment.create({ school: r.s._id, teacher: r.sheikh._id, classroom: c2._id, subject: r.religion._id });
  const { student: there } = await f.student(c2);
  const admin = await f.signIn(r.admin);
  await admin.put("/api/admin-marks/term", {
    classroom: String(r.c._id),
    subject: String(r.religion._id),
    term: 1,
    list: [{ student: String(r.a._id), marks: { work: 33 } }],
  });

  await Student.updateOne({ _id: r.a._id }, { classroom: c2._id });
  // The new class hasn't typed its أعمال السنة yet: the mark waits…
  expect(await moveMarks(r.a._id, r.c._id, c2._id)).toEqual({ moved: 0, waiting: 1 });
  // …and joins when it does.
  const res = await admin.put("/api/admin-marks/term", {
    classroom: String(c2._id),
    subject: String(r.religion._id),
    term: 1,
    list: [{ student: String(there._id), marks: { work: 31 } }],
  });
  expect(res.status).toBe(200);
  expect(String((await TermWork.findOne({ student: r.a._id }).lean()).classroom)).toBe(String(c2._id));
  const sheet = (await admin.get(`/api/admin-marks/term?classroom=${c2._id}&subject=${r.religion._id}&term=1`)).body.data;
  expect(sheet.students.find((x) => String(x._id) === String(r.a._id)).marks.work).toBe(33);
});
