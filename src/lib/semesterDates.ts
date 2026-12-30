export const SEASONS = ['spring', 'summer', 'fall'] as const;
type Season = typeof SEASONS[number];

// The picker selects a four-month block. Use reviewed campus dates where
// available so the catalog can be fetched before classmates become visible.
// https://www.sfu.ca/students/calendar/2027/spring/academic-dates/2027/
const sfuDates: Record<string, [string, string]> = {
  '2026-fall': ['2026-09-09', '2026-12-20'],
  '2027-spring': ['2027-01-05', '2027-04-26'],
  '2027-summer': ['2027-05-10', '2027-08-22'],
  '2027-fall': ['2027-09-08', '2027-12-20'],
};

export function semesterDates(university: string, year: number, season: Season) {
  const dates = university === 'sfu' ? sfuDates[year + '-' + season] : undefined;
  if (dates) return { starts_on: dates[0], ends_on: dates[1] };
  const month = SEASONS.indexOf(season) * 4;
  return {
    starts_on: new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10),
    ends_on: new Date(Date.UTC(year, month + 4, 0)).toISOString().slice(0, 10),
  };
}
