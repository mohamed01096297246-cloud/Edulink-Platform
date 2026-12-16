const Subject = require("../models/Subject");
const TermWork = require("../models/TermWork");
const { SCHEMES, schemeForClassroom } = require("./gradebook");
const { isAbsent, isWithdrawn } = require("./absentMark");

// «رصد مجمّع» (Subject.lumpMarks) — Mohamed, 2026-12-16: «عايزك تسمح برصد
// مواد لا تضاف للمجموع كلها … تبقى الاختبار الاول والاختبار الثاني ودرجة
// اعمال السنة المجمعه اللي هي ب 40 … مش ارصد اسبوع ب اسبوع … لانه ف المواد
// دي لا يهمه الا المجموع واختبار الشهر».
//
// On the weekly40 register a lump subject has no weeks. Its term is three
// marks: the two tests (TermTest, 15 each) and أعمال السنة typed once out of
// 40 (TermWork) — 70, as any other subject's term. On the classic register
// the flag means nothing: the subject is marked as it always was.

// أعمال السنة out of what a weekly subject's month average is out of.
const WORK_MAX = SCHEMES.weekly40.weekTotal;

const WEEKLY_REFUSED =
  "المادة دي بتترصد مجمّعة: الاختبار الأول والاختبار التاني وأعمال السنة من 40 — مش أسبوع بأسبوع.";

// Whether `subject` (with lumpMarks and noMarks read) is marked by the term
// in a class on `scheme`.
const lumpIn = (subject, scheme) => Boolean(subject?.lumpMarks) && !subject?.noMarks && scheme === "weekly40";

// The same question from ids.
const isLump = async (subjectId, classroom) => {
  const subject = await Subject.findById(subjectId).select("lumpMarks noMarks").lean();
  if (!subject?.lumpMarks || subject.noMarks) return false;
  return (await schemeForClassroom(classroom)) === "weekly40";
};

// Each pupil's أعمال السنة for a class's lump subject and term:
// { [studentId]: { grade, absent, withdrawn } }. `grade` is what adds up —
// null when the pupil is «م».
const termWorkOf = async ({ classroom, subjectId, term, students }) => {
  const docs = await TermWork.find({
    classroom: classroom._id,
    subject: subjectId,
    academicYear: classroom.academicYear,
    term,
    ...(students ? { student: { $in: students } } : {}),
  })
    .select("student grade absent withdrawn updatedAt")
    .lean();
  const out = {};
  for (const d of docs) {
    const withdrawn = isWithdrawn(d.withdrawn, d.grade);
    out[String(d.student)] = {
      grade: withdrawn ? null : d.grade,
      absent: isAbsent(d.absent, d.grade),
      withdrawn,
      updatedAt: d.updatedAt,
    };
  }
  return out;
};

module.exports = { WORK_MAX, WEEKLY_REFUSED, lumpIn, isLump, termWorkOf };
