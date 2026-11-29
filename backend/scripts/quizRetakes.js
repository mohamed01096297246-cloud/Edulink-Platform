// Practice tests can be taken more than once (2026-11-29): drops the old
// unique { quiz, student } index on quizattempts, which allowed one go only,
// and builds the new non-unique one. Safe to run again.
//   node scripts/quizRetakes.js          — shows the indexes, changes nothing
//   node scripts/quizRetakes.js --apply  — drops the unique index
require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });
const mongoose = require("mongoose");
const QuizAttempt = require("../src/models/QuizAttempt");

(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  console.log("database:", mongoose.connection.host, mongoose.connection.name);
  const coll = QuizAttempt.collection;
  const show = async (label) =>
    console.log(label, (await coll.indexes()).map((i) => `${i.name}${i.unique ? " (unique)" : ""}`).join(", "));
  await show("indexes:");
  console.log("attempts:", await coll.countDocuments());
  if (process.argv.includes("--apply")) {
    const old = (await coll.indexes()).find((i) => i.name === "quiz_1_student_1");
    if (old && old.unique) {
      await coll.dropIndex("quiz_1_student_1");
      console.log("dropped quiz_1_student_1 (unique)");
    }
    await QuizAttempt.createIndexes();
    await show("now:");
    console.log("attempts:", await coll.countDocuments());
  }
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
