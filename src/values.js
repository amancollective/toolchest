// Column values, both ways.
// monday.com sends each column value as { id, type, text, value }: text is what the
// board shows, and value is JSON whose shape depends on the column type. Toolchest
// reads every value as plain text, and writes in the shape each type needs.

/** Column types Toolchest can write to, and how it writes them. */
export const WRITABLE = {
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
export function plain(cv) {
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
export function numberOf(cv) {
  const t = plain(cv).replace(/[\s,]/g, '').replace(/^[^0-9.-]+/, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** A YYYY-MM-DD date from a column value, or null. */
export function dateOf(cv) {
  const t = plain(cv);
  const m = t.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

/**
 * The value to send for one column in change_multiple_column_values or create_item.
 * Throws if Toolchest can't write that type.
 */
export function writeValue(type, text) {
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
export function writeValues(columns, values) {
  const out = {};
  for (const [id, text] of Object.entries(values)) {
    const col = id === 'name' ? { id: 'name', type: 'name' } : columns.find((c) => c.id === id);
    if (!col) throw new Error(`The board has no column with the id "${id}". It may have been deleted.`);
    out[id] = writeValue(col.type, text);
  }
  return out;
}

/** The domain of an email address, lower case, or ''. */
export function emailDomain(email) {
  const m = String(email ?? '').trim().toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/);
  return m ? m[1] : '';
}

/** A company name from a domain: "northwind-traders.example" gives "Northwind Traders". */
export function nameFromDomain(domain) {
  const first = String(domain).split('.')[0] || '';
  return first.split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** Email providers people use for themselves, where the domain says nothing about the company. */
export const PERSONAL = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'yandex.com', 'zoho.com', 'mail.com', 'fastmail.com', 'hey.com'];

/** Adds days to a YYYY-MM-DD date, skipping Saturdays and Sundays if asked. */
export function addDays(date, days, { weekdays = false } = {}) {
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
