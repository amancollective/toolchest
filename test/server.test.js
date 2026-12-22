import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, cell } from './helpers.js';

const itemNamed = (b, name) => b.items.find((i) => i.name === name);

test('connects with an API token, and refuses a wrong one', async () => {
  const t = await start();
  try {
    const bad = await t.api('POST', '/api/connect', { token: 'x'.repeat(40) });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /API token/);
    const ok = await t.connect();
    assert.equal(ok.status, 200);
    assert.equal(ok.data.connected, true);
    assert.equal(ok.data.account.account, 'Northwind Studio');
    const boards = await t.api('GET', '/api/boards');
    assert.deepEqual(boards.data.boards.map((b) => b.name), ['Client work', 'Design requests', 'Hiring', 'Weekly summary']);
    const state = await t.api('GET', '/api/state');
    assert.equal(JSON.stringify(state.data).includes(t.sim.token), false, 'the token never goes back to the browser');
  } finally { await t.stop(); }
});

test('Autofill sets up a webhook and fills new items as they arrive', async () => {
  const t = await start();
  try {
    await t.connect();
    const add = await t.api('POST', '/api/rules', { app: 'autofill', boardId: t.boards.work.id, when: 'created', how: 'company', source: 'email', target: 'text_client', map: [{ from: 'fableandco.example', to: 'Fable & Co' }] });
    assert.equal(add.status, 201, JSON.stringify(add.data));
    const rule = add.data.rules[0];
    assert.equal(rule.mode, 'webhook');
    assert.equal(t.sim.webhooks.length, 1);
    assert.equal(t.sim.webhooks[0].event, 'create_item');
    assert.equal('hookKey' in rule, false, 'the webhook address stays on the server');

    const a = await t.sim.userCreates(t.boards.work.id, 'Holiday campaign', { email: { email: 'ana@fableandco.example', text: 'Ana' } });
    const b = await t.sim.userCreates(t.boards.work.id, 'Retainer renewal', { email: { email: 'kai@harbor-supply.example', text: 'Kai' } });
    const c = await t.sim.userCreates(t.boards.work.id, 'Freelancer intro', { email: { email: 'jo@gmail.com', text: 'Jo' } });
    await t.settle();
    assert.equal(cell(t.sim, a.id, 'text_client'), 'Fable & Co');
    assert.equal(cell(t.sim, b.id, 'text_client'), 'Harbor Supply');
    assert.equal(cell(t.sim, c.id, 'text_client'), '');
    const runs = (await t.api('GET', '/api/state')).data.runs;
    assert.equal(runs.filter((r) => r.outcome === 'changed').length, 2);
    assert.match(runs.find((r) => r.outcome === 'nothing').message, /personal email/);

    // The same event sent twice is only acted on once.
    const before = t.sim.calls.filter((x) => x === 'ToolchestSet').length;
    const key = t.tc.store.rules[0].hookKey;
    const ev = { event: { type: 'create_pulse', boardId: Number(t.boards.work.id), pulseId: Number(b.id), triggerUuid: 'same-one' } };
    for (let i = 0; i < 2; i++) await fetch(`${t.base}/hooks/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev) });
    await t.settle();
    assert.equal(t.sim.calls.filter((x) => x === 'ToolchestSet').length, before, 'already filled, so nothing to set');
    assert.equal((await t.api('GET', '/api/state')).data.runs.filter((r) => /already filled/.test(r.message)).length, 1);

    // An address Toolchest didn't make gets nothing.
    const wrong = await fetch(`${t.base}/hooks/${'a'.repeat(32)}`, { method: 'POST', body: '{}' });
    assert.equal(wrong.status, 404);

    // Run now fills the items that were there before the rule.
    const run = await t.api('POST', `/api/rules/${rule.id}/run`);
    assert.match(run.data.run.message, /^Filled 5 of 12 items\./);
    assert.equal(cell(t.sim, itemNamed(t.boards.work, 'Spring launch brief').id, 'text_client'), 'Northwind');

    // Turning it off removes the webhook; deleting the rule too.
    await t.api('POST', `/api/rules/${rule.id}/enabled`, { on: false });
    assert.equal(t.sim.webhooks.length, 0);
    await t.api('POST', `/api/rules/${rule.id}/enabled`, { on: true });
    assert.equal(t.sim.webhooks.length, 1);
    await t.api('DELETE', `/api/rules/${rule.id}`);
    assert.equal(t.sim.webhooks.length, 0);
    assert.equal((await t.api('GET', '/api/state')).data.rules.length, 0);
  } finally { await t.stop(); }
});

test('Autofill on a changed column fills from it, and doesn\'t set itself off', async () => {
  const t = await start();
  try {
    await t.connect();
    const add = await t.api('POST', '/api/rules', { app: 'autofill', boardId: t.boards.design.id, when: 'changed', how: 'lookup', source: 'dropdown_kind', target: 'text_designer', map: [{ from: 'Print', to: 'Leo' }, { from: 'Deck', to: 'Ana' }], overwrite: true });
    assert.equal(add.status, 201, JSON.stringify(add.data));
    assert.deepEqual(t.sim.webhooks[0].config, { columnId: 'dropdown_kind' });
    const it = itemNamed(t.boards.design, 'Event landing page');
    await t.sim.userChanges(it.id, 'dropdown_kind', { labels: ['Deck'] });
    await t.settle();
    assert.equal(cell(t.sim, it.id, 'text_designer'), 'Ana');
    await t.sim.userChanges(it.id, 'status', { label: 'Done' });
    await t.settle();
    const sets = t.sim.calls.filter((x) => x === 'ToolchestSet').length;
    assert.equal(sets, 1, 'other columns, and its own change, don\'t run it again');
  } finally { await t.stop(); }
});

test('without a public address, Autofill checks the board every 5 minutes', async () => {
  const t = await start({ webhooks: false });
  try {
    await t.connect();
    const add = await t.api('POST', '/api/rules', { app: 'autofill', boardId: t.boards.work.id, how: 'date', source: 'created', target: 'date_due', days: 5, weekdays: true });
    assert.equal(add.data.rules[0].mode, 'poll');
    assert.equal(t.sim.webhooks.length, 0);
    const it = t.sim.make(t.boards.work, 'Year-end report', {});
    await t.tc.tick();
    assert.equal(cell(t.sim, it.id, 'date_due'), '2026-12-25');
    const it2 = t.sim.make(t.boards.work, 'January plan', {});
    t.clock.t += 60e3;
    await t.tc.tick();
    assert.equal(cell(t.sim, it2.id, 'date_due'), '', 'not checked again within 5 minutes');
    t.clock.t += 5 * 60e3;
    await t.tc.tick();
    assert.equal(cell(t.sim, it2.id, 'date_due'), '2026-12-25');
  } finally { await t.stop(); }
});

test('Rollup counts across boards and keeps a summary item current', async () => {
  const t = await start();
  try {
    await t.connect();
    const add = await t.api('POST', '/api/rules', { app: 'rollup', name: 'Studio rollup', sources: [{ boardId: t.boards.work.id }, { boardId: t.boards.design.id }, { boardId: t.boards.hiring.id, date: 'date_next' }], output: { boardId: t.boards.summary.id, itemName: 'This week', columns: { items: 'numbers_items', done: 'numbers_done', late: 'numbers_late', stuck: 'numbers_stuck' } }, schedule: { every: 'week', days: [5], at: '09:00' } });
    assert.equal(add.status, 201, JSON.stringify(add.data));
    const rule = add.data.rules[0];
    assert.equal(rule.scheduleText, 'Every Friday at 09:00');
    const run = await t.api('POST', `/api/rules/${rule.id}/run`);
    assert.equal(run.data.run.outcome, 'changed', run.data.run.message);
    const result = run.data.rules[0].result;
    assert.deepEqual(result.boards.map((b) => [b.board, b.items, b.done, b.late, b.stuck]), [['Client work', 9, 3, 3, 1], ['Design requests', 6, 2, 2, 1], ['Hiring', 5, 1, 2, 1]]);
    const sum = itemNamed(t.boards.summary, 'This week');
    assert.equal(cell(t.sim, sum.id, 'numbers_items'), '20');
    assert.equal(cell(t.sim, sum.id, 'numbers_late'), '7');
    assert.equal(cell(t.sim, sum.id, 'numbers_done'), '6');
    await t.sim.userChanges(itemNamed(t.boards.work, 'Q3 pitch deck').id, 'status', { label: 'Done' });
    await t.api('POST', `/api/rules/${rule.id}/run`);
    assert.equal(t.boards.summary.items.length, 1, 'the same summary item is updated');
    assert.equal(cell(t.sim, sum.id, 'numbers_done'), '7');
    assert.equal(cell(t.sim, sum.id, 'numbers_late'), '6');
    const bad = await t.api('POST', '/api/rules', { app: 'rollup', sources: [{ boardId: t.boards.work.id, status: 'email' }] });
    assert.equal(bad.status, 400);
  } finally { await t.stop(); }
});

test('Repeat adds the item on schedule, once', async () => {
  // Friday 18 December 2026, 08:58 in Toronto.
  const t = await start({ at: '2026-12-18T13:58:00Z' });
  try {
    await t.connect();
    const add = await t.api('POST', '/api/rules', { app: 'repeat', boardId: t.boards.work.id, group: 'topics', itemName: 'Friday status report, {short}', values: { status: 'Not started', date_due: '{date}' }, schedule: { every: 'week', days: [5], at: '09:00' } });
    assert.equal(add.status, 201, JSON.stringify(add.data));
    assert.equal(add.data.rules[0].nextRun, '2026-12-18T14:00:00.000Z');
    await t.tc.tick();
    assert.equal(t.boards.work.items.length, 9);
    t.clock.t += 3 * 60e3;
    await t.tc.tick();
    const made = itemNamed(t.boards.work, 'Friday status report, Dec 18');
    assert.ok(made);
    assert.equal(cell(t.sim, made.id, 'status'), 'Not started');
    assert.equal(cell(t.sim, made.id, 'date_due'), '2026-12-18');
    t.clock.t += 3600e3;
    await t.tc.tick();
    assert.equal(t.boards.work.items.length, 10, 'once a run');
    // Run now on the same day finds it already there.
    const again = await t.api('POST', `/api/rules/${add.data.rules[0].id}/run`);
    assert.match(again.data.run.message, /already on Client work/);
    const bad = await t.api('POST', '/api/rules', { app: 'repeat', boardId: t.boards.work.id, itemName: 'x', values: { status: 'Done' }, schedule: { every: 'week', days: [], at: '09:00' } });
    assert.match(bad.data.error, /at least one day/);
  } finally { await t.stop(); }
});

test('monday.com errors show in the history in plain words', async () => {
  const t = await start();
  try {
    await t.connect();
    t.sim.make(t.boards.work, 'Holiday cards', { email: { email: 'ana@fableandco.example', text: 'Ana' } });
    const add = await t.api('POST', '/api/rules', { app: 'autofill', boardId: t.boards.work.id, how: 'copy', source: 'email', target: 'status' });
    assert.equal(add.status, 201);
    const run = await t.api('POST', `/api/rules/${add.data.rules[0].id}/run`);
    assert.equal(run.data.run.outcome, 'failed');
    assert.match(run.data.run.message, /status label doesn't exist/);
  } finally { await t.stop(); }
});

test('the dashboard needs the password away from this computer', async () => {
  const t = await start({ env: { TOOLCHEST_PASSWORD: 'correct horse battery' } });
  try {
    const no = await t.api('GET', '/api/state');
    assert.equal(no.status, 401);
    const wrong = await t.api('POST', '/api/login', { password: 'nope' });
    assert.equal(wrong.status, 401);
    const res = await fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Toolchest': '1' }, body: JSON.stringify({ password: 'correct horse battery' }) });
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const yes = await t.api('GET', '/api/state', null, { Cookie: cookie });
    assert.equal(yes.status, 200);
    const forged = await fetch(`${t.base}/api/rules`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' });
    assert.equal(forged.status, 403);
  } finally { await t.stop(); }
});
