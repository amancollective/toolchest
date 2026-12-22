// Made from src/ by scripts/build.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var mods = {};
mods.values = (function () {
// Column values, both ways.
// monday.com sends each column value as { id, type, text, value }: text is what the
// board shows, and value is JSON whose shape depends on the column type. Toolchest
// reads every value as plain text, and writes in the shape each type needs.

/** Column types Toolchest can write to, and how it writes them. */
const WRITABLE = {
  name: 'Item name',
  text: 'Text',
  long_text: 'Long text',
  status: 'Status',
  dropdown: 'Dropdown',
  date: 'Date',
  numbers: 'Numbers',
  email: 'Email',
  link: 'Link',
};

function parse(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
}

/** One column value as the plain text a person would read, or '' if it's empty. */
function plain(cv) {
  if (!cv) return '';
  const v = parse(cv.value);
  if (cv.type === 'email' && v && typeof v === 'object' && v.email) return String(v.email);
  if (cv.type === 'date' && v && typeof v === 'object' && v.date) return String(v.date);
  if (cv.type === 'link' && v && typeof v === 'object' && v.url) return String(v.url);
  if (cv.text !== null && cv.text !== undefined) return String(cv.text).trim();
  if (typeof v === 'string' || typeof v === 'number') return String(v).trim();
  return '';
}

/** A number from a column value, or null. */
function numberOf(cv) {
  const t = plain(cv).replace(/[\s,]/g, '').replace(/^[^0-9.-]+/, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** A YYYY-MM-DD date from a column value, or null. */
function dateOf(cv) {
  const t = plain(cv);
  const m = t.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

/**
 * The value to send for one column in change_multiple_column_values or create_item.
 * Throws if Toolchest can't write that type.
 */
function writeValue(type, text) {
  const s = String(text ?? '');
  switch (type) {
    case 'name':
    case 'text':
      return s;
    case 'long_text':
      return { text: s };
    case 'status':
      return s === '' ? { index: null } : { label: s };
    case 'dropdown':
      return s === '' ? { labels: [] } : { labels: s.split(',').map((x) => x.trim()).filter(Boolean) };
    case 'date': {
      if (s === '') return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`"${s}" isn't a date. Dates are written as YYYY-MM-DD.`);
      return { date: s };
    }
    case 'numbers': {
      if (s === '') return '';
      const n = Number(s.replace(/[\s,]/g, ''));
      if (!Number.isFinite(n)) throw new Error(`"${s}" isn't a number.`);
      return String(n);
    }
    case 'email':
      return s === '' ? null : { email: s, text: s };
    case 'link':
      return s === '' ? null : { url: s, text: s };
    default:
      throw new Error(`Toolchest can't write to ${type} columns yet. It can write to ${Object.values(WRITABLE).join(', ')}.`);
  }
}

/** Builds the column_values object for several columns: { columnId: text }. */
function writeValues(columns, values) {
  const out = {};
  for (const [id, text] of Object.entries(values)) {
    const col = id === 'name' ? { id: 'name', type: 'name' } : columns.find((c) => c.id === id);
    if (!col) throw new Error(`The board has no column with the id "${id}". It may have been deleted.`);
    out[id] = writeValue(col.type, text);
  }
  return out;
}

/** The domain of an email address, lower case, or ''. */
function emailDomain(email) {
  const m = String(email ?? '').trim().toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/);
  return m ? m[1] : '';
}

/** A company name from a domain: "northwind-traders.example" gives "Northwind Traders". */
function nameFromDomain(domain) {
  const first = String(domain).split('.')[0] || '';
  return first.split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** Email providers people use for themselves, where the domain says nothing about the company. */
const PERSONAL = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'yandex.com', 'zoho.com', 'mail.com', 'fastmail.com', 'hey.com'];

/** Adds days to a YYYY-MM-DD date, skipping Saturdays and Sundays if asked. */
function addDays(date, days, { weekdays = false } = {}) {
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`"${date}" isn't a date.`);
  let left = Math.trunc(Number(days) || 0);
  const step = left < 0 ? -1 : 1;
  if (!weekdays) d.setUTCDate(d.getUTCDate() + left);
  else {
    while (left !== 0) {
      d.setUTCDate(d.getUTCDate() + step);
      const w = d.getUTCDay();
      if (w !== 0 && w !== 6) left -= step;
    }
  }
  return d.toISOString().slice(0, 10);
}

return { WRITABLE, plain, numberOf, dateOf, writeValue, writeValues, emailDomain, nameFromDomain, PERSONAL, addDays };
})();
mods.schedule = (function () {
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

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const formatters = new Map();
function fmt(tz) {
  if (!formatters.has(tz)) formatters.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' }));
  return formatters.get(tz);
}

function validZone(tz) {
  try { fmt(tz); return true; } catch { return false; }
}

/** The date and time on the wall clock in a time zone. */
function local(ms, tz = 'UTC') {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}

/** The moment a wall-clock date and time happens in a time zone. */
function at(date, time, tz = 'UTC') {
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

function check(s) {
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
function due(s, lastKey, now) {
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
function next(s, now) {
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
function describe(s) {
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
const today = (now, tz = 'UTC') => local(now, tz).date;

return { DAYS, validZone, local, at, check, due, next, describe, today };
})();
mods.store = (function () {
// Your rules, their runs, and settings, kept in one JSON file (or in memory, for the demo).

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const MAX_RUNS = 500;
const MAX_SEEN = 2000;

function newId(prefix) {
  const a = new Uint8Array(9);
  globalThis.crypto.getRandomValues(a);
  return prefix + Array.from(a, (b) => (b % 36).toString(36)).join('');
}

/** A long random key, for webhook addresses. */
function newKey() {
  const a = new Uint8Array(24);
  globalThis.crypto.getRandomValues(a);
  let s = '';
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

class Store {
  constructor({ now = () => Date.now(), persist = null } = {}) {
    this.now = now;
    this.persist = persist;
    const saved = persist?.load() ?? null;
    this.data = { version: 1, settings: { tz: 'UTC', token: '' }, rules: [], runs: [], seen: [], ...(saved ?? {}) };
  }

  save() { this.persist?.save(this.data); }

  get settings() { return this.data.settings; }
  setSettings(patch) { Object.assign(this.data.settings, patch); this.save(); return this.data.settings; }

  get rules() { return this.data.rules; }
  rule(id) {
    const r = this.data.rules.find((x) => x.id === id);
    if (!r) throw new InputError('That rule isn\'t here any more.', 404);
    return r;
  }
  ruleByKey(key) { return this.data.rules.find((x) => x.hookKey && x.hookKey === key) ?? null; }

  addRule(rule) {
    const r = { id: newId(rule.app.slice(0, 1) + '_'), enabled: true, createdAt: new Date(this.now()).toISOString(), ...rule };
    this.data.rules.push(r);
    this.save();
    return r;
  }

  updateRule(id, patch) {
    const r = this.rule(id);
    Object.assign(r, patch, { updatedAt: new Date(this.now()).toISOString() });
    this.save();
    return r;
  }

  removeRule(id) {
    const r = this.rule(id);
    this.data.rules = this.data.rules.filter((x) => x.id !== id);
    this.save();
    return r;
  }

  /** Records what a run did. outcome: 'changed', 'nothing' or 'failed'. */
  logRun(rule, { outcome, message, changes = [], trigger = 'manual' }) {
    const run = { id: newId('r_'), rule: rule.id, app: rule.app, name: rule.name, at: new Date(this.now()).toISOString(), trigger, outcome, message, changes: changes.slice(0, 50), more: Math.max(0, changes.length - 50) };
    this.data.runs.unshift(run);
    if (this.data.runs.length > MAX_RUNS) this.data.runs.length = MAX_RUNS;
    const r = this.data.rules.find((x) => x.id === rule.id);
    if (r) { r.lastRun = run.at; r.lastOutcome = outcome; r.lastMessage = message; }
    this.save();
    return run;
  }

  runs(ruleId) { return ruleId ? this.data.runs.filter((r) => r.rule === ruleId) : this.data.runs; }

  /** True the first time an event id is seen. monday.com may send the same event again. */
  firstTime(id) {
    if (!id) return true;
    if (this.data.seen.includes(id)) return false;
    this.data.seen.push(id);
    if (this.data.seen.length > MAX_SEEN) this.data.seen.splice(0, this.data.seen.length - MAX_SEEN);
    this.save();
    return true;
  }
}

/** Keeps the store in toolchest.json in a folder. Writes are gathered for a second. */
async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'toolchest.json');
  let timer = null, latest = null;
  const flush = () => { if (!latest) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 }); fs.renameSync(tmp, file); latest = null; clearTimeout(timer); timer = null; };
  const store = new Store({ ...opts, persist: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    save: (d) => { latest = d; if (!timer) { timer = setTimeout(flush, 1000); timer.unref?.(); } },
  } });
  store.flush = flush;
  return store;
}

return { InputError, newKey, Store, fileStore };
})();
mods.monday = (function () {
// Talking to monday.com's GraphQL API.
// Every call goes through a transport: a function that takes { query, variables }
// and returns { status, retryAfter, body }. httpTransport() calls api.monday.com;
// the tests and the demo pass a pretend account from sim.js instead.

const API_URL = 'https://api.monday.com/v2';

class MondayError extends Error {
  constructor(message, { code, status, retryable = false } = {}) {
    super(message);
    this.name = 'MondayError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

/** The transport for the real API. apiVersion is sent as the API-Version header if you set one. */
function httpTransport({ token, url = API_URL, apiVersion, fetch: f = globalThis.fetch, timeoutMs = 30000 }) {
  return async (body) => {
    const headers = { 'Content-Type': 'application/json', Authorization: token };
    if (apiVersion) headers['API-Version'] = apiVersion;
    let res;
    try {
      res = await f(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new MondayError(`Couldn't reach monday.com (${e.name === 'TimeoutError' ? 'it took too long' : e.message}).`, { retryable: true });
    }
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, retryAfter: Number(res.headers.get('retry-after')) || null, body: json };
  };
}

const ITEM = 'id name created_at group { id } column_values { id type text value }';

/** Turns monday.com's answer into data, or a MondayError a person can act on. */
function readAnswer({ status, retryAfter, body }) {
  if (status === 429) return { retry: (retryAfter ?? 30) * 1000, error: new MondayError('monday.com asked Toolchest to slow down.', { status, code: 'RATE_LIMIT', retryable: true }) };
  if (status === 401 || status === 403) return { error: new MondayError('monday.com didn\'t accept the API token. Copy it again from your monday.com profile, under Developers.', { status, code: 'AUTH' }) };
  if (status >= 500) return { retry: 5000, error: new MondayError(`monday.com had a problem (${status}). Toolchest will try again.`, { status, retryable: true }) };
  if (!body || typeof body !== 'object') return { error: new MondayError(`monday.com sent an answer Toolchest couldn't read (${status}).`, { status }) };
  const errs = body.errors ?? (body.error_message ? [{ message: body.error_message, extensions: { code: body.error_code } }] : []);
  if (errs.length) {
    const first = errs[0] ?? {};
    const code = first.extensions?.code ?? body.error_code ?? '';
    const msg = String(first.message ?? 'monday.com refused the request.');
    if (/complexity/i.test(code) || /complexity budget/i.test(msg)) {
      const secs = Number(first.extensions?.retry_in_seconds ?? (msg.match(/(\d+)\s*seconds?/) ?? [])[1] ?? 20);
      return { retry: secs * 1000, error: new MondayError('Toolchest used up its monday.com API budget for the minute.', { code: 'COMPLEXITY', retryable: true }) };
    }
    if (/not authenticated|unauthorized/i.test(msg + code)) return { error: new MondayError('monday.com didn\'t accept the API token. Copy it again from your monday.com profile, under Developers.', { code: 'AUTH' }) };
    return { error: new MondayError(`monday.com said: ${msg}`, { code }) };
  }
  if (!body.data) return { error: new MondayError('monday.com sent no data.', { status }) };
  return { data: body.data };
}

class Monday {
  constructor({ transport, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 4 }) {
    if (!transport) throw new Error('Monday needs a transport.');
    this.transport = transport;
    this.sleep = sleep;
    this.tries = tries;
  }

  async call(query, variables = {}) {
    let last;
    for (let i = 0; i < this.tries; i++) {
      let answer;
      try { answer = readAnswer(await this.transport({ query, variables })); } catch (e) {
        if (!(e instanceof MondayError) || !e.retryable) throw e;
        answer = { retry: 3000 * (i + 1), error: e };
      }
      if (answer.data) return answer.data;
      last = answer.error;
      if (!answer.retry || i === this.tries - 1) break;
      await this.sleep(Math.min(answer.retry, 60000));
    }
    throw last;
  }

  async me() {
    const d = await this.call('query ToolchestMe { me { id name account { id name slug } } }');
    return { id: String(d.me.id), name: d.me.name, account: d.me.account?.name ?? '', slug: d.me.account?.slug ?? '' };
  }

  /** Your active boards, without subitem boards. */
  async boards() {
    const out = [];
    for (let page = 1; page <= 20; page++) {
      const d = await this.call('query ToolchestBoards($page: Int!) { boards(limit: 100, page: $page, state: active) { id name type workspace { name } } }', { page });
      const list = d.boards ?? [];
      for (const b of list) if (b.type !== 'sub_items_board') out.push({ id: String(b.id), name: b.name, workspace: b.workspace?.name ?? '' });
      if (list.length < 100) break;
    }
    return out;
  }

  async board(id) {
    const d = await this.call('query ToolchestBoard($ids: [ID!]) { boards(ids: $ids) { id name columns { id title type } groups { id title } } }', { ids: [String(id)] });
    const b = d.boards?.[0];
    if (!b) throw new MondayError(`There's no board ${id}, or the API token can't see it.`, { code: 'NOT_FOUND' });
    return { id: String(b.id), name: b.name, columns: b.columns.map((c) => ({ id: c.id, title: c.title, type: c.type })), groups: b.groups.map((g) => ({ id: g.id, title: g.title })) };
  }

  async item(id) {
    const d = await this.call(`query ToolchestItem($ids: [ID!]) { items(ids: $ids) { ${ITEM} board { id } } }`, { ids: [String(id)] });
    const it = d.items?.[0];
    return it ? { ...it, id: String(it.id), boardId: String(it.board?.id ?? '') } : null;
  }

  /** Every item on a board, a page of up to 500 at a time. Stops at max. */
  async items(boardId, { max = 10000 } = {}) {
    const d = await this.call(`query ToolchestItems($ids: [ID!], $limit: Int!) { boards(ids: $ids) { items_page(limit: $limit) { cursor items { ${ITEM} } } } }`, { ids: [String(boardId)], limit: 500 });
    let page = d.boards?.[0]?.items_page;
    if (!page) throw new MondayError(`There's no board ${boardId}, or the API token can't see it.`, { code: 'NOT_FOUND' });
    const out = [...page.items];
    while (page.cursor && out.length < max) {
      const more = await this.call(`query ToolchestMore($cursor: String!, $limit: Int!) { next_items_page(cursor: $cursor, limit: $limit) { cursor items { ${ITEM} } } }`, { cursor: page.cursor, limit: 500 });
      page = more.next_items_page;
      out.push(...page.items);
    }
    return out.slice(0, max).map((it) => ({ ...it, id: String(it.id) }));
  }

  /** Items on a board with exactly this name. */
  async findByName(boardId, name) {
    const d = await this.call(`query ToolchestFind($board: ID!, $names: [String]!) { items_page_by_column_values(board_id: $board, limit: 25, columns: [{ column_id: "name", column_values: $names }]) { items { ${ITEM} } } }`, { board: String(boardId), names: [name] });
    return (d.items_page_by_column_values?.items ?? []).filter((it) => it.name === name).map((it) => ({ ...it, id: String(it.id) }));
  }

  async setValues(boardId, itemId, values) {
    const d = await this.call('mutation ToolchestSet($board: ID!, $item: ID!, $values: JSON!) { change_multiple_column_values(board_id: $board, item_id: $item, column_values: $values) { id } }', { board: String(boardId), item: String(itemId), values: JSON.stringify(values) });
    return d.change_multiple_column_values;
  }

  async createItem(boardId, { group, name, values = {} }) {
    const d = await this.call('mutation ToolchestCreate($board: ID!, $group: String, $name: String!, $values: JSON) { create_item(board_id: $board, group_id: $group, item_name: $name, column_values: $values) { id name } }', { board: String(boardId), group: group || null, name, values: JSON.stringify(values) });
    return { id: String(d.create_item.id), name: d.create_item.name };
  }

  /** Asks monday.com to call url on an event. monday.com checks the address first, so the server must be running. */
  async createWebhook(boardId, url, event, config) {
    const d = await this.call('mutation ToolchestHook($board: ID!, $url: String!, $event: WebhookEventType!, $config: JSON) { create_webhook(board_id: $board, url: $url, event: $event, config: $config) { id board_id } }', { board: String(boardId), url, event, config: config ? JSON.stringify(config) : null });
    return { id: String(d.create_webhook.id) };
  }

  async deleteWebhook(id) {
    await this.call('mutation ToolchestUnhook($id: ID!) { delete_webhook(id: $id) { id } }', { id: String(id) });
  }
}

return { API_URL, MondayError, httpTransport, readAnswer, Monday };
})();
mods.autofill = (function () {
// Autofill: fill a column from the others, on every new item (or when a column changes).
// A rule says which board, when it runs, the column it reads, the column it fills, and how:
//   copy      the same value
//   domain    the domain of an email address ("maya@northwind.example" gives "northwind.example")
//   company   a name from that domain, or from your own list ("northwind.example" gives "Northwind")
//   lookup    your own list: "Design request" gives "Ana"
//   template  text made from other columns: "{Client}: {Name}"
//   date      a date some days after another date, or after the day the item was made
// Autofill fills empty cells only, unless the rule says to overwrite.
const { plain, dateOf, writeValues, emailDomain, nameFromDomain, PERSONAL, addDays, WRITABLE } = mods.values;
const { InputError } = mods.store;

const HOW = {
  copy: 'Copy the value',
  domain: 'Email domain',
  company: 'Company from email',
  lookup: 'Look it up in a list',
  template: 'Build text from columns',
  date: 'Date plus days',
};

const norm = (s) => String(s ?? '').trim().toLowerCase();
const lookUp = (map, key) => (map ?? []).find((m) => norm(m.from) === norm(key))?.to;

/** Checks a rule against its board, and returns the cleaned-up rule. */
function checkRule(input, board) {
  const r = {
    app: 'autofill',
    name: String(input.name ?? '').trim().slice(0, 80),
    boardId: board.id, boardName: board.name,
    when: input.when === 'changed' ? 'changed' : 'created',
    how: input.how,
    source: String(input.source ?? ''),
    target: String(input.target ?? ''),
    map: (input.map ?? []).map((m) => ({ from: String(m.from ?? '').trim(), to: String(m.to ?? '').trim() })).filter((m) => m.from).slice(0, 500),
    template: String(input.template ?? '').slice(0, 500),
    days: Math.trunc(Number(input.days) || 0),
    weekdays: Boolean(input.weekdays),
    overwrite: Boolean(input.overwrite),
    skipPersonal: input.skipPersonal !== false,
  };
  if (!HOW[r.how]) throw new InputError('Choose how Autofill fills the column.');
  const col = (id) => (id === 'name' ? { id: 'name', title: 'Name', type: 'name' } : board.columns.find((c) => c.id === id));
  const target = col(r.target);
  if (!target) throw new InputError('Choose the column to fill.');
  if (!WRITABLE[target.type]) throw new InputError(`Autofill can't fill ${target.title}, a ${target.type} column. It can fill ${Object.values(WRITABLE).join(', ')} columns.`);
  if (r.how === 'date' && target.type !== 'date') throw new InputError('To add days to a date, fill a date column.');
  if (r.how !== 'template') {
    if (r.how === 'date' && r.source === 'created') { /* the day the item was made */ } else {
      const source = col(r.source);
      if (!source) throw new InputError('Choose the column to read.');
      if (r.source === r.target) throw new InputError('Read from one column and fill another.');
      if (r.how === 'date' && source.type !== 'date') throw new InputError(`${source.title} isn't a date column.`);
    }
  } else if (!/\{[^}]+\}/.test(r.template)) throw new InputError('Write the text with at least one column in curly brackets, such as {Client}.');
  if (r.how === 'lookup' && !r.map.length) throw new InputError('Add at least one line to the list.');
  if (r.when === 'changed' && (r.how === 'template' || r.source === 'created')) throw new InputError('This kind of rule runs on new items.');
  if (Math.abs(r.days) > 3650) throw new InputError('Choose up to 3650 days.');
  if (!r.name) r.name = `${HOW[r.how]} into ${target.title}`;
  return r;
}

/** Works out what to put in the target column for one item: { value } or { skip: reason }. */
function compute(rule, item, columns, { today }) {
  const cv = (id) => (id === 'name' ? { id: 'name', type: 'name', text: item.name } : (item.column_values ?? []).find((c) => c.id === id));
  const titleOf = (id) => (id === 'name' ? 'Name' : columns.find((c) => c.id === id)?.title ?? id);
  const current = plain(cv(rule.target));
  if (current && !rule.overwrite) return { skip: `${titleOf(rule.target)} is already filled` };
  let value = '';
  const src = rule.how === 'template' || rule.source === 'created' ? '' : plain(cv(rule.source));
  switch (rule.how) {
    case 'copy':
      value = src;
      break;
    case 'domain':
    case 'company': {
      const domain = emailDomain(src);
      if (!src) return { skip: `${titleOf(rule.source)} is empty` };
      if (!domain) return { skip: `"${src}" isn't an email address` };
      const listed = lookUp(rule.map, domain);
      if (listed !== undefined) { value = listed; break; }
      if (rule.skipPersonal && PERSONAL.includes(domain)) return { skip: `${domain} is a personal email address` };
      value = rule.how === 'domain' ? domain : nameFromDomain(domain);
      break;
    }
    case 'lookup': {
      if (!src) return { skip: `${titleOf(rule.source)} is empty` };
      const found = lookUp(rule.map, src);
      if (found === undefined) return { skip: `"${src}" isn't in the list` };
      value = found;
      break;
    }
    case 'template': {
      let used = 0;
      value = rule.template.replace(/\{([^}]+)\}/g, (_, key) => {
        const k = norm(key);
        if (k === 'today') return today;
        const col = k === 'name' ? { id: 'name' } : columns.find((c) => norm(c.title) === k || c.id === key.trim());
        const v = col ? plain(cv(col.id)) : '';
        if (v) used++;
        return v;
      }).replace(/\s{2,}/g, ' ').trim();
      if (!used) return { skip: 'the columns in the text are empty' };
      break;
    }
    case 'date': {
      const base = rule.source === 'created' ? (item.created_at ? String(item.created_at).slice(0, 10) : today) : dateOf(cv(rule.source));
      if (!base) return { skip: `${titleOf(rule.source)} is empty` };
      value = addDays(base, rule.days, { weekdays: rule.weekdays });
      break;
    }
    default:
      return { skip: 'the rule is broken' };
  }
  if (value === '') return { skip: `${titleOf(rule.source)} is empty` };
  if (value === current) return { skip: `${titleOf(rule.target)} already says that` };
  return { value };
}

/** Fills one item. Returns { changed, message }. */
async function fillItem(monday, rule, itemId, { today, board }) {
  const item = await monday.item(itemId);
  if (!item) return { changed: [], message: `Item ${itemId} is gone.` };
  board = board ?? await monday.board(rule.boardId);
  const r = compute(rule, item, board.columns, { today });
  if (r.skip) return { changed: [], message: `Left "${item.name}" alone: ${r.skip}.` };
  await monday.setValues(rule.boardId, item.id, writeValues(board.columns, { [rule.target]: r.value }));
  const title = rule.target === 'name' ? 'Name' : board.columns.find((c) => c.id === rule.target)?.title;
  return { changed: [{ item: item.name, itemId: item.id, column: title, value: r.value }], message: `Set ${title} to "${r.value}" on "${item.name}".` };
}

/** Fills every item on the board that the rule applies to, such as items made before the rule. */
async function fillBoard(monday, rule, { today, max = 500 }) {
  const board = await monday.board(rule.boardId);
  const items = await monday.items(rule.boardId);
  const changed = [], skipped = {};
  let failed = 0, firstError = '';
  for (const item of items) {
    const r = compute(rule, item, board.columns, { today });
    if (r.skip) { const why = r.skip.replace(/"[^"]*"/g, '…'); skipped[why] = (skipped[why] ?? 0) + 1; continue; }
    if (changed.length >= max) { skipped['over the limit for one run'] = (skipped['over the limit for one run'] ?? 0) + 1; continue; }
    try {
      await monday.setValues(rule.boardId, item.id, writeValues(board.columns, { [rule.target]: r.value }));
      changed.push({ item: item.name, itemId: item.id, column: rule.target === 'name' ? 'Name' : board.columns.find((c) => c.id === rule.target)?.title, value: r.value });
    } catch (e) {
      failed++;
      firstError ||= e.message;
      if (e.code === 'AUTH' || e.code === 'COMPLEXITY') break;
    }
  }
  const parts = [`Filled ${changed.length} of ${items.length} item${items.length === 1 ? '' : 's'}.`];
  const skips = Object.entries(skipped).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([why, n]) => `${n} left alone because ${why}`);
  if (skips.length) parts.push(skips.join('; ') + '.');
  if (failed) parts.push(`${failed} failed: ${firstError}`);
  return { changed, failed, message: parts.join(' ') };
}

/** The webhook Autofill needs on the board. */
function webhookFor(rule) {
  if (rule.when === 'changed') return { event: 'change_specific_column_value', config: { columnId: rule.source } };
  return { event: 'create_item', config: null };
}

/** Whether a webhook event is one this rule acts on, and the item it's about. */
function eventItem(rule, event) {
  if (!event || String(event.boardId) !== String(rule.boardId)) return null;
  if (rule.when === 'created' && event.type === 'create_pulse') return String(event.pulseId);
  if (rule.when === 'changed' && event.type === 'update_column_value' && event.columnId === rule.source) return String(event.pulseId);
  return null;
}

return { HOW, checkRule, compute, fillItem, fillBoard, webhookFor, eventItem };
})();
mods.rollup = (function () {
// Rollup: one report from several boards, kept current.
// For each board it counts items, done, open, late (a due date before today and not done)
// and stuck, and adds up a numbers column if you choose one. The report shows in the
// dashboard, and can also be written to an item on a summary board, such as "Weekly rollup".
const { plain, dateOf, numberOf, writeValues } = mods.values;
const { InputError } = mods.store;
const { check: checkSchedule } = mods.schedule;

const METRICS = { items: 'Items', done: 'Done', open: 'Open', late: 'Late', stuck: 'Stuck', total: 'Total' };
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
function checkRule(input, boards) {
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
function countBoard(source, items, { today, doneLabels, stuckLabels }) {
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
async function runRollup(monday, rule, { today }) {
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

return { METRICS, checkRule, countBoard, runRollup };
})();
mods.repeat = (function () {
// Repeat: adds the recurring item for you, such as "Friday status report" every Friday at 9.
// The name and the column values can use the run's date:
//   {date}     2026-12-18      {date+7}  seven days later (any number, + or -)
//   {day}      Friday          {month}   December     {year}  2026
//   {week}     the ISO week number, such as 51
//   {short}    Dec 18
// Repeat doesn't add the item if one with the same name is already on the board.
const { writeValues, addDays } = mods.values;
const { InputError } = mods.store;
const { check: checkSchedule, DAYS } = mods.schedule;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function isoWeek(date) {
  const d = new Date(`${date}T12:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d - firstThursday) / 86400e3 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
}

/** Fills the date words in a name or value. */
function fill(text, date) {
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

function checkRule(input, board) {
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
async function runRepeat(monday, rule, { date }) {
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

return { fill, checkRule, runRepeat };
})();
mods.api = (function () {
// Toolchest itself: your rules, the webhooks they need, scheduled runs, and the
// dashboard's JSON routes. The server and the demo both use this.
const { InputError } = mods.store;
const { newKey } = mods.store;
const autofill = mods.autofill;
const rollup = mods.rollup;
const repeat = mods.repeat;
const { due, next, describe, today: todayIn, check: checkSchedule, validZone } = mods.schedule;

const APPS = { autofill: 'Autofill', rollup: 'Rollup', repeat: 'Repeat' };
const POLL_MS = 5 * 60e3;

class Toolchest {
  /**
   * store       a Store
   * makeMonday  (token) => Monday
   * envToken    a token from the environment, which wins over one saved in the dashboard
   * publicUrl   the https address monday.com can reach this server at, for webhooks
   */
  constructor({ store, makeMonday, envToken = '', publicUrl = '', now = () => Date.now(), log = () => {} }) {
    Object.assign(this, { store, makeMonday, envToken, publicUrl: publicUrl.replace(/\/+$/, ''), now, log });
    this.monday = null;
    this.account = store.settings.account ?? null;
    this.cache = new Map();
    this.running = new Set();
    const token = envToken || store.settings.token;
    if (token) this.monday = makeMonday(token);
  }

  get tz() { return this.store.settings.tz || 'UTC'; }
  today() { return todayIn(this.now(), this.tz); }
  need() { if (!this.monday) throw new InputError('Connect your monday.com account first.', 409); return this.monday; }
  webhooksOn() { return /^https?:\/\//.test(this.publicUrl); }

  async connect(token) {
    token = String(token ?? '').trim();
    if (this.envToken) throw new InputError('The token is set with MONDAY_TOKEN on the server. Change it there.');
    if (token.length < 20) throw new InputError('Paste the whole API token. It\'s in monday.com under your profile picture, then Developers, then My access tokens.');
    const monday = this.makeMonday(token);
    let me;
    try { me = await monday.me(); } catch (e) { throw new InputError(e.message); }
    this.monday = monday;
    this.account = me;
    this.cache.clear();
    this.store.setSettings({ token, account: me });
    return me;
  }

  async checkConnection() {
    if (!this.monday) return null;
    this.account = await this.monday.me();
    this.store.setSettings({ account: this.account });
    return this.account;
  }

  disconnect() {
    if (this.envToken) throw new InputError('The token is set with MONDAY_TOKEN on the server. Remove it there.');
    this.monday = null;
    this.account = null;
    this.store.setSettings({ token: '', account: null });
  }

  async boards() { return this.cached('boards', () => this.need().boards()); }
  async board(id) { return this.cached(`board:${id}`, () => this.need().board(id)); }
  async cached(key, make) {
    const hit = this.cache.get(key);
    if (hit && hit.until > this.now()) return hit.value;
    const value = await make();
    this.cache.set(key, { value, until: this.now() + 60e3 });
    return value;
  }

  async checked(input) {
    try { return await this.check(input); } catch (e) {
      // A rule that doesn't add up is the person's to fix, so say what's wrong.
      if (e instanceof InputError || e.name === 'MondayError') throw e;
      if (e instanceof Error && !(e instanceof TypeError) && !(e instanceof ReferenceError)) throw new InputError(e.message);
      throw e;
    }
  }

  async check(input) {
    const app = input.app;
    if (input.schedule && !input.schedule.tz) input = { ...input, schedule: { ...input.schedule, tz: this.tz } };
    if (app === 'autofill') return autofill.checkRule(input, await this.board(input.boardId));
    if (app === 'repeat') return repeat.checkRule(input, await this.board(input.boardId));
    if (app === 'rollup') {
      const ids = new Set([...(input.sources ?? []).map((s) => String(s.boardId)), ...(input.output?.boardId ? [String(input.output.boardId)] : [])]);
      const boards = {};
      for (const id of ids) if (id && id !== 'undefined') boards[id] = await this.board(id);
      return rollup.checkRule(input, boards);
    }
    throw new InputError('Choose Autofill, Rollup or Repeat.');
  }

  async addRule(input) {
    this.need();
    const rule = this.store.addRule(await this.checked(input));
    if (rule.app === 'autofill') await this.hookUp(rule);
    return this.store.rule(rule.id);
  }

  async updateRule(id, input) {
    const old = this.store.rule(id);
    const next = await this.checked({ ...input, app: old.app });
    if (old.app === 'autofill') await this.unhook(old);
    this.store.updateRule(id, next);
    const rule = this.store.rule(id);
    if (rule.app === 'autofill' && rule.enabled) await this.hookUp(rule);
    return rule;
  }

  async setEnabled(id, on) {
    const rule = this.store.rule(id);
    this.store.updateRule(id, { enabled: Boolean(on) });
    if (rule.app === 'autofill') { if (on) await this.hookUp(rule); else await this.unhook(rule); }
    return rule;
  }

  async removeRule(id) {
    const rule = this.store.rule(id);
    if (rule.app === 'autofill') await this.unhook(rule);
    this.store.removeRule(id);
  }

  /** Asks monday.com to call Toolchest when the rule should run. Without a public address, Toolchest checks the board every 5 minutes instead. */
  async hookUp(rule) {
    if (!this.webhooksOn()) { this.store.updateRule(rule.id, { mode: 'poll', hookNote: 'Toolchest has no public address, so it checks the board every 5 minutes.' }); return; }
    const key = newKey();
    this.store.updateRule(rule.id, { hookKey: key });
    const { event, config } = autofill.webhookFor(rule);
    try {
      const hook = await this.need().createWebhook(rule.boardId, `${this.publicUrl}/hooks/${key}`, event, config);
      this.store.updateRule(rule.id, { mode: 'webhook', webhookId: hook.id, hookNote: '' });
    } catch (e) {
      this.store.updateRule(rule.id, { mode: 'poll', hookKey: null, webhookId: null, hookNote: `monday.com couldn't reach Toolchest at ${this.publicUrl}, so it checks the board every 5 minutes instead. ${e.message}` });
    }
  }

  async unhook(rule) {
    if (rule.webhookId && this.monday) {
      try { await this.monday.deleteWebhook(rule.webhookId); } catch (e) { this.log(`Couldn't remove webhook ${rule.webhookId}: ${e.message}`); }
    }
    try { this.store.updateRule(rule.id, { webhookId: null, hookKey: null, mode: null }); } catch { /* removed */ }
  }

  /** Runs a rule now: Autofill goes over the whole board. */
  async run(id, trigger = 'manual', { key } = {}) {
    const rule = this.store.rule(id);
    const monday = this.need();
    if (this.running.has(id)) return { outcome: 'nothing', message: 'It\'s already running.' };
    this.running.add(id);
    try {
      let r;
      if (rule.app === 'autofill') r = await autofill.fillBoard(monday, rule, { today: this.today() });
      else if (rule.app === 'rollup') {
        r = await rollup.runRollup(monday, rule, { today: this.today() });
        this.store.updateRule(id, { result: r.result });
      } else {
        const date = key ? key.slice(0, 10) : this.today();
        r = await repeat.runRepeat(monday, rule, { date });
      }
      const changes = r.changes ?? r.changed ?? [];
      const outcome = r.failed ? 'failed' : changes.length ? 'changed' : 'nothing';
      return this.store.logRun(rule, { outcome, message: r.message, changes, trigger });
    } catch (e) {
      return this.store.logRun(rule, { outcome: 'failed', message: e.message, trigger });
    } finally {
      this.running.delete(id);
    }
  }

  /**
   * A webhook from monday.com. Returns the JSON to answer with. The work happens after
   * the answer, so monday.com isn't kept waiting; finished is a promise for it.
   */
  hook(key, body) {
    const rule = this.store.ruleByKey(key);
    if (!rule) throw new InputError('There\'s nothing at that address.', 404);
    if (body && typeof body.challenge === 'string') return { reply: { challenge: body.challenge } };
    const event = body?.event;
    if (!rule.enabled || !event) return { reply: { ok: true } };
    const itemId = autofill.eventItem(rule, event);
    if (!itemId || !this.store.firstTime(event.triggerUuid)) return { reply: { ok: true } };
    const finished = (async () => {
      try {
        const r = await autofill.fillItem(this.need(), rule, itemId, { today: this.today(), board: await this.board(rule.boardId) });
        return this.store.logRun(rule, { outcome: r.changed.length ? 'changed' : 'nothing', message: r.message, changes: r.changed, trigger: 'webhook' });
      } catch (e) {
        return this.store.logRun(rule, { outcome: 'failed', message: e.message, trigger: 'webhook' });
      }
    })();
    return { reply: { ok: true }, finished };
  }

  /** Called every 30 seconds: scheduled runs that are due, and boards checked every 5 minutes. */
  async tick() {
    if (!this.monday) return [];
    const done = [];
    const now = this.now();
    for (const rule of [...this.store.rules]) {
      if (!rule.enabled) continue;
      if (rule.schedule) {
        const d = due(rule.schedule, rule.lastKey, now);
        if (!d) continue;
        this.store.updateRule(rule.id, { lastKey: d.key });
        done.push(await this.run(rule.id, 'schedule', { key: d.key }));
      } else if (rule.app === 'autofill' && rule.mode !== 'webhook') {
        if (rule.lastPoll && now - Date.parse(rule.lastPoll) < POLL_MS) continue;
        this.store.updateRule(rule.id, { lastPoll: new Date(now).toISOString() });
        const run = await this.run(rule.id, 'check');
        done.push(run);
        // Quiet checks that changed nothing aren't kept, so the history stays readable.
        if (run.outcome === 'nothing') this.store.data.runs = this.store.data.runs.filter((x) => x.id !== run.id);
      }
    }
    return done;
  }

  setTimeZone(tz) {
    if (!validZone(tz)) throw new InputError(`"${tz}" isn't a time zone. Use one like America/Toronto or Europe/London.`);
    this.store.setSettings({ tz });
    for (const r of this.store.rules) if (r.schedule) this.store.updateRule(r.id, { schedule: checkSchedule({ ...r.schedule, tz }) });
  }

  state() {
    const now = this.now();
    return {
      connected: Boolean(this.monday),
      account: this.account,
      tokenFrom: this.envToken ? 'env' : this.store.settings.token ? 'dashboard' : null,
      tz: this.tz,
      today: this.today(),
      webhooks: this.webhooksOn(),
      publicUrl: this.publicUrl,
      rules: this.store.rules.map((r) => {
        const { hookKey, ...rest } = r;
        return { ...rest, when: r.app === 'autofill' ? r.when : undefined, scheduleText: describe(r.schedule), nextRun: r.schedule && r.enabled ? new Date(next(r.schedule, now)).toISOString() : null };
      }),
      runs: this.store.runs().slice(0, 100),
    };
  }
}

/** The dashboard's routes. Returns { status, data } or null if the route isn't one of these. */
async function dashboard(tc, method, route, body) {
  let m;
  try {
    if (route === '/api/state' && method === 'GET') return { status: 200, data: tc.state() };
    if (route === '/api/connect' && method === 'POST') { const me = await tc.connect(body.token); return { status: 200, data: { ...tc.state(), message: `Connected to ${me.account} as ${me.name}.` } }; }
    if (route === '/api/connect' && method === 'DELETE') { tc.disconnect(); return { status: 200, data: tc.state() }; }
    if (route === '/api/settings' && method === 'POST') { if (body.tz) tc.setTimeZone(String(body.tz)); return { status: 200, data: tc.state() }; }
    if (route === '/api/boards' && method === 'GET') return { status: 200, data: { boards: await tc.boards() } };
    if ((m = route.match(/^\/api\/boards\/(\d+)$/)) && method === 'GET') return { status: 200, data: { board: await tc.board(m[1]) } };
    if (route === '/api/rules' && method === 'POST') { const r = await tc.addRule(body); return { status: 201, data: { ...tc.state(), rule: r.id } }; }
    if ((m = route.match(/^\/api\/rules\/([a-z]_[a-z0-9]+)$/))) {
      if (method === 'POST') { await tc.updateRule(m[1], body); return { status: 200, data: tc.state() }; }
      if (method === 'DELETE') { await tc.removeRule(m[1]); return { status: 200, data: tc.state() }; }
    }
    if ((m = route.match(/^\/api\/rules\/([a-z]_[a-z0-9]+)\/(run|enabled)$/)) && method === 'POST') {
      if (m[2] === 'enabled') { await tc.setEnabled(m[1], body.on); return { status: 200, data: tc.state() }; }
      const run = await tc.run(m[1]);
      return { status: 200, data: { ...tc.state(), run } };
    }
  } catch (e) {
    if (e instanceof InputError) return { status: e.status, data: { error: e.message } };
    if (e.name === 'MondayError') return { status: 502, data: { error: e.message } };
    throw e;
  }
  return null;
}

return { APPS, Toolchest, dashboard };
})();
mods.sim = (function () {
// A pretend monday.com account, for the tests and the demo.
// It answers the same GraphQL operations Toolchest sends, keeps boards and items in
// memory, checks webhook addresses with a challenge, and sends webhook events when items
// are made or changed. It's modelled on monday.com's API documentation, not a copy of it.

const json = (v) => JSON.stringify(v);

class SimMonday {
  constructor({ deliver = async () => null, now = () => Date.now(), user = { id: '41000001', name: 'Toolchest bot' }, account = { id: '9000', name: 'Northwind Studio', slug: 'northwind' } } = {}) {
    Object.assign(this, { deliver, now, user, account });
    this.boards = [];
    this.webhooks = [];
    this.pending = new Set();
    this.calls = [];
    this.failures = [];
    this.nextId = 1000;
    this.token = 'sim-token-0123456789abcdefghij';
  }

  id() { return String(this.nextId++); }

  addBoard({ name, columns, groups = [{ id: 'topics', title: 'Main table' }], type = 'board' }) {
    const b = { id: String(5000000000 + this.boards.length * 1111), name, type, columns: columns.map((c) => ({ labels: [], ...c })), groups, items: [] };
    this.boards.push(b);
    return b;
  }

  boardOf(id) { return this.boards.find((b) => b.id === String(id)); }
  itemOf(id) { for (const b of this.boards) { const it = b.items.find((x) => x.id === String(id)); if (it) return { board: b, item: it }; } return null; }

  /** Applies one written value to an item, the way monday.com would. Returns the change or throws. */
  apply(board, item, colId, v) {
    if (colId === 'name') { const prev = item.name; item.name = String(v); return { col: { id: 'name', title: 'Name', type: 'name' }, prev, now: item.name }; }
    const col = board.columns.find((c) => c.id === colId);
    if (!col) throw new Error(`This column ID doesn't exist for the board: ${colId}`);
    const prev = item.values[colId] ?? { text: '', value: null };
    let text = '', value = null;
    const o = typeof v === 'string' ? null : v;
    switch (col.type) {
      case 'text': text = String(v); value = json(text); break;
      case 'long_text': text = String(o?.text ?? v); value = json({ text }); break;
      case 'numbers': text = String(v); value = json(text); break;
      case 'status': {
        const label = o ? o.label : String(v);
        if (o && o.index === null) break;
        if (!col.labels.includes(label)) throw new Error(`This status label doesn't exist, possible statuses are: ${col.labels.join(', ')}`);
        text = label; value = json({ index: col.labels.indexOf(label) });
        break;
      }
      case 'dropdown': { const labels = o?.labels ?? [String(v)]; text = labels.join(', '); value = json({ ids: labels.map((l) => col.labels.indexOf(l)) }); break; }
      case 'date': { if (v === null) break; const date = o?.date ?? String(v); if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('invalid date'); text = date; value = json({ date }); break; }
      case 'email': { if (v === null) break; const email = o?.email ?? String(v); text = email; value = json({ email, text: o?.text ?? email }); break; }
      case 'link': { if (v === null) break; const url = o?.url ?? String(v); text = url; value = json({ url, text: o?.text ?? url }); break; }
      default: throw new Error(`Column type ${col.type} isn't supported by this pretend account.`);
    }
    item.values[colId] = { text, value };
    return { col, prev, now: item.values[colId] };
  }

  /** Items as the API returns them. */
  out(board, it) {
    return {
      id: it.id, name: it.name, created_at: it.createdAt, group: { id: it.group }, board: { id: board.id },
      column_values: board.columns.map((c) => ({ id: c.id, type: c.type, text: it.values[c.id]?.text ?? (c.type === 'people' ? '' : ''), value: it.values[c.id]?.value ?? null })),
    };
  }

  /** Someone makes an item in monday.com. values are { columnId: written value }. */
  async userCreates(boardId, name, values = {}, { group, by = { id: '41000002' } } = {}) {
    const b = this.boardOf(boardId);
    const it = this.make(b, name, values, group);
    this.fire(b, 'create_item', { userId: Number(by.id), pulseId: Number(it.id), pulseName: it.name, groupId: it.group, groupName: b.groups.find((g) => g.id === it.group)?.title, groupColor: '#579bfc', isTopGroup: it.group === b.groups[0].id, columnValues: {}, type: 'create_pulse' });
    return it;
  }

  /** Someone changes a column in monday.com. */
  async userChanges(itemId, colId, v, { by = { id: '41000002' } } = {}) {
    const { board, item } = this.itemOf(itemId);
    const ch = this.apply(board, item, colId, v);
    this.changed(board, item, ch, by);
  }

  make(b, name, values, group) {
    const it = { id: this.id(), name, group: group && b.groups.some((g) => g.id === group) ? group : b.groups[0].id, createdAt: new Date(this.now()).toISOString(), values: {} };
    for (const [k, v] of Object.entries(values)) this.apply(b, it, k, v);
    b.items.push(it);
    return it;
  }

  changed(board, item, ch, by) {
    if (ch.col.id === 'name') return;
    const parse = (v) => { try { return v ? JSON.parse(v) : null; } catch { return v; } };
    this.fire(board, 'change_column_value', { userId: Number(by.id), groupId: item.group, pulseId: Number(item.id), pulseName: item.name, columnId: ch.col.id, columnType: ch.col.type, columnTitle: ch.col.title, value: parse(ch.now.value), previousValue: parse(ch.prev.value), changedAt: this.now() / 1000, isTopGroup: true, type: 'update_column_value' }, ch.col.id);
  }

  fire(board, kind, event, columnId) {
    for (const h of this.webhooks) {
      if (h.boardId !== board.id) continue;
      const match = h.event === kind || (kind === 'change_column_value' && h.event === 'change_specific_column_value' && h.config?.columnId === columnId);
      if (!match) continue;
      const body = { event: { app: 'monday', originalTriggerUuid: null, boardId: Number(board.id), triggerTime: new Date(this.now()).toISOString(), subscriptionId: Number(h.id), triggerUuid: `t-${this.id()}`, ...event } };
      const p = Promise.resolve().then(() => this.deliver(h.url, body)).catch(() => null);
      this.pending.add(p);
      p.finally(() => this.pending.delete(p));
    }
  }

  /** Waits for webhook deliveries in flight. */
  async settle() { while (this.pending.size) await Promise.all([...this.pending]); }

  /** The transport Toolchest's Monday client uses: answers like api.monday.com. */
  transport() {
    return async ({ query, variables = {} }) => {
      const op = (String(query).match(/^\s*(?:query|mutation)\s+(\w+)/) ?? [])[1];
      this.calls.push(op);
      if (this.failures.length) { const f = this.failures.shift(); return { status: f.status ?? 200, retryAfter: f.retryAfter ?? 1, body: f.body ?? null }; }
      try { return { status: 200, body: { data: await this.answer(op, variables) } }; } catch (e) { return { status: 200, body: { errors: [{ message: e.message, extensions: { code: e.code ?? 'InvalidArgumentException' } }] } }; }
    };
  }

  async answer(op, v) {
    const boardOr = (id) => { const b = this.boardOf(id); if (!b) throw new Error(`Board ${id} wasn't found`); return b; };
    switch (op) {
      case 'ToolchestMe': return { me: { id: this.user.id, name: this.user.name, account: this.account } };
      case 'ToolchestBoards': return { boards: this.boards.slice((v.page - 1) * 100, v.page * 100).map((b) => ({ id: b.id, name: b.name, type: b.type, workspace: { name: 'Main workspace' } })) };
      case 'ToolchestBoard': return { boards: v.ids.map((id) => this.boardOf(id)).filter(Boolean).map((b) => ({ id: b.id, name: b.name, columns: b.columns.map((c) => ({ id: c.id, title: c.title, type: c.type })), groups: b.groups })) };
      case 'ToolchestItem': return { items: v.ids.map((id) => this.itemOf(id)).filter(Boolean).map(({ board, item }) => this.out(board, item)) };
      case 'ToolchestItems': return { boards: v.ids.map((id) => this.boardOf(id)).filter(Boolean).map((b) => ({ items_page: this.page(b, 0, v.limit) })) };
      case 'ToolchestMore': { const [id, from] = atob(v.cursor).split(':'); return { next_items_page: this.page(boardOr(id), Number(from), v.limit) }; }
      case 'ToolchestFind': { const b = boardOr(v.board); return { items_page_by_column_values: { items: b.items.filter((it) => v.names.includes(it.name)).slice(0, 25).map((it) => this.out(b, it)) } }; }
      case 'ToolchestSet': {
        const found = this.itemOf(v.item);
        if (!found || found.board.id !== String(v.board)) throw new Error(`Item ${v.item} wasn't found on board ${v.board}`);
        const values = JSON.parse(v.values);
        const changes = Object.entries(values).map(([k, x]) => this.apply(found.board, found.item, k, x));
        for (const ch of changes) this.changed(found.board, found.item, ch, this.user);
        return { change_multiple_column_values: { id: found.item.id } };
      }
      case 'ToolchestCreate': {
        const b = boardOr(v.board);
        const it = this.make(b, v.name, v.values ? JSON.parse(v.values) : {}, v.group);
        this.fire(b, 'create_item', { userId: Number(this.user.id), pulseId: Number(it.id), pulseName: it.name, groupId: it.group, columnValues: {}, type: 'create_pulse' });
        return { create_item: { id: it.id, name: it.name } };
      }
      case 'ToolchestHook': {
        const b = boardOr(v.board);
        if (String(v.url).length > 255) throw new Error('url is limited to 255 characters');
        const challenge = `c-${this.id()}-${Math.random().toString(36).slice(2)}`;
        let answer = null;
        try { answer = await this.deliver(v.url, { challenge }); } catch { answer = null; }
        if (!answer || answer.challenge !== challenge) throw new Error('Webhook URL verification failed: the address must answer with the challenge');
        const h = { id: this.id(), boardId: b.id, url: v.url, event: v.event, config: v.config ? JSON.parse(v.config) : null };
        this.webhooks.push(h);
        return { create_webhook: { id: h.id, board_id: b.id } };
      }
      case 'ToolchestUnhook': {
        const h = this.webhooks.find((x) => x.id === String(v.id));
        if (!h) throw new Error(`Webhook ${v.id} wasn't found`);
        this.webhooks = this.webhooks.filter((x) => x !== h);
        return { delete_webhook: { id: h.id } };
      }
      default: throw new Error(`The pretend account doesn't know ${op}.`);
    }
  }

  page(b, from, limit) {
    const items = b.items.slice(from, from + limit).map((it) => this.out(b, it));
    const more = from + limit < b.items.length;
    return { cursor: more ? btoa(`${b.id}:${from + limit}`) : null, items };
  }
}

const shift = (date, days) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

/** The demo's account: three team boards and a summary board, dated around today. */
function demoAccount(sim, today) {
  const status = { id: 'status', title: 'Status', type: 'status', labels: ['Working on it', 'Done', 'Stuck', 'Not started'] };
  const work = sim.addBoard({ name: 'Client work', columns: [{ id: 'person', title: 'Owner', type: 'people' }, status, { id: 'email', title: 'Contact', type: 'email' }, { id: 'text_client', title: 'Client', type: 'text' }, { id: 'date_due', title: 'Due', type: 'date' }, { id: 'numbers_hours', title: 'Hours', type: 'numbers' }], groups: [{ id: 'topics', title: 'This month' }, { id: 'later', title: 'Later' }] });
  const design = sim.addBoard({ name: 'Design requests', columns: [{ ...status }, { id: 'dropdown_kind', title: 'Kind', type: 'dropdown', labels: ['Social post', 'Landing page', 'Deck', 'Print'] }, { id: 'text_designer', title: 'Designer', type: 'text' }, { id: 'date_asked', title: 'Asked', type: 'date' }, { id: 'date_due', title: 'Due', type: 'date' }] });
  const hiring = sim.addBoard({ name: 'Hiring', columns: [{ ...status, labels: ['Screening', 'Interview', 'Offer', 'Done', 'Stuck'] }, { id: 'text_role', title: 'Role', type: 'text' }, { id: 'date_next', title: 'Next step', type: 'date' }] });
  const summary = sim.addBoard({ name: 'Weekly summary', columns: [{ id: 'numbers_items', title: 'Items', type: 'numbers' }, { id: 'numbers_done', title: 'Done', type: 'numbers' }, { id: 'numbers_late', title: 'Late', type: 'numbers' }, { id: 'numbers_stuck', title: 'Stuck', type: 'numbers' }] });
  const add = (b, name, v) => sim.make(b, name, v);
  const W = [
    ['Spring launch brief', 'Working on it', 'maya@northwind.example', 3, 6], ['Homepage copy', 'Done', 'leo@northwind.example', -6, 4], ['Q3 pitch deck', 'Stuck', 'ana@fableandco.example', -2, 9],
    ['Ad set review', 'Working on it', 'sam@fableandco.example', -1, 2], ['Case study draft', 'Done', 'ops@orbit-labs.example', -9, 5], ['Newsletter, December', 'Working on it', 'hello@orbit-labs.example', 5, 3],
    ['Brand audit', 'Not started', 'priya@kestrel-goods.example', 12, 0], ['Product photos', 'Done', 'priya@kestrel-goods.example', -12, 7], ['Pricing page test', 'Working on it', 'jo@gmail.com', -3, 2],
  ];
  for (const [n, s, e, d, h] of W) add(work, n, { status: { label: s }, email: { email: e, text: e }, date_due: { date: shift(today, d) }, numbers_hours: String(h), ...(s === 'Done' ? { text_client: e.split('@')[1].split('.')[0].replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) } : {}) });
  const D = [['Instagram carousel', 'Social post', 'Working on it', -1], ['Event landing page', 'Landing page', 'Not started', 4], ['Investor deck refresh', 'Deck', 'Stuck', -4], ['Trade show banner', 'Print', 'Done', -8], ['LinkedIn launch post', 'Social post', 'Done', -2], ['Partner one-pager', 'Print', 'Working on it', 2]];
  for (const [n, k, s, d] of D) add(design, n, { status: { label: s }, dropdown_kind: { labels: [k] }, date_asked: { date: shift(today, d - 5) }, date_due: { date: shift(today, d) }, ...(s === 'Done' ? { text_designer: k === 'Print' ? 'Leo' : 'Ana' } : {}) });
  const H = [['Senior designer', 'Interview', -1], ['Account manager', 'Screening', 3], ['Copywriter', 'Offer', 1], ['Ops lead', 'Stuck', -5], ['Intern, spring', 'Done', -10]];
  for (const [n, s, d] of H) add(hiring, n, { status: { label: s }, text_role: n.split(',')[0], date_next: { date: shift(today, d) } });
  return { work, design, hiring, summary };
}

return { SimMonday, demoAccount };
})();
window.ToolchestEngine = mods;
})();
