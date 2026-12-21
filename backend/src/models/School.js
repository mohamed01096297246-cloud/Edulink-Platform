const mongoose = require("mongoose");

// The tenant boundary every other collection scopes itself to. `plan`
// exists purely as bookkeeping metadata (which commercial arrangement this
// school is under) — it has no effect on data isolation, which is enforced
// the same way regardless of plan.
const schoolSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "School name is required"],
      trim: true,
    },

    // Short unique handle for the school (used in admin tooling, exports,
    // support conversations — not shown to parents/teachers/students).
    code: {
      type: String,
      required: [true, "School code is required"],
      unique: true,
      trim: true,
      uppercase: true,
    },

    // Commercial arrangement — a school that bought the system outright vs.
    // one paying a recurring subscription. Purely informational today; a
    // future billing feature can key off this field without a schema change.
    plan: {
      type: String,
      enum: ["owned", "subscription"],
      default: "subscription",
    },

    active: {
      type: Boolean,
      default: true,
    },

    // Lesson times on Schedule are wall-clock strings ("10:00") with no zone
    // of their own, and the server runs in UTC — so anything that compares a
    // lesson time against "now" (the attendance window, the end-of-lesson
    // reminder) needs to know which clock the school reads. An IANA name
    // rather than a fixed offset, so daylight saving is followed on its own.
    timezone: {
      type: String,
      default: "Africa/Cairo",
      trim: true,
    },

    // Per-school module toggles — lets the platform owner match what a
    // school can use to their subscription tier without a code change.
    // Enforced server-side (see requireFeature in tenant.js), not just
    // hidden in the UI, so a disabled module is actually unreachable, not
    // just invisible.
    features: {
      fees: { type: Boolean, default: true },
      examAnalytics: { type: Boolean, default: true },
      staffAttendance: { type: Boolean, default: true },
      behavior: { type: Boolean, default: true },
      // The school's own admins record marks from the web panel, alongside
      // the teachers (controllers/adminMarksController.js). Off unless the
      // platform owner turns it on for the school.
      adminMarks: { type: Boolean, default: false },
      // «تقريري الشهري» of a month opens only once its test is entered in
      // every subject (controllers/studentAppController.js). Off unless
      // turned on for the school: Future on, Al-Rahma off.
      reportAfterTest: { type: Boolean, default: false },
      // «مستوى أولادي» as levels for a primary-stage child
      // (parentController.getParentDashboard levelsReport). Off unless turned
      // on for the school: the demo school only, until Mohamed approves it
      // for real parents (2026-12-05).
      parentLevels: { type: Boolean, default: false },
    },

    // The school's own shared inbox for parents' login credentials. Most
    // parents have no email, so registration defaults to this address and
    // the school relays the credentials by phone/WhatsApp. Each school reads
    // its own inbox — one school's parents' passwords must never land in
    // another's.
    parentInbox: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },

    // How each stage's coursework ("أعمال السنة") is marked — schools print
    // their own register forms and the system has to add up to the same
    // numbers as the paper. Unset means "classic" (see utils/gradebook.js):
    // the scheme every school had before this existed.
    gradebook: {
      kindergarten: { type: String, enum: ["classic", "weekly40"] },
      primary: { type: String, enum: ["classic", "weekly40"] },
      preparatory: { type: String, enum: ["classic", "weekly40"] },
      secondary: { type: String, enum: ["classic", "weekly40"] },
    },

    // From this week on (its Sunday), the classic مواظبة وسلوك mark is
    // entered by the teacher, week by week, and no longer worked out from
    // the attendance register. Weeks before it keep the marks they already
    // have. Unset means the mark still follows attendance (see
    // utils/weekScores.js).
    conductEnteredFrom: {
      type: Date,
      default: null,
    },

    // How the class register is kept.
    //   lesson — every lesson takes its own register (the default; the
    //            classic مواظبة mark is worked out from it, per subject).
    //   daily  — one register a day per class, taken in the first period;
    //            the class's later teachers may only add absentees, until
    //            the end of the school day, and nothing changes after it.
    //            An alarm goes to the first-period teacher before that
    //            period ends if it hasn't been taken (see
    //            utils/dailyAttendance.js).
    attendanceMode: {
      type: String,
      enum: ["lesson", "daily"],
      default: "lesson",
    },

    // The school has stopped taking attendance (Mohamed, 2026-12-21, Al-Rahma:
    // «وقف اخذ الغياب»). Teachers can neither take nor change a register, the
    // register screen says so, and no reminder or alarm goes out — the app
    // clears the alarms it set on the phone the next time it opens. Registers
    // already taken stay as they are, and the administration's own register
    // page still opens and saves. Set back to false to start again.
    attendanceStopped: {
      type: Boolean,
      default: false,
    },

    // The Sunday of the last week the teachers owe weekly marks for
    // (Mohamed, 2026-12-21, Al-Rahma: «وقف آخر التطورات عند الأسبوع 14»).
    // «آخر التطورات» and «رصد الدرجات» ask for nothing after it. Marks
    // themselves are untouched: a mark entered for a later week is still
    // saved and still counts. Unset means every week is owed.
    marksOwedUntil: {
      type: Date,
      default: null,
    },

    // Weeks (their Sundays) the school leaves out of its reckoning altogether
    // (Mohamed, 2026-12-21, Al-Rahma: the test weeks «6 و 12 اصلا مش
    // هايبقوا ف الحسبة»). «آخر التطورات» and «رصد الدرجات» ask for nothing
    // in them. Like marksOwedUntil, it changes no mark and no total.
    weeksNotOwed: {
      type: [Date],
      default: undefined,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("School", schoolSchema);
