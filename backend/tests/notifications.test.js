require("./helpers/setup");
const f = require("./helpers/factory");
const Schedule = require("../src/models/Schedule");

test("the notifications log names who sent each notice", async () => {
  const s = await f.school();
  const g = await f.grade(s);
  const c = await f.classroom(g);
  const sub = await f.subject(s, [g]);
  const admin = await f.user("admin", s, { firstName: "Mona", lastName: "Admin" });
  const teacher = await f.user("teacher", s, { firstName: "Sara", lastName: "Teacher", subjects: [sub._id], teachingGrades: [g._id] });
  await Schedule.create({ school: s._id, classroom: c._id, subject: sub._id, teacher: teacher._id, day: "sun", period: 1, startTime: "08:00", endTime: "08:45" });
  await f.student(c);

  const t = await f.signIn(teacher);
  expect((await t.post("/api/notifications", { title: "From teacher", message: "m", target: "all" })).status).toBe(201);
  const a = await f.signIn(admin);
  expect((await a.post("/api/notifications", { title: "From admin", message: "m", target: "all" })).status).toBe(201);

  const log = (await a.get("/api/notifications")).body;
  const byTitle = Object.fromEntries(log.map((n) => [n.title, n.createdBy]));
  expect(byTitle["From teacher"]).toMatchObject({ firstName: "Sara", lastName: "Teacher", role: "teacher" });
  expect(byTitle["From admin"]).toMatchObject({ firstName: "Mona", role: "admin" });
});

// A notice to students only is written once per student account. The log
// shows each send once — how many students, which grades — and leaves out the
// automatic per-student notices (a mark, an absence) like the other automatic
// ones. Deleting or editing the send acts on every copy, and on nothing else.
describe("notices sent to students one copy each", () => {
  const Notification = require("../src/models/Notification");

  const setup = async () => {
    const s = await f.school();
    const g1 = await f.grade(s, { name: "الصف الأول الإعدادي" });
    const g2 = await f.grade(s, { name: "الصف الثاني الإعدادي" });
    const c1 = await f.classroom(g1);
    const c2 = await f.classroom(g2);
    const admin = await f.user("admin", s);
    const pupils = [];
    for (const c of [c1, c1, c2]) {
      const { student } = await f.student(c);
      pupils.push({ student, account: await f.user("student", s, { studentProfile: student._id }) });
    }
    const copy = (p, extra = {}) => ({
      title: "مذكرة المراجعة",
      message: "نص واحد",
      target: "student",
      type: "broadcast",
      user: p.account._id,
      student: p.student._id,
      createdBy: admin._id,
      school: s._id,
      readBy: [],
      stages: [],
      classrooms: [],
      createdAt: new Date("2026-11-29T10:00:00Z"),
      updatedAt: new Date("2026-11-29T10:00:00Z"),
      ...extra,
    });
    // Today's send to all three, the same title a week earlier to one, a
    // send worded per grade, an automatic mark notice, and a school notice.
    await Notification.collection.insertMany([
      ...pupils.map((p) => copy(p)),
      copy(pupils[0], { createdAt: new Date("2026-11-22T10:00:00Z") }),
      ...pupils.map((p, i) =>
        copy(p, { title: "المقرر", message: i < 2 ? "أولى" : "تانية", createdAt: new Date("2026-11-23T10:00:00Z") }),
      ),
      copy(pupils[0], { type: "grade", title: "درجة جديدة", createdAt: new Date("2026-11-30T09:00:00Z") }),
    ]);
    await Notification.create({ title: "إعلان المدرسة", message: "m", target: "all", createdBy: admin._id, school: s._id });
    const a = await f.signIn(admin);
    return { s, admin, pupils, a };
  };

  test("the log shows each send once, with its students and grades", async () => {
    const { a } = await setup();
    const log = (await a.get("/api/notifications")).body;
    expect(log.map((n) => n.title)).toEqual(["إعلان المدرسة", "مذكرة المراجعة", "المقرر", "مذكرة المراجعة"]);
    expect(log[1].toStudents).toEqual({ count: 3, wordings: 1, grades: ["الصف الأول الإعدادي", "الصف الثاني الإعدادي"] });
    expect(log[2].toStudents).toMatchObject({ count: 3, wordings: 2 });
    expect(log[3].toStudents).toMatchObject({ count: 1, grades: ["الصف الأول الإعدادي"] });
    expect(log[0].toStudents).toBeUndefined();

    const overview = (await a.get("/api/admin/dashboard")).body.latestNotifications;
    expect(overview.map((n) => n.title)).toEqual(["إعلان المدرسة", "مذكرة المراجعة", "المقرر", "مذكرة المراجعة"]);
  });

  test("deleting a send takes it from every student, and only that send", async () => {
    const { a } = await setup();
    const log = (await a.get("/api/notifications")).body;
    const res = await a.del(`/api/notifications/${log[1]._id}`);
    expect(res.status).toBe(200);
    expect(await Notification.countDocuments({ title: "مذكرة المراجعة" })).toBe(1);
    expect(await Notification.countDocuments({ title: "المقرر" })).toBe(3);
    expect(await Notification.countDocuments({ type: "grade" })).toBe(1);
    expect(await Notification.countDocuments({ title: "إعلان المدرسة" })).toBe(1);
  });

  test("editing a send changes every copy; a send worded per grade can't be edited", async () => {
    const { a } = await setup();
    const log = (await a.get("/api/notifications")).body;
    const ok = await a.put(`/api/notifications/${log[1]._id}`, { title: "مذكرة المراجعة", message: "نص جديد" });
    expect(ok.status).toBe(200);
    expect(await Notification.countDocuments({ title: "مذكرة المراجعة", message: "نص جديد" })).toBe(3);
    expect(await Notification.countDocuments({ title: "مذكرة المراجعة", message: "نص واحد" })).toBe(1);

    const refused = await a.put(`/api/notifications/${log[2]._id}`, { title: "المقرر", message: "واحد" });
    expect(refused.status).toBe(400);
    expect(await Notification.distinct("message", { title: "المقرر" })).toEqual(expect.arrayContaining(["أولى", "تانية"]));
  });
});

// Tapping a notice in the parent app opens the page it came from, for the
// child it's about — so a class-wide notice (new homework) names the child.
test("a new-homework notice tells the parent which child it is about", async () => {
  const Notification = require("../src/models/Notification");
  const s = await f.school();
  const g = await f.grade(s);
  const c = await f.classroom(g);
  const sub = await f.subject(s, [g]);
  const teacher = await f.user("teacher", s, { subjects: [sub._id], teachingGrades: [g._id] });
  await Schedule.create({ school: s._id, classroom: c._id, subject: sub._id, teacher: teacher._id, day: "sun", period: 1, startTime: "08:00", endTime: "08:45" });
  const { student, parent } = await f.student(c);

  const created = await (await f.signIn(teacher)).post("/api/homework", { title: "ص 3", pageNumber: "3", grade: String(g._id), classroomId: String(c._id) });
  expect(created.status).toBe(201);

  // The notice is sent after the response, without holding it up.
  let notice = null;
  for (let i = 0; i < 50 && !notice; i += 1) {
    notice = await Notification.findOne({ parent: parent._id, type: "homework" });
    if (!notice) await new Promise((r) => setTimeout(r, 20));
  }
  expect(notice).toBeTruthy();

  const feed = (await (await f.signIn(parent)).get("/api/notifications/parent")).body;
  const item = feed.find((n) => n.type === "homework");
  expect(String(item.student)).toBe(String(student._id));
});
