// When scheduled runs are due, in your time zone.
// A schedule is one of:
//   { every: 'day', at: '09:00' }
//   { every: 'week', days: [5], at: '09:00' }      days: 0 Sunday ... 6 Saturday
//   { every: 'month', day: 1, at: '09:00' }        a day past the month's end runs on its last day
//   { every: 'hour', minute: 0 }
// with tz, an IANA time zone such as 'America/Toronto' (default UTC).
// Each run has a key, such as '2026-12-18 09:00'. A run is due when its time has come
// today and that key hasn't run yet. If Toolchest was off at the time, it runs when it's
// back on the same day (or the same hour, for hourly runs). It doesn't make up days it missed.

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const formatters = new Map();
function fmt(tz) {
  if (!formatters.has(tz)) formatters.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' }));
  return formatters.get(tz);
}

export function validZone(tz) {
  try { fmt(tz); return true; } catch { return false; }
}

/** The date and time on the wall clock in a time zone. */
export function local(ms, tz = 'UTC') {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}

/** The moment a wall-clock date and time happens in a time zone. */
export function at(date, time, tz = 'UTC') {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const l = local(guess, tz);
    const seen = Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute);
    guess += want - seen;
  }
  return guess;
}

export function check(s) {
  if (!s || typeof s !== 'object') throw new Error('Choose when it runs.');
  const tz = s.tz || 'UTC';
  if (!validZone(tz)) throw new Error(`"${tz}" isn't a time zone. Use one like America/Toronto or Europe/London.`);
  const time = s.at ?? '09:00';
  if (s.every !== 'hour' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Write the time as HH:MM, such as 09:00.');
  const out = { every: s.every, tz };
  if (s.every === 'hour') {
    const minute = Number(s.minute ?? 0);
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) throw new Error('Choose a minute from 0 to 59.');
    return { ...out, minute };
  }
  if (s.every === 'day') return { ...out, at: time };
  if (s.every === 'week') {
    const days = [...new Set((s.days ?? []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (!days.length) throw new Error('Choose at least one day of the week.');
    return { ...out, at: time, days };
  }
  if (s.every === 'month') {
    const day = Number(s.day ?? 1);
    if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error('Choose a day of the month from 1 to 31.');
    return { ...out, at: time, day };
  }
  throw new Error('Choose hourly, daily, weekly or monthly.');
}

const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n) => String(n).padStart(2, '0');

/** Whether the schedule runs on this local date. */
function runsOn(s, l) {
  if (s.every === 'day') return true;
  if (s.every === 'week') return s.days.includes(l.weekday);
  if (s.every === 'month') return l.day === Math.min(s.day, lastDay(l.year, l.month));
  return false;
}

/** The run that's due now, as { key, time }, or null. */
export function due(s, lastKey, now) {
  const tz = s.tz || 'UTC';
  const l = local(now, tz);
  if (s.every === 'hour') {
    if (l.minute < s.minute) return null;
    const key = `${l.date} ${pad(l.hour)}:${pad(s.minute)}`;
    return key === lastKey ? null : { key, time: at(l.date, `${pad(l.hour)}:${pad(s.minute)}`, tz) };
  }
  if (!runsOn(s, l)) return null;
  const time = at(l.date, s.at, tz);
  if (now < time) return null;
  const key = `${l.date} ${s.at}`;
  return key === lastKey ? null : { key, time };
}

/** When the schedule next runs after now, as a time in ms. */
export function next(s, now) {
  const tz = s.tz || 'UTC';
  if (s.every === 'hour') {
    const l = local(now, tz);
    let t = at(l.date, `${pad(l.hour)}:${pad(s.minute)}`, tz);
    while (t <= now) t += 3600e3;
    return t;
  }
  for (let i = 0; i < 400; i++) {
    const l = local(now + i * 86400e3, tz);
    if (!runsOn(s, l)) continue;
    const t = at(l.date, s.at, tz);
    if (t > now) return t;
  }
  return null;
}

/** "Every Friday at 09:00", "On day 1 of each month at 09:00". */
export function describe(s) {
  if (!s) return '';
  if (s.every === 'hour') return `Every hour at :${pad(s.minute)}`;
  if (s.every === 'day') return `Every day at ${s.at}`;
  if (s.every === 'week') {
    const d = s.days.length === 5 && [1, 2, 3, 4, 5].every((x) => s.days.includes(x)) ? 'weekday' : s.days.map((x) => DAYS[x]).join(', ');
    return `Every ${d} at ${s.at}`;
  }
  if (s.every === 'month') return `On day ${s.day} of each month at ${s.at}`;
  return '';
}

/** Today's date in a time zone, as YYYY-MM-DD. */
export const today = (now, tz = 'UTC') => local(now, tz).date;
