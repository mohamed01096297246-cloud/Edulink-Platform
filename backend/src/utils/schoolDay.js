const School = require("../models/School");

// The school's own calendar day, not the server's: lessons are timetabled
// against the school's weekday, terms and school months against its date,
// and the server runs in UTC. Shared by the student app and the parent's
// «مستوى أولادي».

const DAY_CODES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const schoolTimezone = async (schoolId) => {
  if (!schoolId) return "Africa/Cairo";
  const school = await School.findById(schoolId).select("timezone");
  return school?.timezone || "Africa/Cairo";
};

// { day: "sun".., startOfDay, endOfDay } — the day as midnight UTC of the
// school's date, the way records are dated.
const schoolToday = (timeZone, now = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  })
    .formatToParts(now)
    .reduce((acc, p) => ({ ...acc, [p.type]: p.value }), {});

  const startOfDay = new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`);
  return {
    day: DAY_CODES[new Date(startOfDay).getUTCDay()],
    startOfDay,
    endOfDay: new Date(startOfDay.getTime() + 24 * 3600 * 1000),
  };
};

module.exports = { DAY_CODES, schoolTimezone, schoolToday };
