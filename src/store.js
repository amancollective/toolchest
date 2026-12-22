// Your rules, their runs, and settings, kept in one JSON file (or in memory, for the demo).

export class InputError extends Error {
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
export function newKey() {
  const a = new Uint8Array(24);
  globalThis.crypto.getRandomValues(a);
  let s = '';
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class Store {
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
export async function fileStore(dir, opts = {}) {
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
