/* Organizer pages (admin.html): login, the list of contests, a contest's settings, people, and site settings.
   The problem editor is in admin-problems.js; grades, exports and the integrity report are in admin-results.js. */
window.Admin = (function () {
  'use strict';

  const K = window.Kit;
  const el = K.el;
  const $ = (s) => document.querySelector(s);
  const TOKEN_KEY = 'contest.admin.token';

  const A = {
    overview: null,       // settings + the list of contests
    contest: null,        // the contest that is open (full detail), or null
    cleanup: null,        // called when leaving the current screen (stops timers)
    dirty: false,         // a form has unsaved changes
    tabs: {},             // contest tabs registered by the other admin files
  };

  // ---------- talking to the server ----------
  const token = () => { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } };
  function setToken(t) { try { if (t) sessionStorage.setItem(TOKEN_KEY, t); else sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ } }

  class ApiError extends Error {
    constructor(d) { super(d.error || 'The server returned an error.'); this.data = d; }
  }

  /** Call an admin action. Throws ApiError for { ok: false } answers; sends the browser to the login form if the login expired. */
  async function api(action, payload, retries) {
    const d = await K.api(Object.assign({ action, adminToken: token() }, payload || {}), retries == null ? 1 : retries);
    if (d.ok) return d;
    if (d.setup) { showSetup(d); throw new ApiError(d); }
    if (d.auth) { setToken(''); showLogin(d.error); throw new ApiError(d); }
    throw new ApiError(d);
  }

  /** Run something that talks to the server; show its error as a toast instead of failing silently. */
  async function attempt(fn, button) {
    if (button) button.disabled = true;
    try {
      return await fn();
    } catch (err) {
      if (!(err.data && (err.data.auth || err.data.setup))) K.toast(err.message, 'error', 7000);
      return undefined;
    } finally {
      if (button) button.disabled = false;
    }
  }

  // ---------- small UI builders ----------
  function field(label, input, hint) {
    const id = input.id || ('f' + Math.random().toString(36).slice(2, 9));
    input.id = id;
    return el('div', 'field', [el('label', { for: id, text: label }), input, hint ? el('p', 'muted small field-hint', hint) : null]);
  }

  function checkbox(label, checked, hint, onchange) {
    const input = el('input', { type: 'checkbox' });
    input.checked = !!checked;
    if (onchange) input.addEventListener('change', onchange);
    const node = el('label', 'check top', [input, el('span', null, [label, hint ? el('span', 'muted small block', hint) : null])]);
    node.input = input;
    return node;
  }

  function select(options, value) {
    const s = el('select');
    options.forEach((o) => s.appendChild(el('option', { value: o[0], text: o[1] })));
    s.value = value;
    return s;
  }

  /** A dialog. `build(body, close)` fills it; returns { close }. */
  function modal(title, build, opts) {
    const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey, true); if (opts && opts.onClose) opts.onClose(); };
    const onKey = (ev) => { if (ev.key === 'Escape' && !(opts && opts.sticky)) { ev.stopPropagation(); close(); } };
    const body = el('div', 'modal-body');
    const foot = el('div', 'modal-foot');
    const wrap = el('div', 'modal', [
      el('div', { class: 'modal-backdrop', onclick: () => { if (!(opts && opts.sticky)) close(); } }),
      el('div', { class: 'modal-box' + (opts && opts.wide ? ' wide' : '') + (opts && opts.small ? ' small' : ''), role: 'dialog', 'aria-modal': 'true' }, [
        el('div', 'modal-head', [el('h2', null, title), el('button', { type: 'button', class: 'btn btn-ghost', text: 'Close', onclick: close })]),
        body, foot,
      ]),
    ]);
    document.body.appendChild(wrap);
    document.addEventListener('keydown', onKey, true);
    build(body, close, foot);
    if (!foot.childNodes.length) foot.remove();
    return { close, body, foot };
  }

  /** "Type X to confirm" for things that cannot be undone. Resolves true / false. */
  function confirmTyped(title, text, word, yesLabel) {
    return new Promise((resolve) => {
      let done = false;
      modal(title, (body, close, foot) => {
        const input = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' });
        const yes = el('button', { type: 'button', class: 'btn btn-danger', text: yesLabel || 'Delete', disabled: true });
        input.addEventListener('input', () => { yes.disabled = input.value.trim().toLowerCase() !== String(word).toLowerCase(); });
        yes.addEventListener('click', () => { done = true; close(); resolve(true); });
        body.append(el('p', null, text), field('Type ' + word + ' to confirm', input));
        foot.append(el('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: close }), yes);
        setTimeout(() => input.focus(), 30);
      }, { small: true, onClose: () => { if (!done) resolve(false); } });
    });
  }

  function badge(text, cls) { return el('span', 'badge ' + (cls || ''), text); }
  const stateLabel = (c) => ({ unscheduled: 'Not scheduled', before: 'Waiting to start', running: 'Running now', ended: 'Ended' }[c.state] || c.state);

  function toLocalInput(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } };

  function setDirty(v) { A.dirty = !!v; }
  window.addEventListener('beforeunload', (ev) => { if (A.dirty) { ev.preventDefault(); ev.returnValue = ''; } });

  // ---------- screens: setup / login ----------
  function leaveScreen() {
    if (A.cleanup) { try { A.cleanup(); } catch (e) { /* ignore */ } A.cleanup = null; }
  }

  function showSetup(d) {
    leaveScreen();
    $('#admin-nav').hidden = true;
    $('#logout-btn').hidden = true;
    $('#setup-database').hidden = d.setup !== 'database';
    $('#setup-password').hidden = d.setup !== 'password';
    K.showView('setup');
  }

  function showLogin(msg) {
    leaveScreen();
    $('#admin-nav').hidden = true;
    $('#logout-btn').hidden = true;
    $('#timer-wrap').hidden = true;
    const e = $('#login-error');
    e.textContent = msg && !/log in to the admin page again/i.test(msg) ? msg : '';
    e.hidden = !e.textContent;
    K.showView('login');
    setTimeout(() => $('#password-input').focus(), 30);
  }

  async function onLogin(ev) {
    ev.preventDefault();
    const pw = $('#password-input').value;
    const e = $('#login-error');
    if (!pw) { e.textContent = 'Enter the admin password.'; e.hidden = false; return; }
    $('#login-btn').disabled = true;
    try {
      const d = await K.api({ action: 'admin.login', password: pw }, 1);
      if (!d.ok) {
        if (d.setup) { showSetup(d); return; }
        e.textContent = d.error || 'Login failed.';
        e.hidden = false;
        return;
      }
      setToken(d.adminToken);
      $('#password-input').value = '';
      e.hidden = true;
      await start();
    } catch (err) {
      e.textContent = err.message;
      e.hidden = false;
    } finally {
      $('#login-btn').disabled = false;
    }
  }

  // ---------- routing ----------
  function parseHash() {
    const parts = (location.hash || '').replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'contest' && parts[1]) return { page: 'contest', id: parts[1], tab: parts[2] || 'setup' };
    if (parts[0] === 'people') return { page: 'people' };
    if (parts[0] === 'settings') return { page: 'settings' };
    return { page: 'contests' };
  }

  let currentHash = null;
  async function route() {
    if (!token()) { showLogin(); return; }
    if (A.dirty && currentHash !== null && location.hash !== currentHash) {
      const ok = await K.confirmBox('Leave without saving?', 'You have changes on this page that are not saved yet.', 'Leave', true);
      if (!ok) { history.replaceState(null, '', currentHash || '#/contests'); return; }
      setDirty(false);
    }
    currentHash = location.hash;
    leaveScreen();
    const r = parseHash();
    $('#admin-nav').hidden = false;
    $('#logout-btn').hidden = false;
    document.querySelectorAll('#admin-nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === (r.page === 'contest' ? 'contests' : r.page)));
    const box = K.clear($('#content'));
    K.showView('main');
    $('#timer-wrap').hidden = r.page !== 'contest';
    try {
      if (r.page === 'contest') await renderContest(box, r.id, r.tab);
      else if (r.page === 'people') await renderPeople(box);
      else if (r.page === 'settings') await renderSettings(box);
      else await renderContests(box);
    } catch (err) {
      if (err.data && (err.data.auth || err.data.setup)) return;
      K.clear(box).appendChild(el('div', 'card center', [
        el('h2', null, err.data && err.data.gone ? 'Not found' : 'Something went wrong'),
        el('p', 'error', err.message),
        el('p', null, [el('a', { class: 'btn', href: '#/contests', text: 'Back to contests' })]),
      ]));
    }
  }
  const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

  async function loadOverview() {
    A.overview = await api('admin.overview');
    $('#contest-name').textContent = A.overview.settings.siteName;
    document.title = A.overview.settings.siteName + ' — organizers';
    return A.overview;
  }

  // ====================================================================================
  // Contests list
  // ====================================================================================
  const FORMAT_HELP = {
    guts: 'Teams work through several rounds of a few problems each. Submitting a round locks it and opens the next. Live leaderboard.',
    team: 'One page of problems for the whole team. Teammates share one set of answers across their devices. No live leaderboard.',
    individual: 'One page of problems, everyone on their own. Nobody sees anyone else’s answers. No live leaderboard.',
  };
  const DEFAULT_RULES = {
    guts: 'Work only with your own teammates. No outside help of any kind, and no calculators or computer algebra systems.',
    team: 'Work only with your own teammates. No outside help of any kind, and no calculators or computer algebra systems.',
    individual: 'Work completely on your own. No help from anyone, and no calculators or computer algebra systems.',
  };

  async function renderContests(box) {
    const ov = await loadOverview();
    $('#timer-wrap').hidden = true;
    const head = el('div', 'home-head', [
      el('h2', null, 'Contests'),
      el('button', { type: 'button', class: 'btn btn-primary', text: 'New contest', onclick: newContestDialog }),
    ]);
    box.appendChild(head);
    if (ov.todo.length) {
      box.appendChild(el('div', 'card notice', [el('strong', null, 'To do'), el('ul', null, ov.todo.map((t) => el('li', null, t)))]));
    }
    if (ov.settings.signup === 'code') {
      box.appendChild(el('div', 'card slim', [
        'Participants sign up with the registration code ', el('code', 'big', ov.settings.signupCode),
        ' — give it only to the people taking part. ', el('a', { href: '#/settings', text: 'Change' }),
      ]));
    }
    if (!ov.contests.length) {
      box.appendChild(el('div', 'card center', [el('p', 'muted', 'No contests yet. Press “New contest” to make the first one.')]));
      return;
    }
    ov.contests.forEach((c) => {
      const card = el('a', { class: 'card contest-card link-card', href: '#/contest/' + encodeURIComponent(c.id) + '/setup' });
      card.appendChild(el('div', 'contest-head', [
        el('div', null, [el('span', 'contest-title', c.title), badge(c.formatLabel, 'format-' + c.format), badge(c.listed ? 'open to participants' : 'hidden', c.listed ? 'on' : 'off')]),
        el('div', 'muted small', K.shapeText(c)),
      ]));
      card.appendChild(el('p', 'contest-when ' + (c.state === 'running' ? 'ok' : 'muted'), K.whenText(c) + ' · ' + K.plural(c.entries, c.teamBased ? 'team' : 'participant') + ' entered'));
      if (c.warnings.length) card.appendChild(el('p', 'warn small', '⚠ ' + c.warnings.join(' ')));
      box.appendChild(card);
    });
  }

  function newContestDialog() {
    modal('New contest', (body, close, foot) => {
      const title = el('input', { type: 'text', maxlength: '100', placeholder: 'e.g. Fall Tournament — Team Round' });
      let format = 'guts';
      const cards = el('div', 'format-cards');
      (A.overview.formats || []).forEach((f) => {
        const card = el('button', { type: 'button', class: 'format-card' + (f.id === format ? ' selected' : '') }, [
          el('strong', null, f.label), el('span', 'muted small', FORMAT_HELP[f.id] || ''),
        ]);
        card.addEventListener('click', () => {
          format = f.id;
          cards.querySelectorAll('.format-card').forEach((x) => x.classList.toggle('selected', x === card));
        });
        cards.appendChild(card);
      });
      const err = el('p', { class: 'error', hidden: true });
      const create = el('button', { type: 'button', class: 'btn btn-primary', text: 'Create' });
      create.addEventListener('click', async () => {
        if (!title.value.trim()) { err.textContent = 'Give the contest a title.'; err.hidden = false; return; }
        const d = await attempt(() => api('admin.contest.save', { data: { title: title.value.trim(), format, rules: DEFAULT_RULES[format] } }, 0), create);
        if (d) { close(); go('#/contest/' + encodeURIComponent(d.id) + '/setup'); }
      });
      body.append(field('Title', title), el('label', null, 'Format'), cards,
        el('p', 'muted small', 'The format cannot be changed later (you can always make another contest). A new contest starts hidden, so you can set it up in peace.'), err);
      foot.append(el('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: close }), create);
      setTimeout(() => title.focus(), 30);
    });
  }

  // ====================================================================================
  // One contest: header, tabs
  // ====================================================================================
  const TAB_ORDER = [['setup', 'Setup'], ['problems', 'Problems'], ['participants', 'Participants & grades'], ['results', 'Results & export'], ['integrity', 'Integrity']];

  async function renderContest(box, id, tab) {
    if (!A.overview) await loadOverview();
    const d = await api('admin.contest.get', { contest: id });
    A.contest = d;
    const c = d.contest;
    $('#contest-name').textContent = c.title;
    document.title = c.title + ' — organizers';
    const paint = () => K.paintTimer(A.contest ? A.contest.contest : null);
    paint();
    const timer = setInterval(paint, 500);

    const head = el('div', 'contest-top', [
      el('div', null, [
        el('a', { class: 'muted small', href: '#/contests', text: '← All contests' }),
        el('h2', null, [c.title, badge(c.formatLabel, 'format-' + c.format), badge(c.listed ? 'open to participants' : 'hidden', c.listed ? 'on' : 'off')]),
        el('p', 'muted', K.shapeText(c) + ' · ' + stateLabel(c) + (c.startTime ? ' · ' + K.whenText(c) : '')),
      ]),
    ]);
    box.appendChild(head);
    const tabs = el('div', 'subtabs');
    TAB_ORDER.forEach((t) => {
      tabs.appendChild(el('a', { class: 'subtab' + (t[0] === tab ? ' active' : ''), href: '#/contest/' + encodeURIComponent(id) + '/' + t[0], text: t[1] }));
    });
    box.appendChild(tabs);
    const body = el('div');
    box.appendChild(body);

    let tabCleanup = null;
    let left = false;
    A.cleanup = () => { left = true; clearInterval(timer); if (tabCleanup) tabCleanup(); A.contest = null; };
    const impl = tab === 'setup' ? { render: renderSetup } : A.tabs[tab];
    if (!impl) { body.appendChild(el('div', 'card', 'Unknown tab.')); return; }
    const stop = await impl.render(body, d);
    if (left) { if (stop) stop(); } else tabCleanup = stop;       // the organizer may have moved on while this was loading
  }

  // ---------- Setup tab ----------
  const INTEGRITY_OPTIONS = [
    ['monitor', 'Record integrity events', 'Leaving the page (other tab, window or program), copy / paste / right-click on problems, print and screenshot shortcuts, devices used, reloads, long silences. Shown in the Integrity tab. Participants are told exactly what is recorded before they enter, and see a notice each time something is noted.'],
    ['blockCopy', 'Block copying the problems', 'Problem text cannot be selected, copied, dragged, right-clicked or printed (answer boxes stay normal).'],
    ['watermark', 'Watermark', 'The participant’s name, very faint, behind every problem — discourages sharing photos or screenshots.'],
    ['fullscreen', 'Require fullscreen', 'Participants must switch to fullscreen to see the problems; leaving it hides them and is recorded. Phones that cannot do fullscreen are let through and marked.'],
    ['keyboardLock', 'Keyboard lock in fullscreen', 'In Chrome and Edge, Alt+Tab, the Windows key and similar shortcuts stay inside the page while in fullscreen (holding Esc still leaves). Needs “Require fullscreen”. Other browsers ignore it.'],
    ['hideOnBlur', 'Hide problems when the window is not active', 'The problems blur whenever another window or program has the focus, so they cannot be read side by side with something else.'],
    ['shuffle', 'Different problem order for everyone', 'Each participant (or team) sees the problems in their own order, so “what did you get for number 4?” does not work. Your results always use the real numbering.'],
  ];
  const PRESETS = {
    off: { monitor: false, blockCopy: false, watermark: false, fullscreen: false, keyboardLock: false, hideOnBlur: false, shuffle: false },
    standard: { monitor: true, blockCopy: true, watermark: true, fullscreen: false, keyboardLock: false, hideOnBlur: false, shuffle: false },
    strict: { monitor: true, blockCopy: true, watermark: true, fullscreen: true, keyboardLock: true, hideOnBlur: true, shuffle: true },
  };

  async function renderSetup(body, d) {
    const c = d.contest;
    const id = c.id;
    const guts = c.format === 'guts';
    const reload = () => go('#/contest/' + encodeURIComponent(id) + '/setup');
    const save = async (data, extra, btn) => {
      const run = (more) => api('admin.contest.save', Object.assign({ contest: id, data }, extra, more), 0);
      try {
        if (btn) btn.disabled = true;
        let res;
        try { res = await run({}); } catch (err) {
          if (err.data && err.data.needConfirm === 'shrink') {
            const ok = await K.confirmBox('Delete problems?', err.message + ' Make the contest smaller anyway?', 'Delete them', true);
            if (!ok) return null;
            res = await run({ confirmShrink: true });
          } else throw err;
        }
        setDirty(false);
        return res;
      } catch (err) {
        if (!(err.data && (err.data.auth || err.data.setup))) K.toast(err.message, 'error', 7000);
        return null;
      } finally {
        if (btn) btn.disabled = false;
      }
    };

    if (d.warnings.length) {
      body.appendChild(el('div', 'card notice', [el('strong', null, 'Before this contest can run'), el('ul', null, d.warnings.map((w) => el('li', null, w)))]));
    }

    // ----- quick controls -----
    const quick = el('div', 'card');
    quick.appendChild(el('h3', null, 'Right now'));
    const line = el('p');
    const phase = c.phase || {};
    let now = stateLabel(c) + '.';
    if (c.state === 'before') now = 'Starts ' + K.fmtDate(c.startTime) + ' (your time).';
    if (c.state === 'running') now = 'Running — ends at ' + K.fmtTime(c.endTime) + '.';
    if (c.state === 'ended') now = 'Ended ' + K.fmtDate(c.endTime) + '.';
    line.append(now + ' ', c.listed ? 'Participants can see and enter it.' : el('strong', null, 'Hidden: participants cannot see it yet.'));
    quick.appendChild(line);
    const row = el('div', 'row wrap');
    const quickBtn = (label, data, confirmText, cls) => {
      const b = el('button', { type: 'button', class: 'btn btn-sm ' + (cls || ''), text: label });
      b.addEventListener('click', async () => {
        if (confirmText && !(await K.confirmBox(label + '?', confirmText, label))) return;
        if (await save(data, {}, b)) reload();
      });
      row.appendChild(b);
    };
    if (!c.listed) quickBtn('Open to participants', { listed: true }, null, 'btn-primary');
    else if (c.state !== 'running') quickBtn('Hide from participants', { listed: false });
    if (c.state === 'unscheduled' || c.state === 'before' || c.state === 'ended') {
      quickBtn('Start in 1 minute', { startIn: 60, listed: true }, c.state === 'ended'
        ? 'This contest already ran. Starting it again lets everyone continue from where they were (answers graded automatically at the end are reopened).'
        : 'The contest becomes visible (if it is hidden) and the problems are released to everyone in 60 seconds.');
    }
    if (c.state === 'running') {
      quickBtn('Add 5 minutes', { durationMinutes: c.durationMinutes + 5 });
      quickBtn('End now', { endNow: true }, 'The contest ends within the next minute. Answers typed but not submitted are collected automatically.', 'btn-danger');
    }
    if (c.state === 'ended' && c.options.results.mode === 'manual') {
      const b = el('button', { type: 'button', class: 'btn btn-sm ' + (c.resultsPublished ? '' : 'btn-primary'), text: c.resultsPublished ? 'Unpublish results' : 'Publish results' });
      b.addEventListener('click', async () => { if (await attempt(() => api('admin.publish', { contest: id, published: !c.resultsPublished }), b)) reload(); });
      row.appendChild(b);
    }
    quick.appendChild(row);
    const origin = location.origin;
    quick.appendChild(el('p', 'muted small', [
      'Link for participants: ', el('code', null, origin + '/?contest=' + id),
      ' · Leaderboard / results: ', el('code', null, origin + '/leaderboard?contest=' + id),
    ]));
    body.appendChild(quick);

    // ----- the form -----
    const form = el('form', { class: 'card form-grid', novalidate: true });
    const mark = () => setDirty(true);
    form.addEventListener('input', mark);
    form.addEventListener('change', mark);

    const title = el('input', { type: 'text', maxlength: '100', value: c.title });
    form.append(el('h3', null, 'Basics'), field('Title', title));

    const rounds = el('input', { type: 'number', min: '1', max: String(A.overview.limits.rounds), value: String(c.rounds) });
    const perRound = el('input', { type: 'number', min: '1', max: String(A.overview.limits.perRound), value: String(c.perRound) });
    const duration = el('input', { type: 'number', min: '1', max: String(A.overview.limits.minutes), value: String(c.durationMinutes) });
    const sizeRow = el('div', 'grid3');
    if (guts) sizeRow.append(field('Rounds', rounds), field('Problems per round', perRound));
    else sizeRow.append(field('Number of problems', perRound));
    sizeRow.append(field('Minutes', duration, guts ? 'For all rounds together.' : ''));
    form.append(sizeRow);

    const start = el('input', { type: 'datetime-local', value: toLocalInput(c.startTime) });
    const clear = el('button', { type: 'button', class: 'btn btn-sm', text: 'No start time yet', onclick: () => { start.value = ''; mark(); } });
    form.append(field('Start', el('div', 'row', [start, clear]),
      'In your time zone (' + timeZone() + '). Participants see it in theirs. The contest starts by itself; everyone’s clock runs from the server.'));

    form.append(el('h3', null, 'Who can get in'));
    const listed = checkbox('Open to participants', c.listed, 'Off = hidden: only you can see the contest while you set it up.');
    const passcode = el('input', { type: 'text', maxlength: '60', value: c.passcode, autocomplete: 'off', spellcheck: 'false' });
    form.append(listed, field('Contest passcode (optional)', passcode, 'If set, participants must type it once to enter this contest. Leave empty for none. Not case-sensitive.'));

    form.append(el('h3', null, 'Leaderboard and results'));
    const live = checkbox('Live leaderboard during the contest', c.options.liveLeaderboard, 'Team totals and rounds submitted, updating as teams submit. Nobody is told which answers were right.');
    if (guts) form.append(live);
    const r = c.options.results;
    const mode = select([['never', 'Never — participants see no results'], ['auto', 'Automatically, as soon as the contest ends'], ['manual', 'When I publish them (after checking the grades)']], r.mode);
    form.append(field('Show results after the contest', mode));
    const ranking = checkbox('Show the ranking (names and total scores)', r.ranking);
    const own = checkbox('Let participants see which of their own answers were right', r.own);
    const key = checkbox('…and show them the correct answers and solutions', r.key, 'Also shows problems of rounds they never reached.');
    const audience = select([['participants', 'Only logged-in people who took part'], ['public', 'Anyone with the link (no login)']], r.audience);
    const resBox = el('div', 'indent', [ranking, own, key, field('Who can see the leaderboard and ranking', audience,
      'With “anyone”, names on the leaderboard are public. For contests with children, “only people who took part” is the safer choice.')]);
    form.append(resBox);
    const syncResults = () => { resBox.classList.toggle('dim', mode.value === 'never' && !(guts && live.input.checked)); key.input.disabled = !own.input.checked; };
    mode.addEventListener('change', syncResults);
    own.input.addEventListener('change', syncResults);
    live.input.addEventListener('change', syncResults);
    syncResults();

    form.append(el('h3', null, 'Fair play'));
    const g = c.options.integrity;
    const boxes = {};
    const presetRow = el('div', 'row wrap', [el('span', 'muted small', 'Quick choice:')]);
    Object.keys(PRESETS).forEach((name) => {
      presetRow.appendChild(el('button', {
        type: 'button', class: 'btn btn-sm', text: name[0].toUpperCase() + name.slice(1),
        onclick: () => { Object.keys(boxes).forEach((k) => { boxes[k].input.checked = PRESETS[name][k] && !(k === 'shuffle' && guts); }); syncIntegrity(); mark(); },
      }));
    });
    form.append(presetRow);
    INTEGRITY_OPTIONS.forEach((o) => {
      if (o[0] === 'shuffle' && guts) return;
      boxes[o[0]] = checkbox(o[1], g[o[0]], o[2]);
      form.append(boxes[o[0]]);
    });
    const syncIntegrity = () => {
      boxes.keyboardLock.input.disabled = !boxes.fullscreen.input.checked;
      if (!boxes.fullscreen.input.checked) boxes.keyboardLock.input.checked = false;
    };
    boxes.fullscreen.input.addEventListener('change', syncIntegrity);
    syncIntegrity();
    form.append(el('p', 'muted small', [
      'Nothing here records screens, cameras, microphones or keystrokes. These are deterrents and hints, not proof: a second device is invisible to any website, and a video call or a notification looks the same as looking something up. ',
      el('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', text: 'What participants are told' }), '.',
    ]));

    form.append(el('h3', null, 'Your rules'));
    const rules = el('textarea', { rows: '5', maxlength: '20000' });
    rules.value = c.rules;
    const preview = el('div', 'problem-text preview-box');
    const paintRules = () => K.renderRichText(preview, rules.value || '(nothing yet)');
    rules.addEventListener('input', paintRules);
    paintRules();
    form.append(field('Shown to participants before they enter, together with how the format works', rules, 'Plain text; LaTeX between $…$ works.'), preview);

    const saveBtn = el('button', { type: 'submit', class: 'btn btn-primary btn-lg', text: 'Save changes' });
    form.append(el('div', 'form-actions', [saveBtn]));
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const integrity = {};
      Object.keys(boxes).forEach((k) => { integrity[k] = boxes[k].input.checked; });
      const data = {
        title: title.value.trim(),
        durationMinutes: Number(duration.value),
        perRound: Number(perRound.value),
        startTime: start.value ? new Date(start.value).getTime() : null,
        listed: listed.input.checked,
        passcode: passcode.value.trim(),
        rules: rules.value,
        options: {
          liveLeaderboard: guts ? live.input.checked : false,
          results: { mode: mode.value, ranking: ranking.input.checked, own: own.input.checked, key: key.input.checked, audience: audience.value },
          integrity,
        },
      };
      if (guts) data.rounds = Number(rounds.value);
      if (start.value && !Number.isFinite(data.startTime)) { K.toast('The start time is not valid.', 'error'); return; }
      const res = await save(data, {}, saveBtn);
      if (res) { K.toast(res.reopened ? 'Saved. The contest is running again, so ' + K.plural(res.reopened, 'automatically collected round') + ' were reopened.' : 'Saved.'); reload(); }
    });
    body.appendChild(form);

    // ----- copy / reset / delete -----
    const danger = el('div', 'card');
    danger.appendChild(el('h3', null, 'Copy, reset, delete'));
    const drow = el('div', 'row wrap');
    const dup = el('button', { type: 'button', class: 'btn btn-sm', text: 'Duplicate this contest' });
    dup.addEventListener('click', async () => {
      const res = await attempt(() => api('admin.contest.duplicate', { contest: id }, 0), dup);
      if (res) { K.toast('Copied (hidden, not scheduled, no participants).'); go('#/contest/' + encodeURIComponent(res.id) + '/setup'); }
    });
    const reset = el('button', { type: 'button', class: 'btn btn-sm', text: 'Remove all participants and answers' });
    reset.addEventListener('click', async () => {
      if (!(await confirmTyped('Remove all participants?', 'Everyone’s answers, scores and integrity records for “' + c.title + '” are deleted. The problems and settings stay. Useful after a rehearsal. This cannot be undone.', id, 'Remove'))) return;
      if (await attempt(() => api('admin.contest.reset', { contest: id, confirm: id }, 0), reset)) { K.toast('All participants removed.'); reload(); }
    });
    const del = el('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Delete contest' });
    del.addEventListener('click', async () => {
      if (!(await confirmTyped('Delete this contest?', 'The contest “' + c.title + '” is deleted with its problems, answers and results. This cannot be undone. Export the results first if you need them.', id))) return;
      if (await attempt(() => api('admin.contest.delete', { contest: id, confirm: id }, 0), del)) { setDirty(false); K.toast('Contest deleted.'); go('#/contests'); }
    });
    drow.append(dup, reset, del);
    danger.appendChild(drow);
    body.appendChild(danger);
    return () => setDirty(false);
  }

  // ====================================================================================
  // People: accounts and teams
  // ====================================================================================
  async function renderPeople(box) {
    if (!A.overview) await loadOverview();
    const d = await api('admin.people');
    const reload = () => go('#/people');
    box.appendChild(el('div', 'home-head', [
      el('h2', null, 'People'),
      el('div', 'row wrap', [
        el('button', { type: 'button', class: 'btn', text: 'New team', onclick: () => teamDialog(null, d, reload) }),
        el('button', { type: 'button', class: 'btn btn-primary', text: 'Add people', onclick: () => addPeopleDialog(reload) }),
      ]),
    ]));
    const s = A.overview.settings;
    box.appendChild(el('p', 'muted', [
      s.signup === 'closed' ? 'Sign-up is closed: you create every account here.' : s.signup === 'code' ? 'Participants can sign up themselves with the registration code.' : 'Anyone can sign up themselves.',
      ' ', el('a', { href: '#/settings', text: 'Change' }),
    ]));

    // accounts
    const search = el('input', { type: 'search', placeholder: 'Search name, username or team' });
    const table = el('table');
    const paint = () => {
      const qv = search.value.trim().toLowerCase();
      const rows = d.users.filter((u) => !qv || (u.name + ' ' + u.username + ' ' + u.team + ' ' + u.email).toLowerCase().includes(qv));
      K.clear(table);
      table.appendChild(el('thead', null, [el('tr', null, ['Name', 'Username', s.emailMode !== 'off' ? 'Email' : null, 'Team', 'Account made by', 'Last seen', ''].filter((x) => x !== null).map((h) => el('th', null, h)))]));
      const tb = el('tbody');
      rows.slice(0, 500).forEach((u) => {
        tb.appendChild(el('tr', null, [
          el('td', null, u.name), el('td', null, u.username),
          s.emailMode !== 'off' ? el('td', null, u.email || '—') : null,
          el('td', null, u.team || '—'),
          el('td', null, u.createdBy === 'admin' ? 'organizer' : 'themselves'),
          el('td', null, u.lastSeen ? K.fmtDate(u.lastSeen) : 'never'),
          el('td', 'num', [el('button', { type: 'button', class: 'btn btn-sm', text: 'Edit', onclick: () => userDialog(u, d, reload) })]),
        ]));
      });
      if (!rows.length) tb.appendChild(el('tr', null, [el('td', { class: 'muted', colSpan: 7, text: d.users.length ? 'Nobody matches.' : 'No accounts yet.' })]));
      table.appendChild(tb);
    };
    search.addEventListener('input', paint);
    paint();
    box.appendChild(el('div', 'card', [
      el('div', 'card-head', [el('h3', null, 'Accounts (' + d.users.length + ')'), el('div', 'row', [search,
        el('button', { type: 'button', class: 'btn btn-sm', text: 'Export', onclick: (ev) => exportPeople(ev.currentTarget) })])]),
      el('div', 'table-wrap', [table]),
    ]));

    // teams
    const tt = el('table');
    tt.appendChild(el('thead', null, [el('tr', null, ['Team', 'Team code', 'Members', 'Contests entered', ''].map((h) => el('th', null, h)))]));
    const tb = el('tbody');
    d.teams.forEach((t) => {
      const members = d.users.filter((u) => u.teamId === t.id).map((u) => u.name + (u.id === t.captainId ? ' (captain)' : ''));
      tb.appendChild(el('tr', null, [
        el('td', null, t.name), el('td', null, [el('code', null, t.code)]), el('td', null, members.join(', ') || '—'), el('td', 'num', String(t.entries)),
        el('td', 'num', [el('button', { type: 'button', class: 'btn btn-sm', text: 'Edit', onclick: () => teamDialog(t, d, reload) })]),
      ]));
    });
    if (!d.teams.length) tb.appendChild(el('tr', null, [el('td', { class: 'muted', colSpan: 5, text: 'No teams yet. Participants create teams themselves, or you can make them here.' })]));
    tt.appendChild(tb);
    box.appendChild(el('div', 'card', [el('h3', null, 'Teams (' + d.teams.length + ')'), el('div', 'table-wrap', [tt])]));
  }

  async function exportPeople(btn) {
    const d = await attempt(() => api('admin.export', { people: true, tz: timeZone() }), btn);
    if (!d) return;
    window.Sheets.download('people.xlsx', window.Sheets.toXlsx([d.tables.people]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  }

  function userDialog(u, d, reload) {
    modal('Edit ' + u.name, (body, close, foot) => {
      const name = el('input', { type: 'text', maxlength: '60', value: u.name });
      const username = el('input', { type: 'text', maxlength: '24', value: u.username, autocapitalize: 'off', spellcheck: 'false' });
      const email = el('input', { type: 'email', maxlength: '120', value: u.email });
      const team = select([['', '— no team —']].concat(d.teams.map((t) => [String(t.id), t.name])), u.teamId ? String(u.teamId) : '');
      const out = el('p', { class: 'ok', hidden: true });
      body.append(field('Name', name), field('Username', username), field('Email (optional)', email), field('Team', team, 'Moving someone here works even while a contest is running.'), out);
      const savePw = el('button', { type: 'button', class: 'btn btn-sm', text: 'Reset password' });
      savePw.addEventListener('click', async () => {
        const res = await attempt(() => api('admin.user.update', { id: u.id, password: true }, 0), savePw);
        if (res) { out.textContent = 'New password for ' + u.username + ': ' + res.password + '  (shown only now — pass it on; they can change it under “My account”).'; out.hidden = false; }
      });
      const del = el('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Delete account' });
      del.addEventListener('click', async () => {
        if (!(await K.confirmBox('Delete ' + u.name + '?', 'The account is deleted together with this person’s individual results and integrity records. Results of teams they were on stay. This cannot be undone.', 'Delete', true))) return;
        if (await attempt(() => api('admin.user.delete', { id: u.id }, 0), del)) { close(); K.toast('Account deleted.'); reload(); }
      });
      body.append(el('div', 'row wrap', [savePw, del]));
      const save = el('button', { type: 'button', class: 'btn btn-primary', text: 'Save' });
      save.addEventListener('click', async () => {
        const res = await attempt(() => api('admin.user.update', { id: u.id, name: name.value, username: username.value.trim(), email: email.value.trim(), teamId: team.value ? Number(team.value) : null }, 0), save);
        if (res) { close(); K.toast('Saved.'); reload(); }
      });
      foot.append(el('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: close }), save);
    }, { small: true });
  }

  function teamDialog(t, d, reload) {
    modal(t ? 'Edit team' : 'New team', (body, close, foot) => {
      const name = el('input', { type: 'text', maxlength: '40', value: t ? t.name : '' });
      body.append(field('Team name', name));
      let captain = null;
      if (t) {
        const members = d.users.filter((u) => u.teamId === t.id);
        if (members.length) {
          captain = select(members.map((u) => [String(u.id), u.name]), String(t.captainId || members[0].id));
          body.append(field('Captain', captain, 'The captain can rename the team and remove members.'));
        }
        body.append(el('p', null, ['Team code: ', el('code', 'big', t.code)]));
        const code = el('button', { type: 'button', class: 'btn btn-sm', text: 'New team code' });
        code.addEventListener('click', async () => { if (await attempt(() => api('admin.team.update', { id: t.id, newCode: true }, 0), code)) { close(); reload(); } });
        const del = el('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Delete team' });
        del.addEventListener('click', async () => {
          try {
            await api('admin.team.delete', { id: t.id }, 0);
          } catch (err) {
            if (!(err.data && err.data.needConfirm === 'team')) { K.toast(err.message, 'error'); return; }
            if (!(await K.confirmBox('Delete ' + t.name + '?', err.message + ' The members keep their accounts.', 'Delete team and results', true))) return;
            if (!(await attempt(() => api('admin.team.delete', { id: t.id, confirm: true }, 0), del))) return;
          }
          close(); K.toast('Team deleted.'); reload();
        });
        body.append(el('div', 'row wrap', [code, del]));
      }
      const save = el('button', { type: 'button', class: 'btn btn-primary', text: t ? 'Save' : 'Create' });
      save.addEventListener('click', async () => {
        const res = await attempt(() => (t
          ? api('admin.team.update', Object.assign({ id: t.id, name: name.value }, captain ? { captainId: Number(captain.value) } : {}), 0)
          : api('admin.team.create', { name: name.value }, 0)), save);
        if (res) { close(); K.toast('Saved.'); reload(); }
      });
      foot.append(el('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: close }), save);
      setTimeout(() => name.focus(), 30);
    }, { small: true });
  }

  function addPeopleDialog(reload) {
    modal('Add people', (body, close, foot) => {
      const ta = el('textarea', { rows: '9', class: 'code', placeholder: 'Sam Taylor\nRiley Chen, , , Night Owls\nJordan Lee, jlee, mypassword, Night Owls' });
      const err = el('p', { class: 'error', hidden: true });
      body.append(
        el('p', null, 'One person per line: name, then optionally username, password, team and email, separated by commas (or paste rows straight from a spreadsheet). Usernames and passwords you leave out are made up for you; teams that do not exist yet are created.'),
        ta, err);
      const create = el('button', { type: 'button', class: 'btn btn-primary', text: 'Create accounts' });
      create.addEventListener('click', async () => {
        const rows = window.TexImport.parseDelimited(ta.value).map((r) => r.map((x) => String(x).trim()));
        const users = rows.filter((r) => r[0] && !/^name$/i.test(r[0])).map((r) => ({ name: r[0], username: r[1] || '', password: r[2] || '', team: r[3] || '', email: r[4] || '' }));
        if (!users.length) { err.textContent = 'Type at least one name.'; err.hidden = false; return; }
        err.hidden = true;
        create.disabled = true;
        try {
          const res = await api('admin.users.create', { users }, 0);
          close();
          credentialsDialog(res.created, reload);
        } catch (e) {
          if (!(e.data && (e.data.auth || e.data.setup))) { err.textContent = e.message; err.hidden = false; }
        } finally {
          create.disabled = false;
        }
      });
      foot.append(el('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: close }), create);
      setTimeout(() => ta.focus(), 30);
    });
  }

  function credentialsDialog(created, reload) {
    const table = { name: 'accounts', title: 'New accounts', header: ['Name', 'Username', 'Password', 'Team'], text: [0, 1, 2, 3], rows: created.map((u) => [u.name, u.username, u.password, u.team]) };
    modal(K.plural(created.length, 'account') + ' created', (body, close, foot) => {
      body.append(el('p', null, [el('strong', null, 'Save these now.'), ' The passwords are shown only this once; afterwards you can only reset them.']));
      const t = el('table');
      t.appendChild(el('thead', null, [el('tr', null, table.header.map((h) => el('th', null, h)))]));
      t.appendChild(el('tbody', null, created.map((u) => el('tr', null, [el('td', null, u.name), el('td', null, [el('code', null, u.username)]), el('td', null, [el('code', null, u.password)]), el('td', null, u.team || '—')]))));
      body.append(el('div', 'table-wrap', [t]));
      foot.append(
        el('button', { type: 'button', class: 'btn', text: 'Copy for a spreadsheet', onclick: async () => { K.toast((await window.Sheets.copy(window.Sheets.toTsv(table, true))) ? 'Copied. Paste into a spreadsheet.' : 'Could not copy — select the table by hand.'); } }),
        el('button', { type: 'button', class: 'btn', text: 'Download .xlsx', onclick: () => window.Sheets.download('new-accounts.xlsx', window.Sheets.toXlsx([table]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') }),
        el('button', { type: 'button', class: 'btn btn-primary', text: 'Done', onclick: close }));
    }, { sticky: true, onClose: reload });
  }

  // ====================================================================================
  // Site settings
  // ====================================================================================
  async function renderSettings(box) {
    const ov = await loadOverview();
    const s = ov.settings;
    const reload = () => go('#/settings');
    box.appendChild(el('h2', null, 'Settings'));
    const form = el('form', { class: 'card form-grid', novalidate: true });
    form.addEventListener('input', () => setDirty(true));
    form.addEventListener('change', () => setDirty(true));

    const siteName = el('input', { type: 'text', maxlength: '80', value: s.siteName });
    const orgName = el('input', { type: 'text', maxlength: '120', value: s.organizerName, placeholder: 'Your name or your club’s name' });
    const orgContact = el('input', { type: 'text', maxlength: '200', value: s.organizerContact, placeholder: 'An email address parents can write to' });
    form.append(el('h3', null, 'The site'), field('Site name', siteName, 'Shown at the top of every page.'),
      field('Organizer', orgName, 'Shown on the privacy page as the person or group responsible for the site.'),
      field('Contact for questions about data', orgContact, 'Shown on the privacy page, so participants and parents know whom to ask to see, correct or delete information.'));

    form.append(el('h3', null, 'Accounts'));
    const signup = select([
      ['closed', 'Only I create accounts (People → Add people)'],
      ['code', 'People sign up themselves, with a registration code I give them'],
      ['open', 'Anyone who finds the site can sign up'],
    ], s.signup);
    const code = el('input', { type: 'text', maxlength: '60', value: s.signupCode, autocomplete: 'off', spellcheck: 'false' });
    const codeField = field('Registration code', code, 'Give it only to the people taking part (and collect parents’ permission first if they are under 13).');
    const nameHint = el('input', { type: 'text', maxlength: '200', value: s.nameHint });
    const emailMode = select([['off', 'Do not ask for an email address'], ['optional', 'Ask, but optional'], ['required', 'Required']], s.emailMode);
    const emailLabel = el('input', { type: 'text', maxlength: '80', value: s.emailLabel });
    const emailLabelField = field('What the email box is called', emailLabel, 'For children, ask for a parent’s or coach’s address rather than the child’s own.');
    const permission = checkbox('At sign-up, require ticking “I am 13 or older, or my parent or guardian has said I may take part”', s.requirePermission);
    const maxTeam = el('input', { type: 'number', min: '0', max: '50', value: String(s.maxTeamSize) });
    form.append(field('Who can create accounts', signup), codeField, permission,
      field('Hint under “Your name” at sign-up', nameHint, 'For example: “First name and last initial”, if you would rather not collect full names.'),
      field('Email', emailMode), emailLabelField,
      field('Largest team size', maxTeam, '0 = no limit.'));
    const syncAccounts = () => { codeField.hidden = signup.value !== 'code'; emailLabelField.hidden = emailMode.value === 'off'; permission.hidden = signup.value === 'closed'; };
    signup.addEventListener('change', syncAccounts);
    emailMode.addEventListener('change', syncAccounts);
    syncAccounts();

    form.append(el('h3', null, 'How long things are kept'));
    const keepInt = el('input', { type: 'number', min: '0', max: '3650', value: String(s.retainIntegrityDays) });
    const keepAcc = el('input', { type: 'number', min: '0', max: '3650', value: String(s.retainAccountDays) });
    form.append(el('div', 'grid3', [
      field('Integrity records: days after a contest ends', keepInt, '0 = keep until I delete them.'),
      field('Accounts: days without being used', keepAcc, '0 = keep until I delete them. Deleting an account deletes its individual results.'),
    ]));
    if (ov.accountsExpiringSoon) form.append(el('p', 'warn small', K.plural(ov.accountsExpiringSoon, 'account') + ' will be deleted within 30 days because of this setting. Export what you need first.'));
    const extra = el('textarea', { rows: '3', maxlength: '4000' });
    extra.value = s.privacyExtra;
    form.append(field('Anything to add to the privacy page (optional)', extra), el('p', 'muted small', [
      'The ', el('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', text: 'privacy page' }),
      ' is written from these settings and includes a permission form for parents to print and sign.',
    ]));

    const saveBtn = el('button', { type: 'submit', class: 'btn btn-primary btn-lg', text: 'Save settings' });
    form.append(el('div', 'form-actions', [saveBtn]));
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const settings = {
        siteName: siteName.value, organizerName: orgName.value, organizerContact: orgContact.value,
        signup: signup.value, signupCode: code.value.trim(), nameHint: nameHint.value,
        emailMode: emailMode.value, emailLabel: emailLabel.value, requirePermission: permission.input.checked,
        maxTeamSize: Number(maxTeam.value), retainIntegrityDays: Number(keepInt.value), retainAccountDays: Number(keepAcc.value),
        privacyExtra: extra.value,
      };
      if (await attempt(() => api('admin.settings.save', { settings }, 0), saveBtn)) { setDirty(false); K.toast('Settings saved.'); reload(); }
    });
    box.appendChild(form);

    // spreadsheet key
    const keyCard = el('div', 'card');
    keyCard.append(el('h3', null, 'Live links for Google Sheets'),
      el('p', null, s.exportKey
        ? 'Switched on. Each contest’s “Results & export” tab lists =IMPORTDATA(…) formulas that keep a Google Sheet up to date by themselves.'
        : 'Switched off. Switch it on to get =IMPORTDATA(…) formulas (under each contest’s “Results & export” tab) that keep a Google Sheet up to date by themselves.'),
      el('p', 'muted small', 'These links contain a secret key instead of your password. Anyone who has a link can read that contest’s results, so treat sheets that use them as private. Making a new key or switching off stops every old link.'));
    const krow = el('div', 'row wrap');
    const keyBtn = (label, value, cls) => {
      const b = el('button', { type: 'button', class: 'btn btn-sm ' + (cls || ''), text: label });
      b.addEventListener('click', async () => { if (await attempt(() => api('admin.settings.save', { exportKey: value }, 0), b)) reload(); });
      krow.appendChild(b);
    };
    if (s.exportKey) { keyBtn('Make a new key (old links stop working)', 'new'); keyBtn('Switch off', 'off'); } else keyBtn('Switch on', 'new', 'btn-primary');
    keyCard.appendChild(krow);
    box.appendChild(keyCard);

    // cleanup / danger
    const danger = el('div', 'card');
    danger.appendChild(el('h3', null, 'Deleting data'));
    const run = el('button', { type: 'button', class: 'btn btn-sm', text: 'Run the automatic clean-up now' });
    run.addEventListener('click', async () => {
      const res = await attempt(() => api('admin.purge', {}, 0), run);
      if (res) K.toast('Removed: ' + K.plural(res.removed.events, 'integrity record') + ', ' + K.plural(res.removed.users, 'account') + ', ' + K.plural(res.removed.teams, 'empty team') + '.', '', 8000);
    });
    const wipe = el('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Delete all participants' });
    wipe.addEventListener('click', async () => {
      if (!(await confirmTyped('Delete all participants?', 'Every account and team is deleted, with all answers, results and integrity records of every contest. Contests, problems and these settings stay. Do this when a season is over. This cannot be undone.', 'DELETE EVERYONE'))) return;
      if (await attempt(() => api('admin.deleteAll', { confirm: 'DELETE EVERYONE' }, 0), wipe)) { K.toast('All participants deleted.'); reload(); }
    });
    danger.append(el('p', 'muted small', 'The clean-up applies the “how long things are kept” settings above; it also runs by itself about twice a day whenever the site is being used.'), el('div', 'row wrap', [run, wipe]));
    box.appendChild(danger);

    box.appendChild(el('p', 'muted small', 'Database: connected through ' + (ov.database || '?') + ' · The admin password is the ADMIN_PASSWORD environment variable of the Vercel project (change it there, then redeploy).'));
    A.cleanup = () => setDirty(false);
  }

  // ---------- start ----------
  async function start() {
    try {
      await loadOverview();
    } catch (err) {
      if (err.data && (err.data.auth || err.data.setup)) return;
      $('#setup-error').textContent = err.message;
      $('#setup-error').hidden = false;
      $('#setup-database').hidden = true;
      $('#setup-password').hidden = true;
      $('#setup-intro').textContent = 'The server could not be reached:';
      K.showView('setup');
      return;
    }
    currentHash = null;
    await route();
  }

  async function init() {
    $('#login-form').addEventListener('submit', onLogin);
    $('#setup-retry').addEventListener('click', () => window.location.reload());
    $('#logout-btn').addEventListener('click', () => { setToken(''); setDirty(false); A.overview = null; showLogin(); });
    window.addEventListener('hashchange', route);
    K.showView('loading');
    if (token()) { await start(); return; }
    // Not logged in: find out whether the site is set up at all, so the right instructions are shown.
    try {
      const d = await K.api({ action: 'status' }, 1);
      if (!d.ok && d.setup) { showSetup(d); return; }
      const probe = await K.api({ action: 'admin.overview' }, 0);
      if (probe.setup) { showSetup(probe); return; }
    } catch (err) { /* the login form will show the problem */ }
    showLogin();
  }

  Object.assign(A, { api, attempt, field, checkbox, select, modal, confirmTyped, badge, stateLabel, timeZone, setDirty, go, el, K });
  document.addEventListener('DOMContentLoaded', init);
  return A;
})();
