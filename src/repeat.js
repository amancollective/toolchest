// Repeat: adds the recurring item for you, such as "Friday status report" every Friday at 9.
// The name and the column values can use the run's date:
//   {date}     2026-12-18      {date+7}  seven days later (any number, + or -)
//   {day}      Friday          {month}   December     {year}  2026
//   {week}     the ISO week number, such as 51
//   {short}    Dec 18
// Repeat doesn't add the item if one with the same name is already on the board.
import { writeValues, addDays } from './values.js';
import { InputError } from './store.js';
import { check as checkSchedule, DAYS } from './schedule.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function isoWeek(date) {
  const d = new Date(`${date}T12:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d - firstThursday) / 86400e3 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
}

/** Fills the date words in a name or value. */
export function fill(text, date) {
  return String(text).replace(/\{(date|day|month|year|week|short)([+-]\d{1,4})?\}/gi, (_, word, plus) => {
    const day = plus ? addDays(date, Number(plus)) : date;
    const dd = new Date(`${day}T12:00:00Z`);
    switch (word.toLowerCase()) {
      case 'date': return day;
      case 'day': return DAYS[dd.getUTCDay()];
      case 'month': return MONTHS[dd.getUTCMonth()];
      case 'year': return String(dd.getUTCFullYear());
      case 'week': return String(isoWeek(day));
      case 'short': return `${MONTHS[dd.getUTCMonth()].slice(0, 3)} ${dd.getUTCDate()}`;
      default: return '';
    }
  }).trim();
}

export function checkRule(input, board) {
  const r = {
    app: 'repeat',
    name: String(input.name ?? '').trim().slice(0, 80),
    boardId: board.id, boardName: board.name,
    group: String(input.group ?? ''),
    itemName: String(input.itemName ?? '').trim().slice(0, 255),
    values: {},
    schedule: checkSchedule(input.schedule),
    skipIfExists: input.skipIfExists !== false,
  };
  if (!r.itemName) throw new InputError('Write the name of the item to add.');
  if (r.group && !board.groups.some((g) => g.id === r.group)) throw new InputError(`${board.name} has no group with that id.`);
  for (const [id, text] of Object.entries(input.values ?? {})) {
    if (text === '' || text === null || text === undefined) continue;
    if (!board.columns.some((c) => c.id === id)) throw new InputError(`${board.name} has no column with the id "${id}".`);
    r.values[id] = String(text).slice(0, 2000);
  }
  // Check the values can be written, using today's date for the date words.
  try { writeValues(board.columns, Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, fill(v, '2026-01-02')]))); } catch (e) { throw new InputError(e.message); }
  if (!r.name) r.name = `Add "${r.itemName}"`;
  return r;
}

/** Adds the item for the run on date. Returns { added, message, changes }. */
export async function runRepeat(monday, rule, { date }) {
  const name = fill(rule.itemName, date);
  if (rule.skipIfExists) {
    const there = await monday.findByName(rule.boardId, name);
    if (there.length) return { added: false, message: `"${name}" is already on ${rule.boardName}, so Repeat didn't add another.`, changes: [] };
  }
  const board = await monday.board(rule.boardId);
  const values = writeValues(board.columns, Object.fromEntries(Object.entries(rule.values).map(([k, v]) => [k, fill(v, date)])));
  const group = rule.group && board.groups.some((g) => g.id === rule.group) ? rule.group : null;
  const item = await monday.createItem(rule.boardId, { group, name, values });
  return { added: true, message: `Added "${name}" to ${board.name}.`, changes: [{ item: name, itemId: item.id, column: 'New item', value: board.name }] };
}
