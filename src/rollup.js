// Rollup: one report from several boards, kept current.
// For each board it counts items, done, open, late (a due date before today and not done)
// and stuck, and adds up a numbers column if you choose one. The report shows in the
// dashboard, and can also be written to an item on a summary board, such as "Weekly rollup".
import { plain, dateOf, numberOf, writeValues } from './values.js';
import { InputError } from './store.js';
import { check as checkSchedule } from './schedule.js';

export const METRICS = { items: 'Items', done: 'Done', open: 'Open', late: 'Late', stuck: 'Stuck', total: 'Total' };
const labels = (list, fallback) => {
  const out = (Array.isArray(list) ? list : String(list ?? '').split(',')).map((s) => String(s).trim()).filter(Boolean);
  return out.length ? out : fallback;
};

/** The column that says when an item is due: one called Due or Deadline, or else the first date or timeline. */
function dueColumn(b) {
  const dates = b.columns.filter((c) => c.type === 'date' || c.type === 'timeline');
  return (dates.find((c) => /due|deadline|end/i.test(c.title)) ?? dates[0])?.id ?? '';
}

/** Checks a rule against its boards: boards is a map of id to board. */
export function checkRule(input, boards) {
  const sources = (input.sources ?? []).filter((s) => s && s.boardId).slice(0, 20);
  if (!sources.length) throw new InputError('Choose at least one board.');
  const r = {
    app: 'rollup',
    name: String(input.name ?? '').trim().slice(0, 80) || 'Rollup',
    sources: sources.map((s) => {
      const b = boards[String(s.boardId)];
      if (!b) throw new InputError(`There's no board ${s.boardId}, or the API token can't see it.`);
      const pick = (id, types, what) => {
        if (!id) return '';
        const c = b.columns.find((x) => x.id === id);
        if (!c || !types.includes(c.type)) throw new InputError(`${b.name} has no ${what} column with that id.`);
        return id;
      };
      return {
        boardId: b.id, boardName: b.name,
        status: s.status === undefined ? (b.columns.find((c) => c.type === 'status')?.id ?? '') : pick(s.status, ['status'], 'status'),
        date: s.date === undefined ? dueColumn(b) : pick(s.date, ['date', 'timeline'], 'date'),
        number: pick(s.number ?? '', ['numbers', 'formula'], 'numbers'),
      };
    }),
    doneLabels: labels(input.doneLabels, ['Done']),
    stuckLabels: labels(input.stuckLabels, ['Stuck']),
    schedule: input.schedule ? checkSchedule(input.schedule) : null,
    output: null,
  };
  const o = input.output;
  if (o && o.boardId) {
    const b = boards[String(o.boardId)];
    if (!b) throw new InputError('The summary board isn\'t there any more.');
    const columns = {};
    for (const [metric, id] of Object.entries(o.columns ?? {})) {
      if (!id || !METRICS[metric]) continue;
      const c = b.columns.find((x) => x.id === id);
      if (!c || !['numbers', 'text'].includes(c.type)) throw new InputError(`On ${b.name}, choose a numbers or text column for ${METRICS[metric]}.`);
      columns[metric] = id;
    }
    if (!Object.keys(columns).length) throw new InputError(`Choose which columns on ${b.name} get the numbers.`);
    r.output = { boardId: b.id, boardName: b.name, group: o.group || '', itemName: String(o.itemName ?? '').trim().slice(0, 200) || r.name, columns };
  }
  return r;
}

const isLabel = (text, list) => list.some((l) => l.toLowerCase() === text.toLowerCase());

/** Counts one board's items. */
export function countBoard(source, items, { today, doneLabels, stuckLabels }) {
  const out = { boardId: source.boardId, board: source.boardName, items: 0, done: 0, open: 0, late: 0, stuck: 0, total: source.number ? 0 : null, lateItems: [] };
  for (const it of items) {
    const cv = (id) => (it.column_values ?? []).find((c) => c.id === id);
    const status = source.status ? plain(cv(source.status)) : '';
    const done = status !== '' && isLabel(status, doneLabels);
    out.items++;
    if (done) out.done++; else out.open++;
    if (!done && status !== '' && isLabel(status, stuckLabels)) out.stuck++;
    if (!done && source.date) {
      const c = cv(source.date);
      // A timeline counts as late when it ends before today.
      let due = dateOf(c);
      if (c?.type === 'timeline') { const m = plain(c).match(/(\d{4}-\d{2}-\d{2})\s*$/); due = m ? m[1] : null; }
      if (due && due < today) { out.late++; if (out.lateItems.length < 25) out.lateItems.push({ name: it.name, due, status }); }
    }
    if (source.number) out.total += numberOf(cv(source.number)) ?? 0;
  }
  return out;
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Runs the report. Returns { result, message, changes }. */
export async function runRollup(monday, rule, { today }) {
  const boards = [];
  for (const s of rule.sources) {
    const items = await monday.items(s.boardId);
    boards.push(countBoard(s, items, { today, doneLabels: rule.doneLabels, stuckLabels: rule.stuckLabels }));
  }
  const sum = (k) => boards.reduce((a, b) => a + (b[k] ?? 0), 0);
  const totals = { items: sum('items'), done: sum('done'), open: sum('open'), late: sum('late'), stuck: sum('stuck'), total: boards.some((b) => b.total !== null) ? sum('total') : null };
  const result = { at: today, boards, totals };
  let message = `${plural(totals.items, 'item')} across ${plural(boards.length, 'board')}: ${totals.done} done, ${totals.late} late, ${totals.stuck} stuck.`;
  const changes = [];
  if (rule.output) {
    const o = rule.output;
    const board = await monday.board(o.boardId);
    const values = {};
    for (const [metric, id] of Object.entries(o.columns)) values[id] = totals[metric] === null ? '' : String(totals[metric]);
    const found = (await monday.findByName(o.boardId, o.itemName))[0];
    if (found) await monday.setValues(o.boardId, found.id, writeValues(board.columns, values));
    else await monday.createItem(o.boardId, { group: o.group, name: o.itemName, values: writeValues(board.columns, values) });
    changes.push({ item: o.itemName, column: Object.keys(o.columns).map((m) => METRICS[m]).join(', '), value: found ? 'updated' : 'added' });
    message += ` ${found ? 'Updated' : 'Added'} "${o.itemName}" on ${board.name}.`;
  }
  return { result, message, changes };
}
