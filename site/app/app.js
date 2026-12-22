/* Toolchest's dashboard: connect your monday.com account, and set up Autofill, Rollup and Repeat.
   On GitHub Pages (or with #demo) it runs a demo: the same code, with a pretend monday.com
   account in this tab, and buttons to act as a teammate and to skip ahead to Friday. */
(function () {
  'use strict';
  var E = window.ToolchestEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('toolchest-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('toolchest-demo') === '1'; } catch (e) { return false; } })();
  var S = null, ui = { boards: null, cols: {}, draft: null, confirm: null, tab: null, busy: false };
  var APP_TEXT = {
    autofill: ['Autofill', 'Fills a column from the others, on every new item.'],
    rollup: ['Rollup', 'One report from several boards, kept current.'],
    repeat: ['Repeat', 'Adds the recurring item, so nobody has to remember.'],
  };
  var HOW = E.autofill.HOW, METRICS = E.rollup.METRICS, DAYS = E.schedule.DAYS;
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v; else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v); else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(t) { var x = $('toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 6500); }
  function head(title, acts) { return el('div', { class: 'head' }, [el('h1', { text: title }), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function select(value, options, onchange, attrs) {
    return el('select', Object.assign({ onchange: function (e) { onchange(e.target.value); } }, attrs || {}), options.map(function (o) { return el('option', { value: o[0], selected: String(o[0]) === String(value), text: o[1] }); }));
  }
  function ago(iso) {
    if (!iso) return 'never';
    var s = Math.round((nowMs() - Date.parse(iso)) / 1000);
    if (s < 0) { s = -s; if (s < 3600) return 'in ' + Math.max(1, Math.round(s / 60)) + ' min'; if (s < 86400) return 'in ' + Math.round(s / 3600) + ' h'; return when(iso); }
    if (s < 60) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return when(iso);
  }
  function when(iso) { return new Date(iso).toLocaleString(undefined, { timeZone: S && S.tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function nowMs() { return D ? D.now() : Date.now(); }
  var outcomeBadge = function (o) { return o === 'changed' ? el('span', { class: 'badge ok', text: 'Changed' }) : o === 'failed' ? el('span', { class: 'badge bad', text: 'Failed' }) : o === 'nothing' ? el('span', { class: 'badge', text: 'Nothing to do' }) : el('span', { class: 'badge', text: 'Not run yet' }); };

  /* ------------------------------------------------------------ the server, or the demo */
  async function api(method, path, body) {
    var r;
    if (DEMO) {
      r = await E.api.dashboard(D.tc, method, path, body || {});
      if (!r) r = { status: 404, data: { error: 'Not found.' } };
      r = JSON.parse(JSON.stringify(r));
    } else {
      var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Toolchest': '1' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
      var data = {};
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (res.status === 401) { showLogin(data.passwordSet); throw new Error(data.error || 'Please sign in.'); }
      r = { status: res.status, data: data };
    }
    if (r.status >= 400) throw new Error(r.data.error || 'Something went wrong. Try again.');
    if (r.data.rules) S = r.data;
    return r.data;
  }
  async function act(method, path, body, done) {
    if (ui.busy) return null;
    ui.busy = true;
    try { var r = await api(method, path, body); if (typeof done === 'function') done = done(r); if (done) toast(done); return r; } catch (e) { toast(e.message); return null; } finally { ui.busy = false; render(); }
  }
  async function boardsList() { if (!ui.boards) ui.boards = (await api('GET', '/api/boards')).boards; return ui.boards; }
  async function boardCols(id) { if (!id) return null; if (!ui.cols[id]) ui.cols[id] = (await api('GET', '/api/boards/' + id)).board; return ui.cols[id]; }

  /* ------------------------------------------------------------ the demo: a pretend monday.com account in this tab */
  var D = null;
  async function demoSetup() {
    var offset = 0;
    var now = function () { return Date.now() + offset; };
    var store = new E.store.Store({ now: now });
    var tz = 'UTC';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { /* old browser */ }
    store.setSettings({ tz: tz });
    var sim = new E.sim.SimMonday({ now: now, deliver: async function (url, body) {
      var key = url.split('/hooks/')[1];
      var r = D.tc.hook(key, body);
      if (r.finished) { var run = await r.finished; D.lastRuns.push(run); }
      return r.reply;
    } });
    var tc = new E.api.Toolchest({ store: store, makeMonday: function () { return new E.monday.Monday({ transport: sim.transport() }); }, publicUrl: 'https://toolchest.example.com', now: now });
    D = { now: now, store: store, sim: sim, tc: tc, lastRuns: [], skip: function (ms) { offset += ms; }, next: 0 };
    var b = E.sim.demoAccount(sim, tc.today());
    D.boards = b;
    await tc.connect(sim.token);
    await tc.addRule({ app: 'autofill', name: 'Client from the contact\'s email', boardId: b.work.id, when: 'created', how: 'company', source: 'email', target: 'text_client', map: [{ from: 'fableandco.example', to: 'Fable & Co' }] });
    var roll = await tc.addRule({ app: 'rollup', name: 'Studio rollup', sources: [{ boardId: b.work.id, number: 'numbers_hours' }, { boardId: b.design.id }, { boardId: b.hiring.id, date: 'date_next' }], output: { boardId: b.summary.id, itemName: 'This week', columns: { items: 'numbers_items', done: 'numbers_done', late: 'numbers_late', stuck: 'numbers_stuck' } }, schedule: { every: 'week', days: [5], at: '09:00' } });
    await tc.addRule({ app: 'repeat', name: 'Friday status report', boardId: b.work.id, group: 'topics', itemName: 'Friday status report, {short}', values: { status: 'Not started', date_due: '{date}' }, schedule: { every: 'week', days: [5], at: '09:00' } });
    await tc.run(roll.id, 'manual');
    S = tc.state();
    setInterval(function () { tc.tick().then(function (runs) { if (runs.length) { S = tc.state(); render(); } }); }, 30000);
  }
  var TEAM = [
    ['Holiday campaign', 'ana@fableandco.example'], ['Retainer renewal', 'kai@harbor-supply.example'], ['Website refresh', 'dee@juniper-and-pine.example'],
    ['Q1 content plan', 'maya@northwind.example'], ['Logo files', 'sol@gmail.com'], ['Launch video', 'ravi@bright-harbor.example'],
  ];
  async function teammateAdds() {
    var t = TEAM[D.next++ % TEAM.length];
    D.lastRuns = [];
    var it = await D.sim.userCreates(D.boards.work.id, t[0], { email: { email: t[1], text: t[1] } }, { by: { id: '41000002' } });
    await D.sim.settle();
    S = D.tc.state();
    var run = D.lastRuns[0];
    ui.tab = D.boards.work.id;
    toast('A teammate added "' + it.name + '" with ' + t[1] + '. ' + (run ? run.message : 'Autofill had nothing to do.'));
    location.hash = '#/boards';
    render();
  }
  async function skipAhead() {
    var next = S.rules.filter(function (r) { return r.nextRun; }).map(function (r) { return Date.parse(r.nextRun); }).sort()[0];
    if (!next) { toast('Nothing is scheduled.'); return; }
    D.skip(next - D.now() + 60e3);
    var runs = await D.tc.tick();
    S = D.tc.state();
    toast('Skipped ahead to ' + when(new Date(D.now()).toISOString()) + '. ' + runs.map(function (r) { return r.message; }).join(' '));
    render();
  }

  /* ------------------------------------------------------------ views */
  function view() { return (location.hash.replace(/^#\/?/, '') || '').split('/'); }
  function render() {
    if (!S) return;
    $('shell').hidden = false;
    $('demo-bar').hidden = !DEMO;
    var v = view();
    document.querySelectorAll('[data-nav]').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-nav') === (v[0] || 'home')); });
    document.querySelector('[data-nav="boards"]').hidden = !DEMO;
    var main = $('main');
    var focus = document.activeElement && main.contains(document.activeElement) ? document.activeElement.id : null;
    main.textContent = '';
    var page;
    if (!S.connected) page = connectPage();
    else if (v[0] === 'new' && APP_TEXT[v[1]]) page = rulePage(v[1], null);
    else if (v[0] === 'edit' && v[1]) page = rulePage(null, v[1]);
    else if (v[0] === 'history') page = historyPage();
    else if (v[0] === 'settings') page = settingsPage();
    else if (v[0] === 'boards' && DEMO) page = boardsPage();
    else page = homePage();
    main.appendChild(page);
    if (focus && $(focus)) $(focus).focus();
  }

  function connectPage() {
    var token = el('input', { type: 'password', id: 'token', autocomplete: 'off', placeholder: 'eyJhbGciOiJIUzI1NiJ9…' });
    return el('div', {}, [
      head('Connect monday.com'),
      el('div', { class: 'card stack' }, [
        el('p', { text: 'Toolchest works with your boards through monday.com\'s API, using an API token from your account. It reads and changes only the boards you set up rules for.' }),
        el('ol', {}, [el('li', { text: 'In monday.com, click your profile picture, then Developers.' }), el('li', { text: 'Choose My access tokens, then Show, and copy the token.' }), el('li', { text: 'Paste it here. It stays on this server, and isn\'t shown again.' })]),
        S.tokenFrom === 'env' ? el('p', { class: 'error-box', text: 'The token set with MONDAY_TOKEN didn\'t work. Check it on the server.' }) : null,
        el('form', { class: 'stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/connect', { token: token.value }, function (r) { return r.message; }); } }, [field('API token', token), el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Connect' })])]),
      ]),
    ]);
  }

  function ruleLine(r) {
    var meta = [];
    if (r.app === 'autofill') meta.push(r.boardName + ' · ' + (r.when === 'changed' ? 'when a column changes' : 'on new items') + ' · ' + (r.mode === 'webhook' ? 'right away' : 'checks every 5 minutes'));
    if (r.app === 'rollup') meta.push(r.sources.map(function (s) { return s.boardName; }).join(', ') + (r.output ? ' → ' + r.output.boardName : ''));
    if (r.app === 'repeat') meta.push(r.boardName + ' · "' + r.itemName + '"');
    if (r.scheduleText) meta.push(r.scheduleText + (r.nextRun ? ', next ' + ago(r.nextRun) : ''));
    var confirming = ui.confirm === r.id;
    var kids = [
      el('div', {}, [
        el('div', { class: 'what' }, [r.name, ' ', !r.enabled ? el('span', { class: 'badge', text: 'Off' }) : null]),
        el('div', { class: 'meta', text: meta.join(' · ') }),
        r.lastRun ? el('div', { class: 'meta' }, [outcomeBadge(r.lastOutcome), ' ', ago(r.lastRun), ': ', r.lastMessage]) : el('div', { class: 'meta' }, [outcomeBadge(null)]),
        r.hookNote && r.enabled ? el('div', { class: 'meta', text: r.hookNote }) : null,
      ]),
      el('div', { class: 'acts' }, [
        el('button', { class: 'btn small', type: 'button', text: r.app === 'autofill' ? 'Fill the board now' : 'Run now', disabled: !r.enabled, onclick: function () { act('POST', '/api/rules/' + r.id + '/run', {}, function (x) { return x.run.message; }); } }),
        el('a', { class: 'btn small', href: '#/edit/' + r.id, text: 'Edit' }),
        el('button', { class: 'btn small', type: 'button', text: r.enabled ? 'Turn off' : 'Turn on', onclick: function () { act('POST', '/api/rules/' + r.id + '/enabled', { on: !r.enabled }, r.enabled ? 'Turned off.' : 'Turned on.'); } }),
        el('button', { class: 'btn small danger', type: 'button', text: confirming ? 'Yes, delete it' : 'Delete', onclick: function () { if (!confirming) { ui.confirm = r.id; render(); return; } ui.confirm = null; act('DELETE', '/api/rules/' + r.id, undefined, 'Deleted.'); } }),
      ]),
    ];
    if (r.app === 'rollup' && r.result) kids.push(rollupResult(r.result));
    return el('div', { class: 'rule' + (r.enabled ? '' : ' off') }, kids);
  }

  function rollupResult(res) {
    var t = res.totals;
    var counts = el('div', { class: 'counts' }, [['items', 'Items'], ['done', 'Done'], ['open', 'Open'], ['late', 'Late'], ['stuck', 'Stuck']].map(function (m) { return el('div', { class: m[0] }, [el('b', { text: t[m[0]] }), el('span', { text: m[1] })]); }));
    var hasTotal = res.boards.some(function (b) { return b.total !== null; });
    var table = el('table', {}, [
      el('thead', {}, [el('tr', {}, ['Board', 'Items', 'Done', 'Late', 'Stuck'].concat(hasTotal ? ['Total'] : []).map(function (h, i) { return el('th', { class: i ? 'num' : '', text: h }); }))]),
      el('tbody', {}, res.boards.map(function (b) { return el('tr', {}, [el('td', { text: b.board }), el('td', { class: 'num', text: b.items }), el('td', { class: 'num', text: b.done }), el('td', { class: 'num', text: b.late }), el('td', { class: 'num', text: b.stuck })].concat(hasTotal ? [el('td', { class: 'num', text: b.total === null ? '' : b.total.toLocaleString() })] : [])); })),
    ]);
    var late = [];
    res.boards.forEach(function (b) { b.lateItems.forEach(function (x) { late.push(x.name + ' (' + b.board + ', due ' + x.due + ')'); }); });
    return el('div', { class: 'full' }, [counts, el('div', { class: 'table-wrap' }, [table]), late.length ? el('details', {}, [el('summary', { class: 'meta', text: 'Late items, as of ' + res.at }), el('ul', {}, late.map(function (x) { return el('li', { text: x }); }))]) : null]);
  }

  function homePage() {
    var kids = [head('Your apps', DEMO ? [el('button', { class: 'btn', type: 'button', text: 'Skip ahead to the next run', onclick: skipAhead })] : [])];
    if (DEMO) kids.push(el('div', { class: 'card teammate' }, [
      el('div', { class: 'row' }, [el('div', {}, [el('h3', { text: 'Try it as a teammate' }), el('p', { class: 'meta', text: 'Add an item to Client work the way a teammate would in monday.com, and watch Autofill fill in Client.' })]), el('button', { class: 'btn primary', type: 'button', text: 'Add an item as a teammate', onclick: teammateAdds })]),
    ]));
    kids.push(el('div', { class: 'apps' }, Object.keys(APP_TEXT).map(function (app) {
      var rules = S.rules.filter(function (r) { return r.app === app; });
      return el('section', { class: 'card' }, [
        el('div', { class: 'app-head' }, [el('div', {}, [el('h2', { text: APP_TEXT[app][0] }), el('p', { class: 'meta', text: APP_TEXT[app][1] })]), el('a', { class: 'btn', href: '#/new/' + app, text: 'Add a rule' })]),
        rules.length ? null : el('p', { class: 'meta', text: 'No rules yet.' }),
      ].concat(rules.map(ruleLine)));
    })));
    return el('div', {}, kids);
  }

  /* ------------------------------------------------------------ the rule forms */
  function blankDraft(app) {
    if (app === 'autofill') return { app: app, name: '', boardId: '', when: 'created', how: 'company', source: '', target: '', mapText: '', template: '', days: 3, weekdays: true, overwrite: false, skipPersonal: true };
    if (app === 'rollup') return { app: app, name: '', sources: [], doneLabels: 'Done', stuckLabels: 'Stuck', output: { boardId: '', itemName: '', columns: {} }, schedule: { every: 'week', days: [5], at: '09:00' } };
    return { app: app, name: '', boardId: '', group: '', itemName: '', values: {}, schedule: { every: 'week', days: [5], at: '09:00' }, skipIfExists: true };
  }
  function draftFrom(r) {
    var d = JSON.parse(JSON.stringify(r));
    if (r.app === 'autofill') d.mapText = (r.map || []).map(function (m) { return m.from + ' = ' + m.to; }).join('\n');
    if (r.app === 'rollup') { d.doneLabels = r.doneLabels.join(', '); d.stuckLabels = r.stuckLabels.join(', '); d.output = r.output || { boardId: '', itemName: '', columns: {} }; d.schedule = r.schedule || { every: 'none' }; }
    return d;
  }
  function payload(d) {
    var p = JSON.parse(JSON.stringify(d));
    if (p.app === 'autofill') { p.map = String(d.mapText || '').split('\n').map(function (l) { var i = l.indexOf('='); return i < 0 ? null : { from: l.slice(0, i).trim(), to: l.slice(i + 1).trim() }; }).filter(Boolean); delete p.mapText; }
    if (p.app === 'rollup') { if (!p.output.boardId) p.output = null; if (p.schedule && p.schedule.every === 'none') p.schedule = null; }
    ['id', 'enabled', 'createdAt', 'updatedAt', 'lastRun', 'lastOutcome', 'lastMessage', 'result', 'mode', 'webhookId', 'hookNote', 'lastKey', 'lastPoll', 'scheduleText', 'nextRun', 'boardName'].forEach(function (k) { delete p[k]; });
    return p;
  }
  function loadThen(promise) { promise.then(render, function (e) { toast(e.message); }); return el('p', { class: 'meta', text: 'Loading your boards…' }); }

  function rulePage(app, id) {
    var rule = id ? S.rules.filter(function (r) { return r.id === id; })[0] : null;
    if (id && !rule) return el('div', {}, [head('That rule is gone'), el('a', { href: '#/', text: 'Back to your apps' })]);
    app = app || rule.app;
    var key = (id || 'new') + ':' + app;
    if (!ui.draft || ui.draft.key !== key) ui.draft = { key: key, d: rule ? draftFrom(rule) : blankDraft(app) };
    var d = ui.draft.d;
    if (!ui.boards) return el('div', {}, [head(APP_TEXT[app][0]), loadThen(boardsList())]);
    var need = app === 'rollup' ? d.sources.map(function (s) { return s.boardId; }).concat(d.output.boardId ? [d.output.boardId] : []) : [d.boardId];
    var missing = need.filter(function (b) { return b && !ui.cols[b]; });
    if (missing.length) return el('div', {}, [head(APP_TEXT[app][0]), loadThen(Promise.all(missing.map(boardCols)))]);
    var form = app === 'autofill' ? autofillForm(d) : app === 'rollup' ? rollupForm(d) : repeatForm(d);
    var save = function (e) {
      e.preventDefault();
      act('POST', id ? '/api/rules/' + id : '/api/rules', payload(d), function () { ui.draft = null; location.hash = '#/'; return id ? 'Saved.' : 'Added. ' + (app === 'autofill' ? 'It fills new items from now on; use Fill the board now for the ones already there.' : ''); });
    };
    return el('div', {}, [
      head((id ? 'Edit: ' : 'New ') + APP_TEXT[app][0] + (id ? '' : ' rule'), [el('a', { class: 'btn', href: '#/', text: 'Cancel', onclick: function () { ui.draft = null; } })]),
      el('form', { class: 'card stack', onsubmit: save }, form.concat([
        field('Name', el('input', { id: 'f-name', value: d.name, placeholder: 'Leave empty for a name made from the rule', oninput: function (e) { d.name = e.target.value; } })),
        el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: id ? 'Save' : 'Add the rule' })]),
      ])),
    ]);
  }
  var boardOptions = function (blank) { return [['', blank]].concat(ui.boards.map(function (b) { return [b.id, b.name]; })); };
  var colOptions = function (b, filter, blank) { return (blank ? [['', blank]] : []).concat((b ? b.columns : []).filter(filter || function () { return true; }).map(function (c) { return [c.id, c.title + ' (' + c.type.replace('_', ' ') + ')']; })); };
  function pickBoard(d, keyName) { return function (v) { d[keyName] = v; render(); }; }

  function autofillForm(d) {
    var b = ui.cols[d.boardId];
    var writable = function (c) { return Boolean(E.values.WRITABLE[c.type]) && c.id !== d.source; };
    var out = [field('Board', select(d.boardId, boardOptions('Choose a board'), pickBoard(d, 'boardId'), { id: 'f-board', required: true }))];
    if (!b) return out;
    out.push(field('How', select(d.how, Object.keys(HOW).map(function (k) { return [k, HOW[k]]; }), function (v) { d.how = v; if (v === 'template' || (d.source === 'created' && v !== 'date')) d.when = 'created'; render(); }, { id: 'f-how' })));
    if (d.how !== 'template') {
      var src = [['name', 'Name']].concat(colOptions(b));
      if (d.how === 'date') src = [['created', 'The day the item was made']].concat(colOptions(b, function (c) { return c.type === 'date'; }));
      out.push(field('Read from', select(d.source, [['', 'Choose a column']].concat(src), function (v) { d.source = v; render(); }, { id: 'f-source', required: true }), d.how === 'domain' || d.how === 'company' ? 'An email column, such as the client contact.' : null));
    }
    out.push(field('Fill in', select(d.target, [['', 'Choose a column']].concat(d.how === 'date' ? colOptions(b, function (c) { return c.type === 'date'; }) : [['name', 'Name']].concat(colOptions(b, writable))), function (v) { d.target = v; render(); }, { id: 'f-target', required: true })));
    if (d.how === 'company' || d.how === 'domain' || d.how === 'lookup') out.push(field(d.how === 'lookup' ? 'The list' : 'Your own names (optional)', el('textarea', { id: 'f-map', value: d.mapText, placeholder: d.how === 'lookup' ? 'Design request = Ana\nPrint = Leo' : 'fableandco.example = Fable & Co', oninput: function (e) { d.mapText = e.target.value; } }), d.how === 'lookup' ? 'One line each: what the column says = what to fill in.' : 'One line each: domain = name. Other domains get a name from the domain, so northwind.example gives Northwind.'));
    if (d.how === 'template') out.push(field('Text', el('input', { id: 'f-template', value: d.template, placeholder: '{Client}: {Name}', oninput: function (e) { d.template = e.target.value; } }), 'Put column names in curly brackets. {today} is today\'s date.'));
    if (d.how === 'date') out.push(el('div', { class: 'inline' }, [field('Days after', el('input', { id: 'f-days', type: 'number', value: d.days, class: 'w100', oninput: function (e) { d.days = e.target.value; } })), el('label', { class: 'check' }, [el('input', { type: 'checkbox', checked: d.weekdays, onchange: function (e) { d.weekdays = e.target.checked; } }), 'Count weekdays only'])]));
    if (d.how !== 'template' && d.source !== 'created') out.push(field('When', select(d.when, [['created', 'When an item is made'], ['changed', 'When the column it reads from changes']], function (v) { d.when = v; render(); }, { id: 'f-when' })));
    if (d.how === 'company' || d.how === 'domain') out.push(el('label', { class: 'check' }, [el('input', { type: 'checkbox', checked: d.skipPersonal, onchange: function (e) { d.skipPersonal = e.target.checked; } }), 'Leave personal addresses such as gmail.com empty']));
    out.push(el('label', { class: 'check' }, [el('input', { type: 'checkbox', checked: d.overwrite, onchange: function (e) { d.overwrite = e.target.checked; } }), 'Replace what\'s already there (otherwise it only fills empty cells)']));
    return out;
  }

  function dueOf(b) { var ds = b.columns.filter(function (c) { return c.type === 'date' || c.type === 'timeline'; }); var c = ds.filter(function (x) { return /due|deadline|end/i.test(x.title); })[0] || ds[0]; return c ? c.id : ''; }
  function rollupForm(d) {
    var out = [el('fieldset', {}, [el('legend', { text: 'Boards to count' })].concat(ui.boards.map(function (bd) {
      var s = d.sources.filter(function (x) { return x.boardId === bd.id; })[0];
      var b = ui.cols[bd.id];
      var row = [el('label', { class: 'check' }, [el('input', { type: 'checkbox', checked: Boolean(s), onchange: function (e) {
        if (e.target.checked) d.sources.push({ boardId: bd.id }); else d.sources = d.sources.filter(function (x) { return x.boardId !== bd.id; });
        render();
      } }), bd.name])];
      if (s && b) {
        if (s.status === undefined) { s.status = (b.columns.filter(function (c) { return c.type === 'status'; })[0] || {}).id || ''; s.date = dueOf(b); s.number = ''; }
        row.push(el('div', { class: 'inline' }, [
          field('Status', select(s.status, colOptions(b, function (c) { return c.type === 'status'; }, 'None'), function (v) { s.status = v; })),
          field('Due date', select(s.date, colOptions(b, function (c) { return c.type === 'date' || c.type === 'timeline'; }, 'None'), function (v) { s.date = v; })),
          field('Add up', select(s.number, colOptions(b, function (c) { return c.type === 'numbers'; }, 'Nothing'), function (v) { s.number = v; })),
        ]));
      }
      return el('div', {}, row);
    })))];
    out.push(el('div', { class: 'inline' }, [
      field('Done means', el('input', { value: d.doneLabels, oninput: function (e) { d.doneLabels = e.target.value; } }), 'Status labels, with commas'),
      field('Stuck means', el('input', { value: d.stuckLabels, oninput: function (e) { d.stuckLabels = e.target.value; } }), 'Status labels, with commas'),
    ]));
    var ob = ui.cols[d.output.boardId];
    var o = [el('legend', { text: 'Write it to a board (optional)' }), field('Summary board', select(d.output.boardId, boardOptions('Don\'t write it anywhere'), function (v) { d.output.boardId = v; d.output.columns = {}; render(); }))];
    if (ob) {
      o.push(field('Item name', el('input', { value: d.output.itemName, placeholder: 'This week', oninput: function (e) { d.output.itemName = e.target.value; } }), 'Rollup adds this item once, then keeps it up to date.'));
      o.push(el('div', { class: 'inline' }, Object.keys(METRICS).map(function (m) { return field(METRICS[m], select(d.output.columns[m] || '', colOptions(ob, function (c) { return c.type === 'numbers' || c.type === 'text'; }, '—'), function (v) { d.output.columns[m] = v; })); })));
    }
    out.push(el('fieldset', {}, o));
    out.push(scheduleField(d, true));
    return out;
  }

  function repeatForm(d) {
    var b = ui.cols[d.boardId];
    var out = [field('Board', select(d.boardId, boardOptions('Choose a board'), function (v) { d.boardId = v; d.group = ''; d.values = {}; render(); }, { id: 'f-board', required: true }))];
    if (!b) return out;
    out.push(field('Group', select(d.group, [['', b.groups[0] ? b.groups[0].title + ' (the top group)' : 'The top group']].concat(b.groups.slice(1).map(function (g) { return [g.id, g.title]; })), function (v) { d.group = v; })));
    out.push(field('Item name', el('input', { id: 'f-item', value: d.itemName, required: true, placeholder: 'Friday status report, {short}', oninput: function (e) { d.itemName = e.target.value; } }), 'Date words: {date} 2026-12-18, {date+7} a week later, {short} Dec 18, {day} Friday, {month}, {year}, {week}.'));
    var cols = b.columns.filter(function (c) { return E.values.WRITABLE[c.type]; });
    if (cols.length) out.push(el('fieldset', {}, [el('legend', { text: 'Fill in (optional)' })].concat(cols.map(function (c) {
      return field(c.title, el('input', { value: d.values[c.id] || '', placeholder: c.type === 'date' ? '{date}' : c.type === 'status' ? 'A status label, such as Not started' : '', oninput: function (e) { d.values[c.id] = e.target.value; } }));
    }))));
    out.push(scheduleField(d, false));
    out.push(el('label', { class: 'check' }, [el('input', { type: 'checkbox', checked: d.skipIfExists, onchange: function (e) { d.skipIfExists = e.target.checked; } }), 'Don\'t add it if an item with the same name is already on the board']));
    return out;
  }

  function scheduleField(d, optional) {
    var s = d.schedule || (d.schedule = { every: 'none' });
    var kinds = (optional ? [['none', 'Only when I press Run now']] : []).concat([['hour', 'Every hour'], ['day', 'Every day'], ['week', 'Every week'], ['month', 'Every month']]);
    var kids = [el('legend', { text: 'When it runs' }), select(s.every, kinds, function (v) { s.every = v; if (v === 'week' && !s.days) s.days = [5]; if (!s.at) s.at = '09:00'; render(); }, { id: 'f-every' })];
    if (s.every === 'week') kids.push(el('div', { class: 'days' }, DAYS.map(function (name, i) { return el('label', {}, [el('input', { type: 'checkbox', checked: (s.days || []).indexOf(i) >= 0, onchange: function (e) { s.days = (s.days || []).filter(function (x) { return x !== i; }); if (e.target.checked) s.days.push(i); } }), name.slice(0, 3)]); })));
    if (s.every === 'month') kids.push(field('Day of the month', el('input', { type: 'number', min: 1, max: 31, value: s.day || 1, class: 'w100', oninput: function (e) { s.day = Number(e.target.value); } })));
    if (s.every === 'hour') kids.push(field('Minutes past the hour', el('input', { type: 'number', min: 0, max: 59, value: s.minute || 0, class: 'w100', oninput: function (e) { s.minute = Number(e.target.value); } })));
    else if (s.every !== 'none') kids.push(field('At', el('input', { type: 'time', value: s.at || '09:00', class: 'w140', oninput: function (e) { s.at = e.target.value; } }), 'In ' + S.tz + '. Change the time zone in Settings.'));
    return el('fieldset', {}, kids);
  }

  /* ------------------------------------------------------------ history, settings, boards */
  function historyPage() {
    var runs = S.runs;
    return el('div', {}, [head('History'), el('div', { class: 'card' }, [runs.length ? el('div', { class: 'table-wrap' }, [el('table', {}, [
      el('thead', {}, [el('tr', {}, ['When', 'Rule', 'Result', 'What happened'].map(function (h) { return el('th', { text: h }); }))]),
      el('tbody', {}, runs.map(function (r) {
        return el('tr', {}, [el('td', { class: 'meta', text: ago(r.at) }), el('td', {}, [el('b', { text: (APP_TEXT[r.app] || [''])[0] }), el('br'), r.name]), el('td', {}, [outcomeBadge(r.outcome), el('div', { class: 'meta', text: { webhook: 'From monday.com', schedule: 'On schedule', check: 'Board check', manual: 'Run by hand' }[r.trigger] || '' })]),
          el('td', {}, [r.message, r.changes.length > 1 ? el('details', {}, [el('summary', { class: 'meta', text: 'Show the ' + (r.changes.length + r.more) + ' changes' }), el('ul', {}, r.changes.map(function (c) { return el('li', { text: c.item + ': ' + c.column + ' → ' + c.value }); }))]) : null])]);
      })),
    ])]) : el('p', { class: 'meta', text: 'Nothing has run yet.' })])]);
  }

  function settingsPage() {
    var zones = [];
    try { zones = Intl.supportedValuesOf('timeZone'); } catch (e) { zones = [S.tz]; }
    var tz = el('select', { id: 'f-tz' }, zones.map(function (z) { return el('option', { value: z, selected: z === S.tz, text: z }); }));
    return el('div', {}, [head('Settings'), el('div', { class: 'card stack' }, [
      el('h2', { text: 'monday.com' }),
      el('p', {}, ['Connected to ', el('b', { text: S.account ? S.account.account : 'your account' }), ' as ', el('b', { text: S.account ? S.account.name : '' }), S.tokenFrom === 'env' ? ', with the token in MONDAY_TOKEN.' : '.']),
      el('p', {}, [S.webhooks ? 'monday.com tells Toolchest about new items right away, at ' + S.publicUrl + '/hooks/….' : 'Toolchest has no public address (TOOLCHEST_PUBLIC_URL), so Autofill checks boards every 5 minutes. Set one so monday.com can tell Toolchest about new items right away.']),
      S.tokenFrom === 'dashboard' ? el('div', {}, [el('button', { class: 'btn danger', type: 'button', text: 'Disconnect', onclick: function () { act('DELETE', '/api/connect', undefined, 'Disconnected. Your rules are kept.'); } })]) : null,
    ]), el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/settings', { tz: tz.value }, 'Saved. Schedules now run in ' + tz.value + '.'); } }, [
      el('h2', { text: 'Time zone' }), field('Schedules run in', tz, 'Today is ' + S.today + ' there.'), el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
    ])]);
  }

  function boardsPage() {
    var boards = D.sim.boards;
    if (!ui.tab) ui.tab = boards[0].id;
    var b = boards.filter(function (x) { return x.id === ui.tab; })[0];
    var filled = {};
    S.runs.forEach(function (r) { r.changes.forEach(function (c) { filled[c.itemId + '|' + c.column] = true; }); });
    var cols = b.columns.filter(function (c) { return c.type !== 'people'; });
    var pill = function (t) { var k = /done/i.test(t) ? 'done' : /stuck/i.test(t) ? 'stuck' : /working|interview|screening|offer/i.test(t) ? 'working' : 'new'; return el('span', { class: 'pill ' + k, text: t }); };
    return el('div', {}, [head('Boards in the pretend account'), el('div', { class: 'tabs' }, boards.map(function (x) { return el('button', { type: 'button', class: x.id === ui.tab ? 'on' : '', text: x.name, onclick: function () { ui.tab = x.id; render(); } }); })),
      el('div', { class: 'card table-wrap' }, [el('table', {}, [
        el('thead', {}, [el('tr', {}, [el('th', { text: 'Item' })].concat(cols.map(function (c) { return el('th', { class: c.type === 'numbers' ? 'num' : '', text: c.title }); })))]),
        el('tbody', {}, b.items.map(function (it) {
          return el('tr', {}, [el('td', { text: it.name })].concat(cols.map(function (c) {
            var t = (it.values[c.id] || {}).text || '';
            var cell = c.type === 'status' && t ? pill(t) : el('span', { class: filled[it.id + '|' + c.title] ? 'filled' : '', text: t });
            return el('td', { class: c.type === 'numbers' ? 'num' : '' }, [cell]);
          })));
        })),
      ])]), el('p', { class: 'meta' }, [el('span', { class: 'filled', text: 'Highlighted' }), ' cells were filled by Toolchest.'])]);
  }

  /* ------------------------------------------------------------ sign-in and start */
  function showLogin(passwordSet) {
    $('shell').hidden = true;
    $('login').hidden = false;
    $('login-error').textContent = passwordSet ? '' : 'Set TOOLCHEST_PASSWORD on the server to sign in from here.';
  }
  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Toolchest': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { $('login-error').textContent = data.error || 'That didn\'t work.'; return; }
    $('login').hidden = true;
    start();
  });
  window.addEventListener('hashchange', function () { ui.confirm = null; render(); $('main').focus(); });
  async function start() {
    try {
      if (DEMO) await demoSetup(); else await api('GET', '/api/state');
      render();
    } catch (e) { if (!$('login').hidden) return; toast(e.message); }
  }
  start();
})();
