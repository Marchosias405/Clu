"use strict";

// Reviewed SFU calendars, including the final examination period:
// https://www.sfu.ca/students/calendar/2026/fall.html
// https://www.sfu.ca/students/calendar/2027/spring.html
// https://www.sfu.ca/students/calendar/2027/spring/academic-dates/2027/
const TERMS = Object.freeze({
  "2026-fall": Object.freeze({ code: "2026-fall", year: 2026, season: "fall",
    display_name: "Fall 2026", starts: "2026-09-09", ends: "2026-12-20" }),
  "2027-spring": Object.freeze({ code: "2027-spring", year: 2027, season: "spring",
    display_name: "Spring 2027", starts: "2027-01-05", ends: "2027-04-26" }),
  "2027-summer": Object.freeze({ code: "2027-summer", year: 2027, season: "summer",
    display_name: "Summer 2027", starts: "2027-05-10", ends: "2027-08-22" }),
});

function validDate(value, year) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !value.startsWith(`${year}-`)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// CLI codes refer to reviewed calendars. The worker supplies the complete term
// from its lease. Neither an API response nor a snapshot can choose term dates.
function catalogTerm(value = "2027-spring") {
  if (typeof value === "string") {
    if (!Object.hasOwn(TERMS, value)) throw new Error("Supported catalog terms: 2026-fall, 2027-spring and 2027-summer.");
    return TERMS[value];
  }
  const { code, year, season, display_name, starts, ends } = value ?? {};
  if (!Number.isInteger(year) || year < 2000 || year > 2200 ||
      !["spring", "summer", "fall"].includes(season) || code !== `${year}-${season}` ||
      display_name !== `${season[0].toUpperCase()}${season.slice(1)} ${year}`) {
    throw new Error("Invalid SFU term identity.");
  }
  // Clu opened this one SFU term early. Keep the official CLI calendar above.
  const earlySpring = code === "2027-spring" && starts === "2026-12-28" && ends === TERMS[code].ends;
  if ((!earlySpring && !validDate(starts, year)) || !validDate(ends, year) || starts >= ends) {
    throw new Error("Invalid SFU term dates.");
  }
  return Object.freeze({ code, year, season, display_name, starts, ends });
}

module.exports = { TERMS, catalogTerm };
