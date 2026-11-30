const mongoose = require("mongoose");
const Notification = require("../models/Notification");
const Student = require("../models/Student");
const User = require("../models/User");

// The school's announcement log: the admin «الإشعارات» page and the latest
// five on the overview. Two kinds of rows are not announcements of their own.
//
// Automatic notices — a teacher's homework, grading, behaviour or board note,
// and a mark or absence recorded for a student — belong to the family's or
// the student's own feed. One grading session would otherwise bury every real
// announcement under a row per pupil.
const AUTO_TYPES = ["homework", "homeworkGrade", "behavior", "boardNote", "grade", "attendance"];

// A notice for students only has no shared document to live in (`target:
// "all"` reaches the parents too), so it is written once per student account:
// `target: "student"`, `type: "broadcast"`. The log shows each such send once,
// with how many students it reached. A send is the copies one sender wrote
// under one title on one day.
const STUDENT_COPY = { target: "student", type: "broadcast" };
const TIME_ZONE = "Africa/Cairo";

const dayOf = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(date);

const asId = (id) => (id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id)));

// Every copy that went out with `notice`, or null when it isn't a student copy.
exports.copiesSentWith = async (notice) => {
  if (notice.target !== STUDENT_COPY.target || notice.type !== STUDENT_COPY.type) return null;
  const day = dayOf(notice.createdAt);
  const near = await Notification.find({
    school: notice.school,
    ...STUDENT_COPY,
    createdBy: notice.createdBy,
    title: notice.title,
    createdAt: {
      $gte: new Date(notice.createdAt.getTime() - 36 * 3600 * 1000),
      $lte: new Date(notice.createdAt.getTime() + 36 * 3600 * 1000),
    },
  })
    .select("_id message createdAt")
    .lean();
  return near.filter((n) => dayOf(n.createdAt) === day);
};

// `filter` is the caller's school scope (utils/tenant scopeFilter). `limit`
// caps the merged list, newest first.
exports.schoolNoticeLog = async (filter, { limit = null } = {}) => {
  const school = filter.school;

  let shared = Notification.find({
    ...filter,
    type: { $nin: AUTO_TYPES },
    target: { $ne: STUDENT_COPY.target },
  })
    .sort({ createdAt: -1 })
    .populate("createdBy", "firstName lastName role")
    // So the log can say which classes a narrowed notice went to.
    .populate({ path: "classrooms", select: "name grade", populate: { path: "grade", select: "name" } });
  if (limit) shared = shared.limit(limit);

  const pipeline = [
    { $match: { school: asId(school), ...STUDENT_COPY } },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: {
          by: "$createdBy",
          title: "$title",
          day: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: TIME_ZONE } },
        },
        notice: { $first: "$$ROOT" },
        students: { $sum: 1 },
        wordings: { $addToSet: "$message" },
        studentIds: { $addToSet: "$student" },
      },
    },
    { $sort: { "notice.createdAt": -1 } },
  ];
  if (limit) pipeline.push({ $limit: limit });

  const [sharedRows, sends] = await Promise.all([shared.lean(), Notification.aggregate(pipeline)]);

  // Which grades each send reached, and who sent it.
  const studentIds = sends.flatMap((s) => s.studentIds).filter(Boolean);
  const senderIds = [...new Set(sends.map((s) => String(s.notice.createdBy)))];
  const [students, senders] = await Promise.all([
    Student.find({ _id: { $in: studentIds } }).select("grade").populate("grade", "name").lean(),
    User.find({ _id: { $in: senderIds } }).select("firstName lastName role").lean(),
  ]);
  const gradeOf = new Map(students.map((s) => [String(s._id), s.grade?.name || ""]));
  const senderOf = new Map(senders.map((u) => [String(u._id), u]));

  const sendRows = sends.map(({ notice, students: count, wordings, studentIds: ids }) => {
    const { readBy, user, student, ...rest } = notice;
    return {
      ...rest,
      createdBy: senderOf.get(String(notice.createdBy)) || null,
      classrooms: [],
      toStudents: {
        count,
        wordings: wordings.length,
        grades: [...new Set(ids.map((id) => gradeOf.get(String(id))).filter(Boolean))].sort((a, b) =>
          a.localeCompare(b, "ar"),
        ),
      },
    };
  });

  const merged = [...sharedRows, ...sendRows].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return limit ? merged.slice(0, limit) : merged;
};
