import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plain, writeValue, emailDomain, nameFromDomain, addDays, numberOf } from '../src/values.js';
import { check, due, next, at, describe } from '../src/schedule.js';
import { compute, checkRule } from '../src/autofill.js';
import { fill } from '../src/repeat.js';
import { countBoard } from '../src/rollup.js';
import { Monday, MondayError } from '../src/monday.js';

test('values are read as plain text and written in the shape each column needs', () => {
  assert.equal(plain({ type: 'email', text: 'Maya', value: '{"email":"maya@northwind.example","text":"Maya"}' }), 'maya@northwind.example');
  assert.equal(plain({ type: 'date', text: 'Dec 18', value: '{"date":"2026-12-18"}' }), '2026-12-18');
  assert.equal(plain({ type: 'status', text: 'Done', value: '{"index":1}' }), 'Done');
  assert.equal(numberOf({ type: 'numbers', text: '1,250', value: '"1250"' }), 1250);
  assert.deepEqual(writeValue('status', 'Done'), { label: 'Done' });
  assert.deepEqual(writeValue('date', '2026-12-18'), { date: '2026-12-18' });
  assert.equal(writeValue('numbers', '12'), '12');
  assert.throws(() => writeValue('date', 'Friday'), /isn't a date/);
  assert.throws(() => writeValue('people', 'Maya'), /can't write to people/);
  assert.equal(emailDomain('Maya@Northwind-Traders.example'), 'northwind-traders.example');
  assert.equal(nameFromDomain('northwind-traders.example'), 'Northwind Traders');
  assert.equal(addDays('2026-12-18', 3), '2026-12-21');
  assert.equal(addDays('2026-12-18', 3, { weekdays: true }), '2026-12-23');
  assert.equal(addDays('2026-12-21', -1, { weekdays: true }), '2026-12-18');
});

test('schedules run once, at the right local time, across a change of clocks', () => {
  const s = check({ every: 'week', days: [5], at: '09:00', tz: 'America/Toronto' });
  assert.equal(describe(s), 'Every Friday at 09:00');
  const nine = at('2026-12-18', '09:00', 'America/Toronto');
  assert.equal(new Date(nine).toISOString(), '2026-12-18T14:00:00.000Z');
  assert.equal(due(s, null, nine - 60e3), null);
  const d = due(s, null, nine + 60e3);
  assert.equal(d.key, '2026-12-18 09:00');
  assert.equal(due(s, d.key, nine + 3600e3), null);
  assert.equal(due(s, d.key, Date.parse('2026-12-19T15:00:00Z')), null);
  assert.equal(new Date(next(s, nine + 60e3)).toISOString(), '2026-12-25T14:00:00.000Z');
  // Summer time: 09:00 in Toronto is 13:00 UTC in July.
  assert.equal(new Date(at('2026-07-10', '09:00', 'America/Toronto')).toISOString(), '2026-07-10T13:00:00.000Z');
  const m = check({ every: 'month', day: 31, at: '08:00', tz: 'UTC' });
  assert.ok(due(m, null, Date.parse('2026-02-28T08:30:00Z')), 'day 31 runs on the last day of a short month');
  assert.throws(() => check({ every: 'week', days: [], at: '09:00' }), /at least one day/);
  assert.throws(() => check({ every: 'day', at: '9am' }), /HH:MM/);
  assert.throws(() => check({ every: 'day', at: '09:00', tz: 'Mars/Olympus' }), /time zone/);
});

const board = { id: '1', name: 'Client work', columns: [{ id: 'email', title: 'Contact', type: 'email' }, { id: 'text_client', title: 'Client', type: 'text' }, { id: 'status', title: 'Status', type: 'status' }, { id: 'date_due', title: 'Due', type: 'date' }, { id: 'person', title: 'Owner', type: 'people' }] };
const item = (vals, name = 'Spring launch brief') => ({ id: '9', name, created_at: '2026-12-18T10:00:00Z', column_values: board.columns.map((c) => ({ id: c.id, type: c.type, text: vals[c.id] ?? '', value: c.type === 'email' && vals[c.id] ? JSON.stringify({ email: vals[c.id], text: vals[c.id] }) : null })) });

test('Autofill works out the value, and leaves filled cells alone', () => {
  const company = checkRule({ how: 'company', source: 'email', target: 'text_client', map: [{ from: 'fableandco.example', to: 'Fable & Co' }] }, board);
  assert.deepEqual(compute(company, item({ email: 'maya@northwind.example' }), board.columns, { today: '2026-12-18' }), { value: 'Northwind' });
  assert.deepEqual(compute(company, item({ email: 'ana@fableandco.example' }), board.columns, { today: '2026-12-18' }), { value: 'Fable & Co' });
  assert.match(compute(company, item({ email: 'jo@gmail.com' }), board.columns, { today: '2026-12-18' }).skip, /personal email/);
  assert.match(compute(company, item({ email: 'maya@northwind.example', text_client: 'Northwind Traders' }), board.columns, { today: '2026-12-18' }).skip, /already filled/);
  const tpl = checkRule({ how: 'template', target: 'name', template: '{Client}: {Name}' }, board);
  assert.deepEqual(compute({ ...tpl, overwrite: true }, item({ text_client: 'Orbit Labs' }, 'Case study'), board.columns, { today: '2026-12-18' }), { value: 'Orbit Labs: Case study' });
  const due = checkRule({ how: 'date', source: 'created', target: 'date_due', days: 5, weekdays: true }, board);
  assert.deepEqual(compute(due, item({}), board.columns, { today: '2026-12-18' }), { value: '2026-12-25' });
  const look = checkRule({ how: 'lookup', source: 'status', target: 'text_client', map: [{ from: 'stuck', to: 'Needs Sam' }] }, board);
  assert.deepEqual(compute(look, item({ status: 'Stuck' }), board.columns, { today: '2026-12-18' }), { value: 'Needs Sam' });
  assert.throws(() => checkRule({ how: 'copy', source: 'email', target: 'person' }, board), /can't fill Owner/);
  assert.throws(() => checkRule({ how: 'copy', source: 'email', target: 'email' }, board), /another/);
  assert.throws(() => checkRule({ how: 'template', target: 'text_client', template: 'no columns' }, board), /curly/);
});

test('Repeat fills in the date words', () => {
  assert.equal(fill('Status report, {day} {short}', '2026-12-18'), 'Status report, Friday Dec 18');
  assert.equal(fill('Week {week} plan, due {date+7}', '2026-12-18'), 'Week 51 plan, due 2026-12-25');
  assert.equal(fill('{month} {year} invoices', '2026-12-31'), 'December 2026 invoices');
});

test('Rollup counts done, late and stuck', () => {
  const src = { boardId: '1', boardName: 'Client work', status: 'status', date: 'date_due', number: '' };
  const items = [item({ status: 'Done', date_due: '2026-12-01' }), item({ status: 'Stuck', date_due: '2026-12-10' }), item({ status: 'Working on it', date_due: '2026-12-30' }), item({})];
  for (const it of items) for (const c of it.column_values) if (c.type === 'date' && c.text) c.value = JSON.stringify({ date: c.text });
  const r = countBoard(src, items, { today: '2026-12-18', doneLabels: ['Done'], stuckLabels: ['Stuck'] });
  assert.deepEqual({ items: r.items, done: r.done, open: r.open, late: r.late, stuck: r.stuck }, { items: 4, done: 1, open: 3, late: 1, stuck: 1 });
});

test('the API client waits and tries again when monday.com asks it to slow down', async () => {
  const answers = [
    { status: 429, retryAfter: 2, body: null },
    { status: 200, body: { errors: [{ message: 'Complexity budget exhausted', extensions: { code: 'ComplexityException', retry_in_seconds: 3 } }] } },
    { status: 200, body: { data: { me: { id: 1, name: 'Bot', account: { name: 'Northwind Studio' } } } } },
  ];
  const waits = [];
  const m = new Monday({ transport: async () => answers.shift(), sleep: async (ms) => { waits.push(ms); } });
  assert.equal((await m.me()).account, 'Northwind Studio');
  assert.deepEqual(waits, [2000, 3000]);
  const bad = new Monday({ transport: async () => ({ status: 200, body: { errors: [{ message: 'Not Authenticated' }] } }), sleep: async () => {} });
  await assert.rejects(bad.me(), (e) => e instanceof MondayError && e.code === 'AUTH' && /API token/.test(e.message));
  const odd = new Monday({ transport: async () => ({ status: 200, body: { error_code: 'InvalidBoardIdException', error_message: 'Board not found' } }), sleep: async () => {} });
  await assert.rejects(odd.board('1'), /monday.com said: Board not found/);
});
