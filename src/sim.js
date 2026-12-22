// A pretend monday.com account, for the tests and the demo.
// It answers the same GraphQL operations Toolchest sends, keeps boards and items in
// memory, checks webhook addresses with a challenge, and sends webhook events when items
// are made or changed. It's modelled on monday.com's API documentation, not a copy of it.

const json = (v) => JSON.stringify(v);

export class SimMonday {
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
export function demoAccount(sim, today) {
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
