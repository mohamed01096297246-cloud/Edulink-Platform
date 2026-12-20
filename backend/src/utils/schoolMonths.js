// The school's month is four school weeks in a row, not a calendar month.
// The year's weeks are numbered from FIRST_WEEK_START (الأسبوع الأول) and
// the opening week carries no marks, so الشهر الأول is weeks 2–5
// (20/9 – 15/10/2026), الشهر الثاني weeks 6–9, and so on, four months a
// term. The second term counts its months afresh from its own first week,
// so the mid-year exams and holiday never fall inside a month.
//
// FIRST_WEEK_START and FIRST_MARKED_WEEK are the app's too
// (edulink-mobile src/utils/schoolWeeks.js): change both each September.
// TERM_2_FIRST_WEEK is the Sunday the second term's marking starts; confirm
// it with the schools each January.
const FIRST_WEEK_START = "2026-09-13";
const FIRST_MARKED_WEEK = 2;
const TERM_2_FIRST_WEEK = "2027-02-07";

// Weeks with no تقييم أسبوعي in any school (Mohamed, 2026-10-25: الأسبوع
// السادس) — by their Sunday. Such a week isn't asked for one or counted
// short for lacking it: the column is closed, a mark filed under it anyway
// is left out, and a month averages its weekly evaluation over its other
// weeks (utils/weekScores.monthAverage). Revisit each September.
const WEEKS_WITHOUT_WEEKLY_EVAL = ["2026-10-18"];

const WEEKS_PER_MONTH = 4;
const MONTHS_PER_TERM = 4;
const MONTH_COUNT = MONTHS_PER_TERM * 2;

const DAY = 24 * 60 * 60 * 1000;
const utc = (iso) => new Date(`${iso}T00:00:00.000Z`);
const addDays = (date, days) => new Date(date.getTime() + days * DAY);

const ORDINALS = ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن"];

const termOfMonth = (n) => (n <= MONTHS_PER_TERM ? 1 : 2);

// The Sunday each term's marking starts on.
const termFirstWeek = (term) =>
  term === 1 ? addDays(utc(FIRST_WEEK_START), 7 * (FIRST_MARKED_WEEK - 1)) : utc(TERM_2_FIRST_WEEK);

// Month n (1–8): its four weeks as their Sundays at UTC midnight, the date
// every mark files its week under, and the school days it covers, the
// first Sunday to the last Thursday.
const schoolMonth = (n) => {
  if (!Number.isInteger(n) || n < 1 || n > MONTH_COUNT) return null;
  const term = termOfMonth(n);
  const first = addDays(termFirstWeek(term), 7 * WEEKS_PER_MONTH * ((n - 1) % MONTHS_PER_TERM));
  const weekStarts = Array.from({ length: WEEKS_PER_MONTH }, (_, i) => addDays(first, 7 * i));
  return {
    month: n,
    term,
    label: `الشهر ${ORDINALS[n - 1]}`,
    weekStarts,
    from: first,
    to: addDays(weekStarts[WEEKS_PER_MONTH - 1], 4),
  };
};

// The Sunday of school week n (week 1 is FIRST_WEEK_START), as marks file it.
const weekNumberStart = (n) => addDays(utc(FIRST_WEEK_START), 7 * (n - 1));

const monthsOfTerm = (term) =>
  Array.from({ length: MONTHS_PER_TERM }, (_, i) => schoolMonth((term === 2 ? MONTHS_PER_TERM : 0) + i + 1));

// The whole term, for what is counted by day rather than by week (days
// absent, homework set): from the Saturday the term's first week opens on
// to the Friday before the second term, which runs to the end of August.
const termSpan = (term) => {
  const secondStarts = addDays(utc(TERM_2_FIRST_WEEK), -1);
  if (term === 2) {
    return { start: secondStarts, end: new Date(Date.UTC(secondStarts.getUTCFullYear(), 8, 1) - 1) };
  }
  return { start: addDays(utc(FIRST_WEEK_START), -1), end: new Date(secondStarts.getTime() - 1) };
};

const termOfDate = (date) => (new Date(date) >= termSpan(2).start ? 2 : 1);

// The Sunday of the Saturday–Friday week a day falls in, as
// weekScores.toWeekStart has it.
const weekStartOf = (date) => {
  const d = new Date(date);
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  return addDays(day, 1 - ((day.getUTCDay() + 1) % 7));
};

// Every month whose first week has begun by `today`, oldest first; the
// first month alone before marking starts.
const monthsBegun = (today = new Date()) => {
  const thisWeek = weekStartOf(today);
  const months = [];
  for (let n = 1; n <= MONTH_COUNT; n += 1) {
    const month = schoolMonth(n);
    if (month.from <= thisWeek) months.push(month);
  }
  return months.length ? months : [schoolMonth(1)];
};

const WEEK_ORDINALS = ["", "الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع"];
const WEEK_ORDINALS_COMPOUND = ["", "الحادي", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع"];
const WEEK_TENS = { 2: "العشرون", 3: "الثلاثون", 4: "الأربعون", 5: "الخمسون" };

// 1 → "الأول", 11 → "الحادي عشر", 23 → "الثالث والعشرون" — the names the
// teacher's app gives the weeks (edulink-mobile src/utils/schoolWeeks.js).
const weekOrdinal = (n) => {
  if (n < 10) return WEEK_ORDINALS[n];
  if (n === 10) return "العاشر";
  if (n < 20) return `${WEEK_ORDINALS_COMPOUND[n - 10]} عشر`;
  const tens = Math.floor(n / 10);
  const units = n % 10;
  if (!WEEK_TENS[tens]) return String(n);
  return units === 0 ? WEEK_TENS[tens] : `${WEEK_ORDINALS_COMPOUND[units]} و${WEEK_TENS[tens]}`;
};

// The school week a date falls in, 1 for FIRST_WEEK_START; null before it.
const weekNumberOf = (date) => {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const n = Math.round((weekStartOf(d) - utc(FIRST_WEEK_START)) / (7 * DAY)) + 1;
  return n >= 1 ? n : null;
};

// The weeks marks are recorded for, from the first marked week up to the
// one `today` falls in, newest first, numbered and named as the teacher's
// app numbers them (week 1 is FIRST_WEEK_START).
const markedWeeks = (today = new Date()) => {
  const first = termFirstWeek(1);
  const thisWeek = weekStartOf(today);
  const weeks = [];
  for (let start = first; start <= thisWeek; start = addDays(start, 7)) {
    const number = Math.round((start - utc(FIRST_WEEK_START)) / (7 * DAY)) + 1;
    weeks.push({
      weekStart: start,
      number,
      label: `الأسبوع ${weekOrdinal(number)}`,
      from: start,
      to: addDays(start, 4),
    });
  }
  return weeks.reverse();
};

const isoDay = (date) => {
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? "" : weekStartOf(d).toISOString().slice(0, 10);
};

// Whether the week a date falls in has a تقييم أسبوعي.
const hasWeeklyEval = (date) => !WEEKS_WITHOUT_WEEKLY_EVAL.includes(isoDay(date));

// The Sundays of those weeks, as dates — to leave them out of a query.
const weeksWithoutWeeklyEval = () => WEEKS_WITHOUT_WEEKLY_EVAL.map(utc);

// For an app that still offers calendar months: the school month that
// starts in that calendar month, or null.
const schoolMonthStartingIn = (month, year) => {
  for (let n = 1; n <= MONTH_COUNT; n += 1) {
    const { from } = schoolMonth(n);
    if (from.getUTCMonth() + 1 === month && from.getUTCFullYear() === year) return schoolMonth(n);
  }
  return null;
};

module.exports = {
  schoolMonth,
  monthsOfTerm,
  weekNumberStart,
  termSpan,
  termOfDate,
  monthsBegun,
  schoolMonthStartingIn,
  markedWeeks,
  weekStartOf,
  weekNumberOf,
  weekOrdinal,
  hasWeeklyEval,
  weeksWithoutWeeklyEval,
};
