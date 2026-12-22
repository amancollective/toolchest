// Toolchest itself: your rules, the webhooks they need, scheduled runs, and the
// dashboard's JSON routes. The server and the demo both use this.
import { InputError } from './store.js';
import { newKey } from './store.js';
import * as autofill from './autofill.js';
import * as rollup from './rollup.js';
import * as repeat from './repeat.js';
import { due, next, describe, today as todayIn, check as checkSchedule, validZone } from './schedule.js';

export const APPS = { autofill: 'Autofill', rollup: 'Rollup', repeat: 'Repeat' };
const POLL_MS = 5 * 60e3;

export class Toolchest {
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
export async function dashboard(tc, method, route, body) {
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
