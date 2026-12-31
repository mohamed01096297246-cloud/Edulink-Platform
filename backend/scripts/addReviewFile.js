// Puts a revision file in «ملفات المراجعة» on the واجباتي page of every
// student in the grades named (models/ReviewFile.js). The file itself goes
// in frontend/public/booklets and is pushed first, so the link already works:
// this checks it before writing. A YouTube video/playlist link is accepted as
// it is (the app gives it a watch button). Run again with the same title (and the
// same classes), it updates that file in place instead of adding a second.
//
// --classes=A,G sends it to those classes of the grades only (ReviewFile.classrooms):
// a booklet printed once per teacher, «تحت إشراف» her, goes to the classes she teaches.
// The copies may share a title; each class still sees one.
//
//   node scripts/addReviewFile.js <school name part> <grade name part> <subject name | -> "<title>" <https url> ["<note>"] [--classes=A,G] [--dry] [--hide]
//   e.g. node scripts/addReviewFile.js فيوتشر "الاول الاعدادي" "لغة عربية" "مذكرة بوصلة: مراجعة اللغة العربية لاختبار نوفمبر" https://…/booklets/x.pdf "١٨ بطاقة"
require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });
const mongoose = require("mongoose");
const School = require("../src/models/School");
const Grade = require("../src/models/Grade");
const Subject = require("../src/models/Subject");
const ReviewFile = require("../src/models/ReviewFile");
const Classroom = require("../src/models/Classroom");

(async () => {
  const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
  const [schoolPart, gradePart, subjectName, title, url, note = ""] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!schoolPart || !gradePart || !subjectName || !title || !url) {
    console.log('usage: node scripts/addReviewFile.js <school> <grade> <subject|-> "<title>" <url> ["<note>"] [--dry] [--hide]');
    process.exit(1);
  }

  // A YouTube video or playlist is a page, not a file: the app shows it with
  // a watch button (mobile ReviewFiles.jsx). Anything else must be the file.
  const video = /^https:\/\/([a-z0-9-]+\.)*(youtube\.com|youtu\.be)\//i.test(url);
  const served = await fetch(url, { method: video ? "GET" : "HEAD" });
  const type = served.headers.get("content-type") || "";
  if (!served.ok || (!video && /text\/html/.test(type))) throw new Error(`the link doesn't serve the file yet: ${served.status} ${type}`);
  if (video) {
    const listId = new URL(url).searchParams.get("list");
    if (listId) {
      const oembed = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/playlist?list=${listId}`)}`);
      if (!oembed.ok) throw new Error(`YouTube doesn't know this playlist (private or deleted?): ${oembed.status}`);
      console.log("playlist:", (await oembed.json()).title);
    }
  }

  await mongoose.connect(process.env.MONGO_URI);
  console.log("database:", mongoose.connection.host, mongoose.connection.name);
  const school = await School.findOne({ name: new RegExp(schoolPart) }).select("name");
  if (!school) throw new Error(`no school matching ${schoolPart}`);
  let grades = (await Grade.find({ school: school._id }).select("name")).filter((g) => g.name.includes(gradePart));
  if (!grades.length) throw new Error(`no grade matching ${gradePart}`);
  let classrooms = [];
  const classesFlag = flags.find((a) => a.startsWith("--classes="));
  if (classesFlag) {
    const names = classesFlag.slice("--classes=".length).split(",").map((x) => x.trim()).filter(Boolean);
    const rooms = await Classroom.find({ grade: { $in: grades.map((g) => g._id) } }).select("name grade");
    for (const name of names) {
      const found = rooms.filter((r) => r.name === name);
      if (found.length !== 1) throw new Error(`class ${name}: ${found.length} classes with that name in these grades`);
      classrooms.push(found[0]);
    }
    classrooms.sort((a, b) => String(a._id).localeCompare(String(b._id)));
    grades = grades.filter((g) => classrooms.some((r) => String(r.grade) === String(g._id)));
  }
  const subject = subjectName === "-" ? null : await Subject.findOne({ school: school._id, name: subjectName }).select("name");
  if (subjectName !== "-" && !subject) throw new Error(`no subject named ${subjectName}`);

  console.log("school:", school.name);
  console.log("grades:", grades.map((g) => g.name).join(" | "));
  console.log("classes:", classrooms.length ? classrooms.map((r) => r.name).join(" ") : "(the whole grade)");
  console.log("subject:", subject ? subject.name : "(none)");
  console.log("file:", served.status, type, served.headers.get("content-length") || "");

  const doc = {
    school: school._id,
    grades: grades.map((g) => g._id),
    classrooms: classrooms.map((r) => r._id),
    subject: subject?._id || null,
    title,
    note,
    url,
    published: !flags.includes("--hide"),
  };
  await new ReviewFile(doc).validate();
  if (flags.includes("--dry")) {
    console.log("dry run: valid, nothing written");
  } else {
    // the same title for other classes is another teacher's copy, not this one
    const key = (ids) => (ids || []).map(String).sort().join(",");
    const existing = (await ReviewFile.find({ school: school._id, title })).find((x) => key(x.classrooms) === key(doc.classrooms));
    if (existing) {
      existing.set(doc);
      await existing.save();
      console.log("updated", String(existing._id), "published:", existing.published);
    } else {
      const made = await ReviewFile.create(doc);
      console.log("created", String(made._id), "published:", made.published);
    }
  }
  await mongoose.disconnect();
})().catch(async (e) => {
  console.error(e.message);
  await mongoose.disconnect();
  process.exit(1);
});
