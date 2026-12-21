require("./helpers/setup");
const f = require("./helpers/factory");
const Schedule = require("../src/models/Schedule");
const School = require("../src/models/School");
const Attendance = require("../src/models/Attendance");
const { clock } = require("../src/utils/dailyAttendance");
const { sweepAttendanceReminders } = require("../src/jobs/attendanceReminder");

// Mohamed, 2026-12-21, Al-Rahma: «وقف اخذ الغياب» (School.attendanceStopped)
// and «وقف آخر التطورات عند الأسبوع 14 — مفيش مهام رصد تاني»
// (School.marksOwedUntil).

let pushed;
const realFetch = global.fetch;
const realNow = clock.now;
beforeEach(() => {
  pushed = [];
  global.fetch = jest.fn(async (url, options) => {
    pushed.push(...JSON.parse(options.body));
    return { ok: true, text: async () => "" };
  });
});
afterEach(() => {
  global.fetch = realFetch;
  clock.now = realNow;
});

const setUp = async (schoolExtra = {}) => {
  const s = await f.school({ attendanceMode: "daily", ...schoolExtra });
  const g = await f.grade(s);
  const c = await f.classroom(g);
  const sub = await f.subject(s, [g], { name: "رياضيات" });
  const teacher = await f.user("teacher", s, {
    subjects: [sub._id],
    teachingGrades: [g._id],
    pushToken: `ExponentPushToken[teacher-${String(s._id).slice(-6)}]`,
  });
  const lesson = await Schedule.create({
    school: s._id, classroom: c._id, subject: sub._id, teacher: teacher._id,
    day: "sun", period: 1, startTime: "08:00", endTime: "08:45",
  });
  const { student: a } = await f.student(c);
  const { student: b } = await f.student(c);
  return { s, g, c, sub, teacher, lesson, a, b };
};

// Sunday 20/12/2026 in Cairo.
const SUNDAY = "2026-12-20";
const at = (iso) => {
  clock.now = () => new Date(iso);
};

test("a school that stopped taking attendance refuses the teacher's register; another school carries on", async () => {
  const stopped = await setUp({ attendanceStopped: true });
  const running = await setUp();
  at("2026-12-20T06:10:00.000Z"); // 08:10 in Cairo, inside the first period

  const register = (x) => ({
    scheduleId: String(x.lesson._id),
    selectedDate: SUNDAY,
    records: [
      { student: String(x.a._id), status: "absent" },
      { student: String(x.b._id), status: "present" },
    ],
  });

  const t = await f.signIn(stopped.teacher);
  const opened = await t.get(`/api/attendance/check/${stopped.lesson._id}?classroomId=${stopped.lesson._id}&date=${SUNDAY}`);
  expect(opened.status).toBe(403);
  expect(opened.body).toMatchObject({ attendanceStopped: true });
  expect(opened.body.message).toContain("أخذ الغياب متوقف");

  const saved = await t.post("/api/attendance/bulk", register(stopped));
  expect(saved.status).toBe(403);
  expect(saved.body.message).toContain("أخذ الغياب متوقف");
  expect((await t.post("/api/attendance/daily/absent", {
    scheduleId: String(stopped.lesson._id), selectedDate: SUNDAY, students: [String(stopped.a._id)],
  })).status).toBe(403);
  expect(await Attendance.countDocuments({ schedule: stopped.lesson._id })).toBe(0);

  // The home screen's register cards and the phone's alarms switch off.
  expect((await t.get("/api/attendance/daily/today")).body.data).toMatchObject({ enabled: false, classes: [] });
  expect((await t.get("/api/attendance/daily/first-lessons")).body.data).toMatchObject({ enabled: false, lessons: [] });

  // The other school is untouched.
  const r = await f.signIn(running.teacher);
  expect((await r.get(`/api/attendance/check/${running.lesson._id}?classroomId=${running.lesson._id}&date=${SUNDAY}`)).status).toBe(200);
  expect((await r.post("/api/attendance/bulk", register(running))).status).toBe(201);
  expect((await r.get("/api/attendance/daily/first-lessons")).body.data).toMatchObject({ enabled: true });

  // Started again: the register opens.
  await School.updateOne({ _id: stopped.s._id }, { $set: { attendanceStopped: false } });
  expect((await (await f.signIn(stopped.teacher)).post("/api/attendance/bulk", register(stopped))).status).toBe(201);
});

test("no attendance alarm goes to a school that stopped taking attendance", async () => {
  const stopped = await setUp({ attendanceStopped: true });
  const running = await setUp();
  // 08:36 in Cairo: ten minutes before the first period ends, register empty.
  at("2026-12-20T06:36:00.000Z");
  await sweepAttendanceReminders();
  expect(pushed.map((p) => p.to)).toEqual([running.teacher.pushToken]);
  expect(pushed.map((p) => p.to)).not.toContain(stopped.teacher.pushToken);
});

test("after the school's last owed week «آخر التطورات» asks for nothing; up to it, as before", async () => {
  // Week 14 is the week of Sunday 13/12/2026.
  const x = await setUp({ marksOwedUntil: new Date("2026-12-13T00:00:00.000Z") });
  const t = await f.signIn(x.teacher);

  const week14 = await t.get("/api/teacher/progress?date=2026-12-13");
  expect(week14.status).toBe(200);
  const owed14 = week14.body.classes[0].columns.filter((c) => c.entered);
  expect(owed14.length).toBeGreaterThan(0);
  expect(week14.body.status).toBe("none");

  const week15 = await t.get("/api/teacher/progress?date=2026-12-20");
  expect(week15.status).toBe(200);
  const [cls] = week15.body.classes;
  expect(cls.columns.every((c) => !c.applicable && !c.entered)).toBe(true);
  expect(cls.columns.map((c) => c.note)).toEqual(cls.columns.map(() => "الرصد خلص عند الأسبوع الرابع عشر"));
  expect(week15.body.status).toBe("complete");

  // The admin's report agrees: December asks for weeks 13 and 14 only, so
  // with those two recorded the month is complete.
  const pupils = [x.a, x.b].map((p) => String(p._id));
  for (const week of ["2026-12-06", "2026-12-13"]) {
    expect((await t.post("/api/weekly-evaluation/bulk", {
      classroomId: String(x.c._id), weekStart: week,
      gradesList: pupils.map((studentId) => ({ studentId, score: 8 })),
    })).status).toBe(200);
    expect((await t.post("/api/classwork-notebook/bulk", {
      classroomId: String(x.c._id), weekStart: week,
      gradesList: pupils.map((studentId) => ({ studentId, score: 4 })),
    })).status).toBe(200);
    expect((await t.post("/api/coursework/week/bulk", {
      classroomId: String(x.c._id), weekStart: week,
      list: pupils.map((studentId) => ({ studentId, homeworkScore: 5 })),
    })).status).toBe(200);
  }
  const admin = await f.user("admin", x.s);
  const month = await (await f.signIn(admin)).get("/api/analytics/grade-entry?period=month&date=2026-12-20");
  expect(month.status).toBe(200);
  expect(month.body.teachers[0].classes[0].status).toBe("complete");
  expect(month.body.summary).toMatchObject({ complete: 1, partial: 0, none: 0 });

  // A week the school leaves out of its reckoning (School.weeksNotOwed —
  // Al-Rahma's test weeks 6 and 12) asks for nothing; the week before it still
  // does, and a month counts its other weeks.
  await School.updateOne({ _id: x.s._id }, { $set: { weeksNotOwed: [new Date("2026-10-18T00:00:00.000Z"), new Date("2026-11-29T00:00:00.000Z")] } });
  const week12 = await t.get("/api/teacher/progress?date=2026-11-29");
  const cols12 = week12.body.classes[0].columns;
  expect(cols12.every((c) => !c.applicable && c.note === "الأسبوع ده مش داخل في الحسبة")).toBe(true);
  expect(week12.body.status).toBe("complete");
  const week11 = await t.get("/api/teacher/progress?date=2026-11-22");
  expect(week11.body.classes[0].columns.some((c) => c.entered)).toBe(true);

  // A school with no end keeps asking.
  const other = await setUp();
  const open = await (await f.signIn(other.teacher)).get("/api/teacher/progress?date=2026-12-20");
  expect(open.body.classes[0].columns.some((c) => c.entered)).toBe(true);
});
