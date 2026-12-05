const express = require("express");
const router = express.Router();

const {
  getParentDashboard,
  getStudentReport,
  getWeekEvaluation,
  getHomeworkWeek,
  getMonthlyTests,
  getPerformance,
} = require("../controllers/parentController");
const { protect, authorize, requireUserFeature } = require("../middleware/authMiddleware");

router.get("/dashboard", protect, authorize("parent"), getParentDashboard);
router.get(
  "/report/:studentId",
  protect,
  authorize("parent"),
  requireUserFeature("report"),
  getStudentReport
);
router.get(
  "/week-evaluation/:studentId",
  protect,
  authorize("parent"),
  requireUserFeature("report"),
  getWeekEvaluation
);
router.get(
  "/homework-week/:studentId",
  protect,
  authorize("parent"),
  requireUserFeature("homework"),
  getHomeworkWeek
);
router.get(
  "/monthly-tests/:studentId",
  protect,
  authorize("parent"),
  requireUserFeature("grades"),
  getMonthlyTests
);
// «مستوى أولادي» for a primary-stage child — the same switch as the page.
router.get(
  "/performance/:studentId",
  protect,
  authorize("parent"),
  requireUserFeature("report"),
  getPerformance
);

module.exports = router;