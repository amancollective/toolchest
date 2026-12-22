// Autofill: fill a column from the others, on every new item (or when a column changes).
// A rule says which board, when it runs, the column it reads, the column it fills, and how:
//   copy      the same value
//   domain    the domain of an email address ("maya@northwind.example" gives "northwind.example")
//   company   a name from that domain, or from your own list ("northwind.example" gives "Northwind")
//   lookup    your own list: "Design request" gives "Ana"
//   template  text made from other columns: "{Client}: {Name}"
//   date      a date some days after another date, or after the day the item was made
// Autofill fills empty cells only, unless the rule says to overwrite.
import { plain, dateOf, writeValues, emailDomain, nameFromDomain, PERSONAL, addDays, WRITABLE } from './values.js';
import { InputError } from './store.js';

export const HOW = {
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
export function checkRule(input, board) {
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
export function compute(rule, item, columns, { today }) {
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
export async function fillItem(monday, rule, itemId, { today, board }) {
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
export async function fillBoard(monday, rule, { today, max = 500 }) {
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
export function webhookFor(rule) {
  if (rule.when === 'changed') return { event: 'change_specific_column_value', config: { columnId: rule.source } };
  return { event: 'create_item', config: null };
}

/** Whether a webhook event is one this rule acts on, and the item it's about. */
export function eventItem(rule, event) {
  if (!event || String(event.boardId) !== String(rule.boardId)) return null;
  if (rule.when === 'created' && event.type === 'create_pulse') return String(event.pulseId);
  if (rule.when === 'changed' && event.type === 'update_column_value' && event.columnId === rule.source) return String(event.pulseId);
  return null;
}
