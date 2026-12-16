const { schoolMonth, weekNumberStart, weekStartOf } = require("./schoolMonths");

// The months «تقريري الشهري» offers (utils/monthlyReport.js).
//
// On weekly40 a term has two tests, so a term has two report months: the
// months the tests close. The term's other school months have no test and
// no report — a month with no «اختبار الشهر» only muddled students and
// parents (Mohamed, 2026-12-17: «نخفي موضوع الاشهر اللي مفيهاش اختبار
// شهر»). The first term's two are named and spanned like Future's printed
// monthly certificate, «for now»: «أكتوبر» is weeks 2–5 with test 1,
// «نوفمبر» weeks 7–11 with test 2 (2026-12-16: «من 7 ل 11»). The second
// term's (months 5 and 6, tests 1 and 2) keep the school months until the
// schools say how they print them.
//
// A classic school keeps every school month (utils/schoolMonths.js): each
// has its own monthly test.
const TEST_MONTHS = [1, 2, 5, 6];
const NAMED = {
  1: { label: "أكتوبر", weeks: [2, 3, 4, 5] },
  2: { label: "نوفمبر", weeks: [7, 8, 9, 10, 11] },
};

const DAY = 24 * 60 * 60 * 1000;

// Report month n (the school month's number, as the app sends it) for a
// class on `scheme`, or null when that month has no report.
const reportMonth = (n, scheme) => {
  const month = schoolMonth(Number(n));
  if (!month || scheme !== "weekly40") return month;
  if (!TEST_MONTHS.includes(month.month)) return null;
  const named = NAMED[month.month];
  if (!named) return month;
  const weekStarts = named.weeks.map(weekNumberStart);
  return {
    ...month,
    label: named.label,
    weekStarts,
    from: weekStarts[0],
    to: new Date(weekStarts[weekStarts.length - 1].getTime() + 4 * DAY),
  };
};

// The report month before `month` in its term, if there is one.
const previousReportMonth = (month, scheme) => {
  for (let n = month.month - 1; n >= 1; n -= 1) {
    const m = reportMonth(n, scheme);
    if (m && m.term === month.term) return m;
    if (schoolMonth(n).term !== month.term) return null;
  }
  return null;
};

// Every report month whose first week has begun by `today`, oldest first;
// the first alone before marking starts.
const reportMonthsBegun = (today, scheme) => {
  const thisWeek = weekStartOf(today);
  const months = [];
  for (let n = 1; n <= 8; n += 1) {
    const m = reportMonth(n, scheme);
    if (m && m.from <= thisWeek) months.push(m);
  }
  return months.length ? months : [reportMonth(1, scheme)];
};

module.exports = { reportMonth, previousReportMonth, reportMonthsBegun };
