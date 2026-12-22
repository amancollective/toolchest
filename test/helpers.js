import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { SimMonday, demoAccount } from '../src/sim.js';

export const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/**
 * Starts Toolchest against a pretend monday.com account with the demo boards.
 * clock is a settable time; webhooks: false leaves out the public address.
 */
export async function start({ env = {}, webhooks = true, at = '2026-12-18T13:30:00Z' } = {}) {
  const dir = tmp('toolchest-');
  const clock = { t: Date.parse(at) };
  const now = () => clock.t;
  let base = '';
  const sim = new SimMonday({
    now,
    deliver: async (url, body) => {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return res.json();
    },
  });
  const boards = demoAccount(sim, new Date(clock.t).toISOString().slice(0, 10));
  const logs = [];
  const server = await createServer({ env: { TOOLCHEST_TZ: 'America/Toronto', ...env }, dataDir: dir, now, log: (x) => logs.push(String(x?.stack ?? x)), transport: (token) => {
    const t = sim.transport();
    return (body) => (token === sim.token ? t(body) : Promise.resolve({ status: 401, body: { errors: [{ message: 'Not Authenticated' }] } }));
  } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  if (webhooks) server.tc.publicUrl = base;
  const api = async (method, route, body, headers = {}) => {
    const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-Toolchest': '1', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  };
  // Lets webhook deliveries and the work they start finish.
  const settle = async () => { for (let i = 0; i < 5; i++) { await sim.settle(); await new Promise((r) => setTimeout(r, 30)); } };
  const connect = () => api('POST', '/api/connect', { token: sim.token });
  const stop = async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); };
  return { server, tc: server.tc, sim, boards, base, api, settle, connect, clock, stop, logs, dir };
}

/** One item's column as plain text. */
export const cell = (sim, itemId, col) => {
  const { item } = sim.itemOf(itemId);
  return col === 'name' ? item.name : item.values[col]?.text ?? '';
};
