const mongoose = require("mongoose");

// أعمال السنة of a «رصد مجمّع» subject (Subject.lumpMarks), typed once for
// the term out of 40 instead of being worked out from the weeks. It stands
// where a weekly subject's average of its months stands on the weekly40
// register (utils/term40.js): with the term's two tests (TermTest) it makes
// the subject's 70.
const termWorkSchema = new mongoose.Schema(
  {
    student: { type: mongoose.Schema.Types.ObjectId, ref: "Student", required: true },
    subject: { type: mongoose.Schema.Types.ObjectId, ref: "Subject", required: true },
    classroom: { type: mongoose.Schema.Types.ObjectId, ref: "Classroom", required: true },
    // Who has the subject in the class: the mark is theirs, as every other.
    teacher: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    school: { type: mongoose.Schema.Types.ObjectId, ref: "School", required: true },

    // "2026/2027", as on the classroom.
    academicYear: { type: String, required: true, trim: true },
    term: { type: Number, required: true, enum: [1, 2] },

    grade: { type: Number, required: true, min: 0, max: 40 },
    // «غ»: a 0 shown as غ; «م»: منقطع — a 0 that counts nowhere
    // (utils/absentMark.js).
    absent: { type: Boolean },
    withdrawn: { type: Boolean },
  },
  { timestamps: true },
);

termWorkSchema.index({ student: 1, subject: 1, academicYear: 1, term: 1 }, { unique: true });
termWorkSchema.index({ classroom: 1, subject: 1, academicYear: 1, term: 1 });

module.exports = mongoose.model("TermWork", termWorkSchema);
