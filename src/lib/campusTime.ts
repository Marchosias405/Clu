// Picker dates represent a choice of calendar day, not an instant on the
// student's phone. Convert at the boundary to avoid timezone-dependent posts.
const calendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Vancouver', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
});

function parts(instant: number) {
  const result: Record<string, number> = {};
  for (const part of calendar.formatToParts(instant)) {
    if (part.type !== 'literal') result[part.type] = Number(part.value);
  }
  return result;
}

export function campusPickerDay(instant: number) {
  const { year, month, day } = parts(instant);
  return new Date(year, month - 1, day, 12);
}

export function campusEndOfDay(day: Date) {
  // Find the next Vancouver midnight with the runtime's timezone rules,
  // including days when the Pacific offset changes.
  const target = Date.UTC(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  let instant = target;
  for (let i = 0; i < 3; i++) {
    const p = parts(instant);
    const correction = target - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    if (!correction) return new Date(instant - 1);
    instant += correction;
  }
  throw new Error('Please choose a valid Vancouver deadline.');
}
