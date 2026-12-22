// Talking to monday.com's GraphQL API.
// Every call goes through a transport: a function that takes { query, variables }
// and returns { status, retryAfter, body }. httpTransport() calls api.monday.com;
// the tests and the demo pass a pretend account from sim.js instead.

export const API_URL = 'https://api.monday.com/v2';

export class MondayError extends Error {
  constructor(message, { code, status, retryable = false } = {}) {
    super(message);
    this.name = 'MondayError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

/** The transport for the real API. apiVersion is sent as the API-Version header if you set one. */
export function httpTransport({ token, url = API_URL, apiVersion, fetch: f = globalThis.fetch, timeoutMs = 30000 }) {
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
export function readAnswer({ status, retryAfter, body }) {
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

export class Monday {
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
