/* Participant page (index.html): accounts, teams, the list of contests, and playing a contest.
   Shared helpers live in common.js, the integrity monitor in monitor.js. */
(function () {
  'use strict';

  const K = window.Kit;
  const M = window.Monitor;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const el = K.el;

  const START_JITTER_MS = 3000;          // spread out the burst of requests at the start time
  const STATUS_POLL_MS = 45000;          // re-sync the clock and schedule with the server
  const HOME_REFRESH_MS = 30000;         // refresh "my team" and the contest list while on the home page
  const SYNC_POLL_MS = 6000;             // how often a device asks the server for what teammates typed...
  const SYNC_POLL_JITTER_MS = 2000;      // ...plus up to this much random delay, so devices don't all call at once
  const SYNC_SOLO_FACTOR = 2;            // ...and this many times slower until another device has been seen
  const SYNC_SAVE_DELAY_MS = 1000;       // pause after typing before the answers are sent
  const SYNC_RETRY_MS = 4000;            // retry delay after a failed sync
  const ACTIVE_TYPING_MS = 2500;         // never overwrite a box someone on this device is typing in
  const IDLE_MS = 10000;                 // "this device has not been typed on for a while"
  const PASSIVE_SUBMIT_DELAY_MS = 3000;  // at time-up, an idle device lets the teammate who is typing submit first
  const PRE_SUBMIT_SYNC_MS = 2500;       // most a time-up sync may delay the automatic submit (the grace period is 20 s)
  const CONFIRM_SYNC_MS = 4000;          // most the sync before / after the confirm dialog may take
  const MIN_PASSWORD_LENGTH = 6;
  const PREVIEW_PLACEHOLDER = 'Your answer appears here as you type';
  const OFFLINE_TEXT = 'Not saved — can’t reach the server. Your answers are kept on this device and will be sent automatically.';
  const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,23}$/i;
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const DEVICE = K.deviceId();

  const app = {
    site: null,             // public site settings
    user: null,             // the logged-in account
    team: null,
    contests: [],           // every open contest, with `my` (where I stand) once logged in
    mode: 'login',          // auth form: 'login' | 'signup'
    contestId: null,        // the contest that is open right now (null = home page)
    info: null,             // latest data for the open contest
    inputs: [],             // answer boxes, by problem position (not by where they are on screen)
    labels: [],             // what each problem is called on screen ("Problem 3")
    entering: null,         // contest shown in the "enter" dialog
    submitting: false,
    startRequested: false,  // we have asked the server for the problems after the start time
    timeUpHandled: false,
    autoSubmittedRound: null,
    sync: null,             // live answer-sync state for the open round (see "shared answers" below)
    lastEditAt: 0,          // when anyone last typed in an answer box on this device
    otherSeen: false,       // another device has written to these answers
    confirmedAnswers: [],   // what the confirm dialog showed, to notice changes made before Submit is pressed
    homeTimer: null,
  };

  const teamBased = () => !!(app.info && app.info.teamBased);
  const multiRound = () => !!(app.info && app.info.rounds > 1);
  const auth = () => ({ token: K.getToken() });
  const inContest = () => ({ token: K.getToken(), contest: app.contestId });

  // ---------- local storage of typed answers ----------
  // Typed answers are also kept on the device, so a refresh (or a lost connection) never loses them.
  // Stored as { a: [answers], d: [true where the text has not reached the server yet], t: [when each was typed] }.
  const draftKey = (round) => 'contest.draft.' + app.contestId + '.' + (app.user ? app.user.id : '') + '.' + round;
  function saveDraft(round, answers, dirty, edited) {
    K.store.set(draftKey(round), JSON.stringify({ a: answers, d: dirty || [], t: edited || [] }));
  }
  function loadDraft(round) {
    const raw = K.store.json(draftKey(round));
    if (raw && Array.isArray(raw.a)) return { a: raw.a, d: Array.isArray(raw.d) ? raw.d : [], t: Array.isArray(raw.t) ? raw.t : [] };
    return { a: [], d: [], t: [] };
  }
  function clearDraft(round) { K.store.del(draftKey(round)); }

  // ---------- header ----------
  function setHeader(title) {
    $('#contest-name').textContent = title;
    document.title = title;
  }

  function setTopbar() {
    const inC = !!app.contestId;
    $('#timer-wrap').hidden = !inC;
    $('#home-btn').hidden = !inC;
    $('#rules-btn').hidden = !inC;
    $('#logout-btn').hidden = !app.user || inC;
    const lb = $('#leaderboard-link');
    lb.hidden = !(inC && app.info && app.info.leaderboardNow);
    if (inC) lb.href = 'leaderboard.html?contest=' + encodeURIComponent(app.contestId);
  }

  function setUrl(contestId) {
    try { history.replaceState(null, '', contestId ? '?contest=' + encodeURIComponent(contestId) : location.pathname); } catch (e) { /* ignore */ }
  }

  // ====================================================================================
  // Log in / sign up
  // ====================================================================================
  function setAuthError(msg) {
    const e = $('#auth-error');
    e.textContent = msg || '';
    e.hidden = !msg;
  }

  function setMode(mode) {
    const site = app.site || {};
    if (mode === 'signup' && site.signup === 'closed') mode = 'login';
    app.mode = mode;
    const signup = mode === 'signup';
    $('#tab-login').setAttribute('aria-selected', String(!signup));
    $('#tab-signup').setAttribute('aria-selected', String(signup));
    $('#auth-tabs').hidden = site.signup === 'closed';
    $('#name-wrap').hidden = !signup;
    $('#username-hint').hidden = !signup;
    $('#confirm-wrap').hidden = !signup;
    $('#consent-wrap').hidden = !signup;
    $('#permission-wrap').hidden = !site.requirePermission;
    $('#code-wrap').hidden = !(signup && site.signup === 'code');
    $('#email-wrap').hidden = !(signup && site.emailMode && site.emailMode !== 'off');
    $('#email-label').textContent = site.emailLabel || 'Email';
    $('#email-optional').hidden = site.emailMode === 'required';
    $('#name-hint').textContent = site.nameHint || '';
    $('#password-input').autocomplete = signup ? 'new-password' : 'current-password';
    $('#auth-btn').textContent = signup ? 'Create account' : 'Log in';
    $('#auth-intro').textContent = signup
      ? 'Everyone makes their own account. For team rounds you then create a team, or join a teammate’s team with its code.'
      : (site.signup === 'closed'
        ? 'Log in with the username and password the organizers gave you.'
        : 'Log in with your username and password. New here? Choose Sign up.');
    $('#auth-foot').textContent = signup ? '' : 'Forgot your password? Ask the organizers to reset it.';
    setAuthError('');
  }

  function renderAuth() {
    stopHome();
    app.contestId = null;
    setHeader((app.site && app.site.siteName) || 'Contests');
    setTopbar();
    setMode(app.mode);
    K.showView('auth');
  }

  async function onAuthSubmit(ev) {
    ev.preventDefault();
    const signup = app.mode === 'signup';
    const site = app.site || {};
    const username = $('#username-input').value.trim();
    const password = $('#password-input').value;
    const payload = { action: signup ? 'signup' : 'login', username, password };
    if (!username) { setAuthError('Please enter your username.'); return; }
    if (!password) { setAuthError('Please enter your password.'); return; }
    if (signup) {
      const name = $('#name-input').value.trim().replace(/\s+/g, ' ');
      const confirm = $('#confirm-input').value;
      const email = $('#email-input').value.trim();
      if (!name) { setAuthError('Please enter your name.'); return; }
      if (!USERNAME_RE.test(username)) { setAuthError('Usernames are 3–24 characters: letters, numbers, dots, dashes or underscores (no spaces).'); return; }
      if (password.length < MIN_PASSWORD_LENGTH) { setAuthError(`Please choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`); return; }
      if (confirm !== password) { setAuthError('The two passwords do not match.'); return; }
      if (site.emailMode === 'required' && !EMAIL_RE.test(email)) { setAuthError('Please enter a valid email address.'); return; }
      if (site.emailMode === 'optional' && email && !EMAIL_RE.test(email)) { setAuthError('That email address does not look right.'); return; }
      if (site.signup === 'code' && !$('#code-input').value.trim()) { setAuthError('Please enter the registration code the organizers gave you.'); return; }
      if (!$('#agree-input').checked) { setAuthError('Please tick the box to confirm you have read what this site records.'); return; }
      if (site.requirePermission && !$('#permission-input').checked) { setAuthError('Please confirm that you are 13 or older, or that a parent or guardian has given permission.'); return; }
      Object.assign(payload, { name, confirm, email, code: $('#code-input').value.trim(), agree: true, permission: $('#permission-input').checked });
    }
    setAuthError('');
    const btn = $('#auth-btn');
    btn.disabled = true;
    btn.textContent = signup ? 'Creating account…' : 'Logging in…';
    try {
      // No automatic retries for sign-up: a repeated request would find the username already taken.
      const d = await K.api(payload, signup ? 0 : 3);
      if (!d.ok) { setAuthError(d.error || (signup ? 'Sign-up failed.' : 'Login failed.')); return; }
      K.setToken(d.token);
      ['#password-input', '#confirm-input', '#code-input'].forEach((s) => { $(s).value = ''; });
      await enterSite(signup ? 'Welcome! Your account is ready.' : '');
    } catch (err) {
      setAuthError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = app.mode === 'signup' ? 'Create account' : 'Log in';
    }
  }

  function logout() {
    stopSync();
    M.stop();
    stopHome();
    K.setToken('');
    app.user = null;
    app.team = null;
    app.contestId = null;
    app.info = null;
    ['#username-input', '#password-input', '#confirm-input', '#name-input', '#email-input', '#code-input'].forEach((s) => { $(s).value = ''; });
    $('#agree-input').checked = false;
    $('#permission-input').checked = false;
    setUrl(null);
    app.mode = 'login';
    renderAuth();
  }

  /** Something told us the login is no longer valid. */
  function sessionLost(msg) {
    logout();
    setAuthError(msg || 'Please log in again.');
  }

  // ====================================================================================
  // Home: my team and the contests
  // ====================================================================================
  async function loadMe() {
    const d = await K.api(Object.assign({ action: 'me' }, auth()));
    if (!d.ok) {
      if (d.auth) { sessionLost(d.error); return null; }
      throw new Error(d.error || 'The server returned an error.');
    }
    app.site = d.site;
    app.user = d.user;
    app.team = d.team;
    app.contests = d.contests || [];
    return d;
  }

  // After logging in (or reloading): go to the contest in the address bar, or to the home page.
  async function enterSite(welcome) {
    const d = await loadMe();
    if (!d) return;
    const wanted = K.urlParam('contest');
    const c = wanted && app.contests.find((x) => x.id === wanted.toLowerCase());
    if (c && c.my.entered) {
      try { await loadContest(c.id); return; } catch (err) { K.toast(err.message, 'error'); }
    }
    showHome();
    if (welcome) K.toast(welcome);
    if (c && !c.my.entered && c.state !== 'ended') openEnter(c);
  }

  function stopHome() { clearInterval(app.homeTimer); app.homeTimer = null; }

  function showHome() {
    stopSync();
    M.stop();
    app.contestId = null;
    app.info = null;
    setUrl(null);
    setHeader((app.site && app.site.siteName) || 'Contests');
    setTopbar();
    renderHome();
    K.showView('home');
    stopHome();
    app.homeTimer = setInterval(async () => {
      if (K.view() !== 'home' || document.hidden || anyModalOpen()) return;
      try { if (await loadMe()) renderHome(); } catch (err) { /* next time */ }
    }, HOME_REFRESH_MS);
  }

  const anyModalOpen = () => $$('.modal').some((x) => !x.hidden);

  // What state a contest is in right now, by the (server-synced) clock — so cards flip at the start time without a reload.
  function liveState(c) {
    if (!c.startTime) return 'unscheduled';
    const t = K.now();
    return t < c.startTime ? 'before' : t < c.endTime ? 'running' : 'ended';
  }

  function setTeamError(msg) {
    ['#team-error', '#team-error2'].forEach((s) => { const e = $(s); e.textContent = msg || ''; e.hidden = !msg; });
  }

  function renderTeam() {
    const t = app.team;
    $('#team-none').hidden = !!t;
    $('#team-some').hidden = !t;
    if (!t) return;
    $('#team-name').textContent = t.name;
    const max = app.site && app.site.maxTeamSize;
    $('#team-size').textContent = '· ' + K.plural(t.members.length, 'member') + (max ? ' (up to ' + max + ')' : '');
    $('#team-code').textContent = t.code;
    const list = K.clear($('#team-members'));
    t.members.forEach((mb) => {
      const li = el('li', null, [
        el('span', null, mb.name + (mb.you ? ' (you)' : '')),
        mb.captain ? el('span', 'badge', 'captain') : null,
      ]);
      if (t.isCaptain && !mb.you && !t.locked) {
        li.appendChild(el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Remove', onclick: () => teamAction('team.kick', { userId: mb.id }, `Remove ${mb.name} from the team?`, 'Remove') }));
      }
      list.appendChild(li);
    });
    $('#team-locked').hidden = !t.locked;
    $('#team-rename-btn').hidden = !t.isCaptain || t.locked;
    $('#team-newcode-btn').hidden = !t.isCaptain;
    $('#team-leave-btn').hidden = t.locked;
  }

  async function teamAction(action, payload, confirmText, yesLabel) {
    if (confirmText && !(await K.confirmBox('Are you sure?', confirmText, yesLabel || 'Yes'))) return;
    setTeamError('');
    try {
      const d = await K.api(Object.assign({ action }, payload || {}, auth()), 0);
      if (!d.ok) {
        if (d.auth) { sessionLost(d.error); return; }
        setTeamError(d.error || 'That did not work.');
        return;
      }
      if (await loadMe()) renderHome();
    } catch (err) {
      setTeamError(err.message);
    }
  }

  function contestCard(c) {
    const state = liveState(c);
    const my = c.my || {};
    const card = el('div', 'card contest-card');
    const head = el('div', 'contest-head', [
      el('div', null, [el('span', 'contest-title', c.title), el('span', 'badge format-' + c.format, c.formatLabel)]),
      el('div', 'muted small', K.shapeText(c)),
    ]);
    card.appendChild(head);
    card.appendChild(el('p', 'contest-when ' + (state === 'running' ? 'ok' : 'muted'), K.whenText(Object.assign({}, c, { state }))));
    const actions = el('div', 'row wrap');
    const note = el('p', 'muted small');
    if (state !== 'ended') {
      if (my.entered) {
        const label = state === 'running' ? (my.finished ? 'Open' : 'Continue') : 'Open';
        actions.appendChild(el('button', { type: 'button', class: 'btn btn-primary', text: label, onclick: () => openContest(c.id) }));
        note.textContent = my.finished ? 'You have submitted everything.' : (state === 'running' ? 'You are in — keep going.' : 'You are in. The problems appear here at the start time.');
      } else if (my.needTeam) {
        actions.appendChild(el('button', { type: 'button', class: 'btn', text: 'Enter', disabled: true }));
        note.textContent = 'This is a team contest: create or join a team first (above).';
      } else {
        actions.appendChild(el('button', { type: 'button', class: 'btn btn-primary', text: state === 'running' ? 'Enter now' : 'Enter', onclick: () => openEnter(c) }));
        note.textContent = my.teamEntered ? 'Your team is already in — enter to join them.'
          : (state === 'running' ? 'This contest is running right now.' : (c.hasPasscode ? 'You will need the contest passcode from the organizers.' : 'You can enter now and wait for the start.'));
      }
    } else if (my.tookPart || my.entered) {
      note.textContent = c.resultsOut ? 'Results are out.' : (c.resultsMode === 'never' ? 'This contest is over.' : 'This contest is over. Results are not published yet.');
    } else {
      note.textContent = 'This contest is over.';
    }
    if (c.leaderboardNow || (c.resultsOut && (my.tookPart || my.entered))) {
      actions.appendChild(el('a', { class: 'btn btn-ghost', href: 'leaderboard.html?contest=' + encodeURIComponent(c.id), text: state === 'ended' ? 'Results' : 'Leaderboard' }));
    }
    if (actions.childNodes.length) card.appendChild(actions);
    if (note.textContent) card.appendChild(note);
    return card;
  }

  function renderHome() {
    $('#home-hello').textContent = app.user ? 'Hello, ' + app.user.name + '!' : 'Hello!';
    renderTeam();
    const list = K.clear($('#contest-list'));
    const order = { running: 0, before: 1, unscheduled: 2, ended: 3 };
    const sorted = app.contests.slice().sort((a, b) => order[liveState(a)] - order[liveState(b)] || (a.startTime || 0) - (b.startTime || 0));
    sorted.forEach((c) => list.appendChild(contestCard(c)));
    if (!sorted.length) list.appendChild(el('div', 'card center', [el('p', 'muted', 'There are no contests yet. Check back later.')]));
  }

  // ---------- my account ----------
  function openAccount() {
    $('#account-username').textContent = app.user.username;
    $('#account-name').value = app.user.name;
    const emailOn = app.site && app.site.emailMode !== 'off';
    $('#account-email-wrap').hidden = !emailOn;
    $('#account-email-label').textContent = (app.site && app.site.emailLabel) || 'Email';
    $('#account-email').value = app.user.email || '';
    $('#account-old').value = '';
    $('#account-new').value = '';
    $('#account-error').hidden = true;
    $('#account-modal').hidden = false;
  }

  async function onAccountSubmit(ev) {
    ev.preventDefault();
    const err = $('#account-error');
    const show = (msg) => { err.textContent = msg; err.hidden = !msg; };
    const payload = Object.assign({ action: 'profile.update', name: $('#account-name').value.trim() }, auth());
    if (!$('#account-email-wrap').hidden) payload.email = $('#account-email').value.trim();
    const fresh = $('#account-new').value;
    if (fresh) {
      if (fresh.length < MIN_PASSWORD_LENGTH) { show(`The new password needs at least ${MIN_PASSWORD_LENGTH} characters.`); return; }
      payload.password = $('#account-old').value;
      payload.newPassword = fresh;
    }
    show('');
    $('#account-save').disabled = true;
    try {
      const d = await K.api(payload, 0);
      if (!d.ok) { if (d.auth) { sessionLost(d.error); return; } show(d.error || 'Could not save.'); return; }
      if (d.token) K.setToken(d.token);
      app.user = d.user;
      $('#account-modal').hidden = true;
      K.toast(fresh ? 'Saved. Your password was changed.' : 'Saved.');
      if (K.view() === 'home') renderHome();
    } catch (e) {
      show(e.message);
    } finally {
      $('#account-save').disabled = false;
    }
  }

  // ====================================================================================
  // Entering a contest
  // ====================================================================================
  function formatRules(c) {
    const items = [];
    const mins = K.plural(c.durationMinutes, 'minute');
    if (c.format === 'guts') {
      items.push(`This is a guts round for teams: ${K.plural(c.rounds, 'round')} of ${K.plural(c.perRound, 'problem')}, ${mins} in total. The clock is the same for every team and starts by itself.`);
      items.push('You only see the round you are on. Submitting a round locks it for good and opens the next one — you cannot go back or change submitted answers. You may submit blanks to move on.');
      items.push('Everyone on your team sees and edits the same answers, each on their own device. Any teammate can submit the round for the team.');
    } else if (c.format === 'team') {
      items.push(`This is a team round: ${K.plural(c.perRound, 'problem')}, ${mins}. The clock is the same for every team and starts by itself.`);
      items.push('Everyone on your team sees and edits the same answers, each on their own device.');
      items.push('Any teammate can press Submit for the whole team — once, and it cannot be undone. If nobody does, the answers typed so far are collected automatically when time runs out.');
    } else {
      items.push(`This is an individual round: ${K.plural(c.perRound, 'problem')}, ${mins}. The clock is the same for everyone and starts by itself.`);
      items.push('You work on your own. Nobody else — including your teammates — sees your answers, and you may not discuss the problems with anyone until the round is over.');
      items.push('Press Submit when you are done (it cannot be undone), or keep working: your answers are saved as you type and collected automatically when time runs out.');
    }
    items.push('Answers must be exact and fully simplified unless a problem says otherwise. Plain text or LaTeX both work, for example 42, \\frac{3}{7}, 2\\sqrt{5} or \\frac{\\pi}{4}. The preview under each answer box shows what will be submitted.');
    let scoring = 'Each correct answer earns the points shown next to its problem. There is no partial credit and no penalty for wrong answers. You are not told during the contest which answers were right.';
    if (c.liveLeaderboard) scoring += ' Team totals appear on the live leaderboard.';
    else if (c.resultsMode === 'auto') scoring += ' Results are shown after the contest ends.';
    else if (c.resultsMode === 'manual') scoring += ' Results are shown when the organizers publish them.';
    items.push(scoring);
    items.push('If something looks wrong (the page will not load, the timer looks off), refresh the page — your typed answers are saved — and then tell the organizers.');
    return items;
  }

  /** Fills a box with: how the round works, the organizers' own rules, and what is recorded. */
  function renderBriefing(box, c) {
    K.clear(box);
    box.appendChild(el('ol', null, formatRules(c).map((t) => el('li', null, t))));
    if (c.rules && c.rules.trim()) {
      box.appendChild(el('h3', 'sub', 'From the organizers'));
      const r = el('div', 'problem-text organizer-rules');
      K.renderRichText(r, c.rules);
      box.appendChild(r);
    }
    M.renderDescription(box, c.integrity || {}, 'What this page records');
    box.appendChild(el('p', 'muted small', [el('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', text: 'More about privacy and your data' })]));
  }

  function openEnter(c) {
    app.entering = c;
    $('#enter-title').textContent = c.title;
    renderBriefing($('#enter-body'), c);
    $('#enter-passcode-wrap').hidden = !c.hasPasscode;
    $('#enter-passcode').value = '';
    $('#enter-pledge').checked = false;
    $('#enter-pledge-text').textContent = c.teamBased
      ? 'I have read this, and I will follow the rules and work only with my own team.'
      : 'I have read this, and I will follow the rules and work completely on my own.';
    const e = $('#enter-error'); e.hidden = true;
    $('#enter-modal').hidden = false;
    $('#enter-body').scrollTop = 0;
  }

  async function onEnterSubmit(ev) {
    ev.preventDefault();
    const c = app.entering;
    if (!c) return;
    const err = $('#enter-error');
    const show = (msg) => { err.textContent = msg; err.hidden = !msg; };
    const passcode = $('#enter-passcode').value.trim();
    if (c.hasPasscode && !passcode) { show('Please enter the contest passcode.'); return; }
    if (!$('#enter-pledge').checked) { show('Please tick the box to agree to the rules.'); return; }
    show('');
    const btn = $('#enter-btn');
    btn.disabled = true;
    try {
      const d = await K.api({ action: 'enter', token: K.getToken(), contest: c.id, passcode, pledge: true }, 0);
      if (!d.ok) {
        if (d.auth) { $('#enter-modal').hidden = true; sessionLost(d.error); return; }
        show(d.error || 'Could not enter the contest.');
        return;
      }
      $('#enter-modal').hidden = true;
      app.entering = null;
      beginContest(c.id, d);
    } catch (e) {
      show(e.message);
    } finally {
      btn.disabled = false;
    }
  }

  function openContest(id) {
    loadContest(id).catch((err) => K.toast(err.message, 'error'));
  }

  async function loadContest(id) {
    const d = await K.api({ action: 'state', token: K.getToken(), contest: id });
    if (!d.ok) {
      if (d.auth) { sessionLost(d.error); return; }
      throw new Error(d.error || 'The server returned an error.');
    }
    beginContest(id, d);
  }

  function beginContest(id, d) {
    stopHome();
    app.contestId = id;
    app.info = null;
    app.autoSubmittedRound = null;
    app.otherSeen = false;
    app.startRequested = false;
    app.timeUpHandled = false;
    setUrl(id);
    applyState(d);
  }

  async function goHome() {
    if (K.view() === 'round') {
      const monitored = app.info && app.info.integrity && app.info.integrity.monitor;
      const ok = await K.confirmBox('Leave the contest page?',
        'Your answers are saved and you can come back any time before the contest ends.' +
        (monitored ? ' While you are away the page cannot check in, and the organizers will see that.' : ''), 'Leave');
      if (!ok) return;
    }
    stopSync();
    const was = M.active();
    M.stop();
    if (was) await flushEvents();
    try { await loadMe(); } catch (err) { /* show what we have */ }
    if (app.user) showHome();
  }

  // ====================================================================================
  // Playing: state from the server
  // ====================================================================================
  // Copy the contest-wide fields (schedule, title, settings) into app.info.
  function absorb(d) {
    app.info = app.info || {};
    if (d.contest) Object.assign(app.info, d.contest);
    ['state', 'startTime', 'endTime'].forEach((k) => { if (d[k] !== undefined) app.info[k] = d[k]; });
    if (app.info.title) setHeader(app.info.title);
    if (K.view() === 'waiting' && app.info.startTime) $('#waiting-start').textContent = K.fmtDate(app.info.startTime);
    setTopbar();
  }

  // Apply a full state (from enter / state / submit) and show the right screen.
  function applyState(d) {
    stopSync();
    $('#confirm-modal').hidden = true;   // a confirmation for a round we have just left must never stay open
    absorb(d);
    Object.assign(app.info, {
      who: d.who || { kind: 'user', name: app.user.name, members: [] },
      currentRound: d.currentRound,
      finished: !!d.finished,
      submittedRounds: d.submittedRounds || [],
      problems: d.problems || [],
      order: Array.isArray(d.order) ? d.order : null,
      draft: d.draft || null,
    });
    // A team with several members: check for teammates' typing at the normal pace from the start.
    if (app.info.who.kind === 'team' && (app.info.who.members || []).length > 1) app.otherSeen = true;
    if (d.state === 'unscheduled') {
      M.stop();
      $('#unscheduled-team').textContent = whoLabel();
      K.showView('unscheduled');
    } else if (d.state === 'before') {
      M.stop();
      app.startRequested = false;
      renderWaiting();
    } else if (d.state === 'ended') {
      renderEnded();
    } else if (app.info.finished) {
      renderFinished();
    } else {
      renderRound();
    }
    setTopbar();
    K.paintTimer(app.info);              // show the clock at once instead of at the next tick
  }

  // Ask the server where we are. Returns the response, or null if we were sent somewhere else.
  async function refreshState() {
    const d = await K.api(Object.assign({ action: 'state' }, inContest()));
    if (!d.ok) {
      if (d.auth) { sessionLost(d.error); return null; }
      if (d.needEnter || d.gone) { K.toast(d.error, 'error'); await goHomeQuietly(); return null; }
      throw new Error(d.error || 'The server returned an error.');
    }
    applyState(d);
    return d;
  }

  async function goHomeQuietly() {
    stopSync();
    M.stop();
    try { await loadMe(); } catch (err) { /* ignore */ }
    if (app.user) showHome();
  }

  // ---------- rendering ----------
  function whoLabel() {
    const w = app.info.who || {};
    if (w.kind === 'team') return w.name + (w.members && w.members.length ? ` (${w.members.join(', ')})` : '');
    return w.name || (app.user && app.user.name) || '';
  }

  function renderWaiting() {
    $('#waiting-team').textContent = whoLabel();
    $('#waiting-start').textContent = K.fmtDate(app.info.startTime);
    $('#waiting-note').textContent = teamBased()
      ? 'Read the Rules (button at the top) while you wait. Teammates enter from their own accounts on their own devices — what one of you types is shared with the whole team.'
      : 'Read the Rules (button at the top) while you wait.';
    K.showView('waiting');
  }

  function renderProgress() {
    const box = K.clear($('#progress'));
    if (multiRound()) {
      const { rounds, currentRound, finished } = app.info;
      for (let r = 1; r <= rounds; r++) {
        const done = finished || r < currentRound;
        box.appendChild(el('span', {
          class: 'step' + (done ? ' done' : r === currentRound ? ' current' : ''),
          text: String(r),
          title: done ? `Round ${r}: submitted` : r === currentRound ? `Round ${r}: in progress` : `Round ${r}: locked`,
        }));
      }
    } else {
      box.appendChild(el('span', { class: 'answered-pill', id: 'answered-pill' }));
      updateAnswered();
    }
  }

  function updateAnswered() {
    const pill = $('#answered-pill');
    if (!pill) return;
    const n = app.inputs.filter((x) => x && x.value.trim()).length;
    pill.textContent = `${n} of ${app.inputs.length} answered`;
  }

  function showPreview(input) {
    K.renderAnswer(input.closest('.problem').querySelector('.preview'), input.value, PREVIEW_PLACEHOLDER);
  }

  function renderRound() {
    const info = app.info;
    const round = info.currentRound;
    const single = !multiRound();
    $('#round-title').textContent = single ? info.formatLabel : `Round ${round} of ${info.rounds}`;
    $('#team-line').textContent = (info.who.kind === 'team' ? 'Team: ' : '') + whoLabel();
    $('#submit-btn').textContent = single ? 'Submit answers' : 'Submit round';
    $('#submit-note').textContent = single
      ? (teamBased()
        ? 'Check the previews above. Submitting locks your team’s answers for good — any teammate can do it, once. You can also keep working: whatever is typed when time runs out is collected automatically.'
        : 'Check the previews above. Submitting locks your answers for good. You can also keep working: whatever is typed when time runs out is collected automatically.')
      : 'Check the previews above. Submitting locks this round for good and immediately opens the next one. Everyone on your team sees the same answers, and anyone on the team can submit for all of you.';

    const list = K.clear($('#problems'));
    app.inputs = [];
    app.labels = [];
    if (!info.problems.length) {
      list.appendChild(el('div', 'card', `No problems were found${single ? '' : ' for round ' + round}. Please tell the organizers.`));
    }

    const draft = loadDraft(round);
    const tpl = $('#problem-template');
    const order = info.order && info.order.length === info.problems.length ? info.order : info.problems.map((_, i) => i);
    order.forEach((i, pos) => {
      const q = info.problems[i];
      const node = tpl.content.firstElementChild.cloneNode(true);
      const label = `Problem ${info.order ? pos + 1 : q.n}`;
      app.labels[i] = label;
      node.querySelector('.problem-num').textContent = label;
      node.querySelector('.problem-pts').textContent = q.points ? K.plural(q.points, 'pt') : '';
      const text = node.querySelector('.problem-text');
      if (q.text || q.image) K.renderRichText(text, q.text);
      else text.appendChild(el('span', 'muted', '(This problem has no text. Please tell the organizers.)'));
      const img = node.querySelector('.problem-image');
      if (q.image) { img.src = q.image; img.hidden = false; }
      const input = node.querySelector('.answer-input');
      input.id = `answer-${i}`;
      node.querySelector('.answer-label').htmlFor = input.id;
      input.value = draft.a[i] || '';
      showPreview(input);
      input.addEventListener('input', () => { showPreview(input); onAnswerInput(i); });
      app.inputs[i] = input;
      list.appendChild(node);
    });

    const btn = $('#submit-btn');
    btn.disabled = !info.problems.length;
    if (info.endTime > K.now()) app.timeUpHandled = false;
    renderProgress();
    K.showView('round');
    window.scrollTo(0, 0);
    startMonitor();
    if (info.problems.length) startSync(round, info.draft);
  }

  function resultsLink(a) {
    const c = app.info;
    a.href = 'leaderboard.html?contest=' + encodeURIComponent(app.contestId);
    a.hidden = !(c.resultsOut || c.leaderboardNow);
    a.textContent = c.resultsOut ? 'See results' : 'Leaderboard';
  }

  function afterText() {
    const c = app.info;
    if (c.resultsOut) return 'Results are out.';
    if (c.resultsMode === 'auto') return 'Results appear here when the contest ends.';
    if (c.resultsMode === 'manual') return 'Results appear here when the organizers publish them.';
    return c.liveLeaderboard ? 'Scores are on the leaderboard.' : '';
  }

  function renderFinished() {
    stopSync();
    closeMonitor();
    const single = !multiRound();
    $('#finished-title').textContent = single ? 'Your answers are in' : 'All rounds submitted';
    $('#finished-text').textContent = single
      ? (teamBased() ? `Nice work, ${app.info.who.name}! Your team’s answers have been submitted.` : `Nice work, ${app.info.who.name}! Your answers have been submitted.`)
      : `Nice work, ${app.info.who.name}! You’ve submitted every round.`;
    $('#finished-note').textContent = afterText();
    resultsLink($('#finished-results'));
    K.showView('finished');
  }

  function renderEnded() {
    stopSync();
    closeMonitor();
    const done = app.info.submittedRounds || [];
    let msg = '';
    if (multiRound()) msg = done.length ? `You submitted ${done.length} of ${app.info.rounds} rounds.` : '';
    else msg = done.length ? 'Your answers were submitted.' : 'Nothing was submitted.';
    if (app.autoSubmittedRound) {
      msg = (multiRound() ? `Your Round ${app.autoSubmittedRound} answers were` : 'Your answers were') + ' submitted automatically when time ran out. ' + (multiRound() ? msg : '');
    }
    $('#ended-note').textContent = msg.trim();
    $('#ended-lb').textContent = afterText() || 'Thanks for playing.';
    resultsLink($('#ended-results'));
    K.showView('ended');
  }

  // ---------- integrity monitor ----------
  function monitorCfg() {
    return {
      contestId: app.contestId,
      userId: app.user.id,
      options: app.info.integrity || {},
      label: app.user.name + ' · ' + app.user.username,
      container: $('#problems'),
      onNotice: (text) => K.toast(text, 'note', 7000),
      beacon: (events) => ({ action: 'draft', token: K.getToken(), contest: app.contestId, round: app.info.currentRound, device: DEVICE, events }),
    };
  }

  // The round has closed on this device: send whatever the monitor still holds (e.g. the last "away").
  async function flushEvents() {
    if (!app.contestId || !app.user) return;
    const mcfg = { contestId: app.contestId, userId: app.user.id };
    const events = M.pending(mcfg, 40);
    if (!events.length) return;
    try {
      const d = await K.api({ action: 'draft', token: K.getToken(), contest: app.contestId, round: (app.info && app.info.currentRound) || 1, device: DEVICE, events }, 0);
      if (d && d.ok) M.sent(mcfg, events.map((e) => e.id));
    } catch (err) { /* they stay queued on this device and go out with the next check-in */ }
  }

  function closeMonitor() {
    const was = M.active();
    M.stop();
    if (was) flushEvents();
  }

  function startMonitor() {
    const o = app.info.integrity || {};
    const any = o.monitor || o.fullscreen || o.blockCopy || o.hideOnBlur || o.watermark;
    $('#monitor-badge').hidden = !o.monitor;
    if (any) M.start(monitorCfg()); else M.stop();
  }

  // ====================================================================================
  // Shared answers: what one device types shows up on the team's other devices
  // ====================================================================================
  // The server keeps one set of unsubmitted answers per team (or per person, in an individual round) and round.
  // A device sends the boxes it changed (with the time it typed them) and, in the same request, gets back the
  // latest answers; the same request is the periodic check-in and carries the integrity log.
  // Rules that keep people from clobbering each other:
  //  - a box with an unsent edit on this device is never overwritten; its edit goes to the server, which keeps
  //    whichever edit of that box is newer (an edit typed while offline cannot beat a teammate's later edit);
  //  - every other box simply converges on the server's value, unless someone is typing in it right now;
  //  - people working on different problems never touch each other's boxes.
  const boxes = () => app.inputs;
  const norm = (v) => String(v == null ? '' : v).trim();   // how the server stores an answer
  const syncedText = () => (teamBased() ? '✓ Saved — shared with everyone on your team' : '✓ Saved');

  function setSyncStatus(kind, text) {
    const node = $('#sync-status');
    node.textContent = text || '';
    node.className = 'sync-status small ' + (kind === 'offline' ? 'warn' : kind === 'ok' ? 'ok' : 'muted');
  }

  function stopSync() {
    const s = app.sync;
    if (!s) return;
    s.closed = true;                       // anything still holding `s` (a request in flight, a timer) must do nothing more
    clearTimeout(s.saveTimer);
    clearTimeout(s.pollTimer);
    clearTimeout(s.statusTimer);
    app.sync = null;
    setSyncStatus('', '');
  }

  const syncActive = (s) => !!s && !s.closed && app.sync === s;

  function startSync(round, serverDraft) {
    stopSync();
    const local = loadDraft(round);
    const s = {
      round,
      dirty: [],         // true where this device has text the server has not acknowledged yet
      edited: [],        // when (server time) each box was last typed in on this device
      busy: false,       // a request is in flight
      queued: false,     // a save was requested while busy
      paused: false,     // true while the confirm dialog is open: don't change what is being confirmed
      force: false,      // set during the check right before submitting: apply teammates' text no matter what
      closed: false,
      failed: false,
      remoteShown: false,   // the "Updated by a teammate" note is currently displayed
      saveTimer: null, pollTimer: null, statusTimer: null,
    };
    boxes().forEach((_, i) => {
      const isDirty = !!local.d[i];
      s.dirty.push(isDirty);
      s.edited.push(isDirty ? (Number(local.t[i]) || K.now()) : 0);
    });
    app.sync = s;
    if (serverDraft && serverDraft.round === round) mergeRemote(s, serverDraft, true);
    scheduleSave(s, 0);                    // also the first check-in of this round
    if (!s.dirty.some(Boolean)) setSyncStatus('ok', syncedText());
    schedulePoll(s);
  }

  function persistLocal(s) {
    saveDraft(s.round, boxes().map((x) => x.value), s.dirty, s.edited);
  }

  function onAnswerInput(i) {
    app.lastEditAt = Date.now();
    updateAnswered();
    const s = app.sync;
    if (!syncActive(s)) {
      // Sync is between rounds / restarting: keep the text, flagged as unsent, so it is uploaded as soon as sync resumes.
      const round = app.info.currentRound;
      const cur = loadDraft(round);
      const dirty = cur.d.slice();
      const edited = cur.t.slice();
      dirty[i] = true;
      edited[i] = K.now();
      saveDraft(round, boxes().map((x) => x.value), dirty, edited);
      return;
    }
    s.edited[i] = K.now();
    s.dirty[i] = true;
    persistLocal(s);
    scheduleSave(s);
  }

  function scheduleSave(s, delay) {
    if (!syncActive(s)) return;
    clearTimeout(s.saveTimer);
    if (s.dirty.some(Boolean)) setSyncStatus(s.failed ? 'offline' : 'saving', s.failed ? OFFLINE_TEXT : 'Saving…');
    s.saveTimer = setTimeout(() => exchange(s), delay == null ? SYNC_SAVE_DELAY_MS : delay);
  }

  // A device that has never seen another device polls less often; once one has written to the answers, normal pace.
  function schedulePoll(s) {
    if (!syncActive(s)) return;
    clearTimeout(s.pollTimer);
    const base = SYNC_POLL_MS * (app.otherSeen ? 1 : SYNC_SOLO_FACTOR);
    s.pollTimer = setTimeout(async () => {
      if (!syncActive(s)) return;
      if (K.view() === 'round' && !app.submitting) await exchange(s);
      schedulePoll(s);
    }, base + Math.random() * SYNC_POLL_JITTER_MS);
  }

  // Send this device's unsent edits (if any) and fetch the latest answers, in one request.
  async function exchange(s) {
    if (!syncActive(s) || app.submitting) return;
    if (s.busy) { if (s.dirty.some(Boolean)) s.queued = true; return; }
    s.busy = true;
    clearTimeout(s.saveTimer);
    const els = boxes();
    const sent = {};
    const changes = {};
    s.dirty.forEach((isDirty, i) => {
      if (isDirty && els[i]) { sent[i] = els[i].value; changes[i] = { v: els[i].value, t: s.edited[i] }; }
    });
    const mcfg = { contestId: app.contestId, userId: app.user.id };
    const events = M.pending(mcfg, 40);
    try {
      const payload = Object.assign({ action: 'draft', round: s.round, device: DEVICE, info: M.deviceInfo() }, inContest());
      if (Object.keys(changes).length) payload.changes = changes;
      if (events.length) payload.events = events;
      const d = await K.api(payload, 0);
      if (d && d.ok) M.sent(mcfg, events.map((e) => e.id));
      if (!syncActive(s)) return;
      await handleDraftResponse(s, d, sent);
    } catch (err) {
      if (syncActive(s)) { s.failed = true; setSyncStatus('offline', OFFLINE_TEXT); }
    } finally {
      s.busy = false;
      if (syncActive(s) && s.dirty.some(Boolean)) {
        if (s.failed) scheduleSave(s, SYNC_RETRY_MS);
        else if (s.queued) scheduleSave(s, SYNC_SAVE_DELAY_MS);
      }
      s.queued = false;
    }
  }

  async function handleDraftResponse(s, d, sent) {
    if (!d.ok) {
      if (d.auth) { sessionLost(d.error); return; }
      if (d.needEnter || d.gone) { K.toast(d.error, 'error'); await goHomeQuietly(); return; }
      throw new Error(d.error || 'Sync failed.');
    }
    s.failed = false;
    absorb(d);                                       // the organizers may have changed the end time
    if (app.submitting) return;                      // our own submit is in charge of what happens next
    if (d.stale || d.currentRound > s.round) { await otherSubmitted(s); return; }
    if (!d.answers) { if (!s.dirty.some(Boolean)) setSyncStatus('ok', syncedText()); return; }   // not open (before start / after the end)
    const els = boxes();
    Object.keys(sent).forEach((k) => {
      const i = Number(k);
      // Acknowledged, or superseded by a newer edit of a teammate: either way the server's value is now the truth
      // for this box -- unless more was typed while the request was on its way.
      if (els[i] && els[i].value === sent[k]) s.dirty[i] = false;
    });
    if (!s.paused || s.force) mergeRemote(s, d, false);
    persistLocal(s);
    if (!s.dirty.some(Boolean) && !s.remoteShown) setSyncStatus('ok', syncedText());
    else if (s.dirty.some(Boolean)) { s.queued = true; setSyncStatus('saving', 'Saving…'); }
  }

  // Make the boxes show the server's answers. Returns true if any box changed.
  function mergeRemote(s, d, quiet) {
    if (Array.isArray(d.devices) && d.devices.some((x) => x && x !== DEVICE)) app.otherSeen = true;
    const els = boxes();
    let changed = false;
    els.forEach((box, i) => {
      if (s.dirty[i]) return;                                         // our unsent edit goes to the server first
      const value = (d.answers && d.answers[i]) || '';
      const stamp = (d.stamps && d.stamps[i]) || 0;
      if (norm(box.value) === value) return;                          // already the same
      if (!value && !stamp) {                                         // text that only exists on this device: upload it
        if (norm(box.value)) { s.dirty[i] = true; s.edited[i] = K.now(); s.queued = true; }
        return;
      }
      if (!s.force && K.now() - s.edited[i] < ACTIVE_TYPING_MS) return;   // typed in just now; the next poll applies it
      box.value = value;
      showPreview(box);
      changed = true;
      if (!quiet) flash(box);
    });
    if (changed) {
      updateAnswered();
      persistLocal(s);
      if (!quiet) {
        s.remoteShown = true;
        setSyncStatus('ok', teamBased() ? '✓ Updated by a teammate just now' : '✓ Updated from your other device');
        clearTimeout(s.statusTimer);
        s.statusTimer = setTimeout(() => {
          if (!syncActive(s)) return;
          s.statusTimer = null;
          s.remoteShown = false;
          if (!s.dirty.some(Boolean) && !s.failed) setSyncStatus('ok', syncedText());
        }, 3500);
      }
    }
    return changed;
  }

  function flash(box) {
    box.classList.add('remote-flash');
    setTimeout(() => box.classList.remove('remote-flash'), 1200);
  }

  // Someone else (a teammate, or this person on another device) submitted this round: move on to whatever comes next.
  async function otherSubmitted(s) {
    const round = s.round;
    stopSync();
    try {
      const st = await refreshState();
      if (!st) return;
      const more = !(st.finished || st.state === 'ended');
      let msg;
      if (!teamBased()) msg = 'Your answers were submitted from another device.';
      else if (multiRound()) msg = `A teammate submitted Round ${round}.` + (more ? ' Here is the next round.' : '');
      else msg = 'A teammate submitted your team’s answers.';
      K.toast(msg);
    } catch (err) {
      K.toast(err.message, 'error');
      // Network hiccup: keep syncing the round we are still looking at, and try again shortly.
      setTimeout(() => {
        if (K.view() === 'round' && !app.sync && app.info && app.info.currentRound === round) startSync(round, null);
      }, SYNC_RETRY_MS);
    }
  }

  // Push unsent edits and pull the latest, now -- used right before the answers are reviewed or submitted.
  // Waits at most maxMs, so a slow server can never hold anyone up. `force` applies teammates' text even to a box
  // that was typed in a moment ago, or while the confirm dialog is open. Returns false if the server was not reached.
  async function syncNow(maxMs, force) {
    const s = app.sync;
    if (!syncActive(s)) return true;
    if (force) s.force = true;
    const work = (async () => {
      for (let i = 0; i < 80 && s.busy && syncActive(s); i++) await K.sleep(50);
      if (syncActive(s) && !s.busy) await exchange(s);
    })();
    work.catch(() => {}).then(() => { s.force = false; });
    await Promise.race([work.catch(() => {}), K.sleep(maxMs)]);
    return !s.failed;
  }

  // ====================================================================================
  // Submitting
  // ====================================================================================
  const getAnswers = () => boxes().map((x) => x.value);

  // Review step. First pull in anything a teammate typed on another device, so the dialog shows what the whole
  // team has; while it is open the boxes stay as they are, and Submit checks once more before locking.
  async function openConfirm() {
    if (app.submitting || !app.info || !app.info.problems.length) return;
    const btn = $('#submit-btn');
    const round = app.info.currentRound;
    btn.disabled = true;
    try {
      await syncNow(CONFIRM_SYNC_MS, true);
    } finally {
      if (app.info && app.info.problems.length && !app.submitting) btn.disabled = false;
    }
    if (!app.info || app.info.currentRound !== round || K.view() !== 'round' || app.submitting) return;   // moved on; the new screen is already shown
    showConfirm('');
  }

  function showConfirm(notice) {
    if (app.sync) app.sync.paused = true;  // keep the answers under review stable until the dialog closes
    const answers = getAnswers();
    app.confirmedAnswers = answers.slice();
    const list = K.clear($('#confirm-list'));
    const order = app.info.order && app.info.order.length === answers.length ? app.info.order : answers.map((_, i) => i);
    order.forEach((i) => {
      const value = el('div', 'confirm-value');
      K.renderAnswer(value, answers[i], '(blank)');
      list.appendChild(el('div', 'confirm-row', [el('div', 'confirm-label', app.labels[i] || `Problem ${i + 1}`), value]));
    });
    const blanks = answers.filter((a) => !a.trim()).length;
    const single = !multiRound();
    const left = app.info.endTime - K.now();
    const parts = [notice, blanks ? `${blanks === 1 ? '1 answer is' : blanks + ' answers are'} blank.` : ''];
    if (single && left > 90000) parts.push(`There ${Math.floor(left / 60000) === 1 ? 'is 1 minute' : 'are ' + Math.floor(left / 60000) + ' minutes'} left — you could keep working instead.`);
    const text = parts.filter(Boolean).join(' ');
    const warn = $('#confirm-warning');
    warn.textContent = text;
    warn.hidden = !text;
    $('#confirm-title').textContent = single ? 'Submit your answers?' : `Submit Round ${app.info.currentRound}?`;
    K.clear($('#confirm-intro')).append(
      single ? (teamBased() ? 'These answers will be submitted for your whole team. ' : 'These answers will be submitted. ') : 'These answers will be submitted. ',
      el('strong', null, 'This cannot be undone'),
      single ? ' — nobody can change them afterwards.' : ' and you will not be able to return to this round.');
    $('#confirm-yes').textContent = single ? 'Submit answers' : 'Submit round';
    $('#confirm-yes').disabled = false;
    $('#confirm-modal').hidden = false;
  }

  // Submit in the dialog. A teammate may have changed an answer while the dialog was open; if so, show the
  // updated answers and ask again rather than locking in something nobody reviewed.
  async function onConfirmYes() {
    const yes = $('#confirm-yes');
    if (yes.disabled || app.submitting || !app.info) return;
    yes.disabled = true;
    const round = app.info.currentRound;
    const reviewed = app.confirmedAnswers || [];
    await syncNow(CONFIRM_SYNC_MS, true);
    if (!app.info || app.info.currentRound !== round || K.view() !== 'round' || app.submitting) return;   // moved on (the dialog was closed with it)
    if ($('#confirm-modal').hidden) return;                       // closed meanwhile (Go back / Escape / time up)
    const cur = getAnswers();
    if (cur.length !== reviewed.length || cur.some((a, i) => a !== reviewed[i])) {
      showConfirm(teamBased() ? 'A teammate changed an answer while you were reviewing. Please check the answers again.' : 'An answer changed on your other device while you were reviewing. Please check again.');
      return;
    }
    $('#confirm-modal').hidden = true;
    if (app.sync) app.sync.paused = false;
    doSubmit(false);
  }

  async function doSubmit(auto) {
    if (app.submitting || !app.info || !app.info.problems.length) return;
    app.submitting = true;
    const round = app.info.currentRound;
    const single = !multiRound();
    const answers = getAnswers();           // read synchronously: exactly what was on screen / confirmed
    const btn = $('#submit-btn');
    const inputs = boxes();
    const idle = btn.textContent;
    btn.disabled = true;
    btn.textContent = auto ? 'Time is up — submitting…' : 'Submitting…';
    inputs.forEach((x) => { x.disabled = true; });
    try {
      let d = await K.api(Object.assign({ action: 'submit', round, answers }, inContest()));
      let byOther = false;
      if (!d.ok) {
        if (d.auth) { sessionLost(d.error); return; }
        // Maybe a teammate already submitted this round from another device. Re-sync before giving up.
        const s = await K.api(Object.assign({ action: 'state' }, inContest()));
        if (s.ok && s.currentRound > round) {
          d = s;
          byOther = true;
        } else if (s.ok && s.state === 'ended') {
          if (!auto) K.toast(d.error || 'Submissions are closed.', 'error');
          applyState(s);
          return;
        } else {
          throw new Error(d.error || 'Submission failed.');
        }
      }
      clearDraft(round);
      if (auto && !byOther) app.autoSubmittedRound = round;
      applyState(d);
      const more = !(d.finished || d.state === 'ended');
      let msg;
      if (byOther) msg = teamBased() ? (single ? 'A teammate had already submitted your team’s answers.' : `Round ${round} had already been submitted by a teammate.` + (more ? ' Here is the next round.' : '')) : 'Your answers had already been submitted from another device.';
      else msg = single ? 'Answers submitted.' : `Round ${round} submitted.`;
      K.toast(msg);
    } catch (err) {
      K.toast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = idle;
      inputs.forEach((x) => { x.disabled = false; });
    } finally {
      app.submitting = false;
    }
  }

  // ====================================================================================
  // The clock
  // ====================================================================================
  // The countdown hit zero while we were waiting: fetch the problems.
  async function onContestStart() {
    await K.sleep(Math.random() * START_JITTER_MS);
    try {
      const d = await refreshState();
      if (d && d.state === 'before') {
        // The server's clock is a hair behind ours; tick() will try again shortly.
        await K.sleep(1000);
        app.startRequested = false;
      }
    } catch (err) {
      K.toast(err.message, 'error');
      await K.sleep(2000);
      app.startRequested = false;
    }
  }

  // The contest clock hit zero while a round was open: submit what's typed, then show the end screen.
  // (If this device is closed or offline at that moment, the server grades the saved answers by itself.)
  async function onTimeUp() {
    if (K.view() === 'round' && !app.submitting) {
      closeConfirm();
      // If a teammate's device has been typing and this one has not, give that device a moment to submit first,
      // so the most complete answers win. (A single device never waits.)
      if (app.sync && app.otherSeen && Date.now() - app.lastEditAt > IDLE_MS) await K.sleep(PASSIVE_SUBMIT_DELAY_MS);
      if (K.view() === 'round' && !app.submitting) {
        await syncNow(PRE_SUBMIT_SYNC_MS, true);   // include whatever teammates typed in the last few seconds
        if (K.view() === 'round' && getAnswers().some((a) => a.trim())) await doSubmit(true);
      }
    }
    if (K.view() !== 'ended' && K.view() !== 'finished') {
      await K.sleep(500);
      try { await refreshState(); } catch (err) { if (app.info) renderEnded(); }
    }
  }

  function tick() {
    if (!app.contestId || !app.info) return;
    const left = K.paintTimer(app.info);
    if (!app.info.startTime) return;
    if (K.view() === 'waiting' && K.now() >= app.info.startTime && !app.startRequested) {
      app.startRequested = true;
      onContestStart();
    }
    if (left !== null && left <= 0 && K.view() === 'round' && !app.timeUpHandled) {
      app.timeUpHandled = true;
      onTimeUp();
    }
    // The end time was moved later while we were showing "time's up" for this contest: go back in.
    if (left !== null && left > 0 && K.view() === 'ended' && !app.startRequested) {
      app.startRequested = true;
      refreshState().catch(() => {}).then(() => { app.startRequested = false; });
    }
  }

  // Keeps the clock and the schedule in step with the server (the organizers can move the start or the end).
  async function pollStatus() {
    const v = K.view();
    if (v === 'setup' || v === 'error' || v === 'loading' || document.hidden) return;
    try {
      const d = await K.api({ action: 'status' }, 0);
      if (!d.ok) return;
      app.site = d.site;
      if (app.contestId && app.info) {
        const c = (d.contests || []).find((x) => x.id === app.contestId);
        if (c) {
          const was = app.info.state;
          absorb({ contest: c, state: c.state, startTime: c.startTime, endTime: c.endTime });
          if (v === 'finished') { $('#finished-note').textContent = afterText(); resultsLink($('#finished-results')); }
          if (v === 'ended') { $('#ended-lb').textContent = afterText() || 'Thanks for playing.'; resultsLink($('#ended-results')); }
          if ((v === 'unscheduled' || v === 'waiting') && was !== c.state) refreshState().catch(() => {});
        }
      }
    } catch (err) { /* ignore; next poll will try again */ }
  }

  // ====================================================================================
  // Dialogs and wiring
  // ====================================================================================
  function openRules() {
    if (!app.info) return;
    renderBriefing($('#rules-content'), app.info);
    $('#rules-modal').hidden = false;
  }

  function openMonitorInfo() {
    const box = K.clear($('#monitor-body'));
    M.renderDescription(box, (app.info && app.info.integrity) || {}, '');
    box.appendChild(el('p', 'muted small', [el('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', text: 'More about privacy and your data' })]));
    $('#monitor-modal').hidden = false;
  }

  function resumeSync() {
    const s = app.sync;
    if (!s) return;
    s.paused = false;
    setTimeout(() => { if (syncActive(s)) exchange(s); }, 300);   // catch up on what teammates typed meanwhile
  }

  function closeConfirm() {
    if (!$('#confirm-modal').hidden) { $('#confirm-modal').hidden = true; resumeSync(); }
  }

  function closeModals() {
    $$('.modal').forEach((x) => { if (x.id) x.hidden = true; });
    resumeSync();
  }

  function bindUI() {
    $('#auth-form').addEventListener('submit', onAuthSubmit);
    $$('#auth-tabs .tab').forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));
    $('#show-password').addEventListener('change', (ev) => {
      const type = ev.target.checked ? 'text' : 'password';
      $('#password-input').type = type;
      $('#confirm-input').type = type;
    });
    $('#logout-btn').addEventListener('click', async () => {
      if (await K.confirmBox('Log out?', 'You will need your username and password to log in again.', 'Log out')) logout();
    });
    $('#home-btn').addEventListener('click', goHome);
    $('#rules-btn').addEventListener('click', openRules);
    $('#account-btn').addEventListener('click', openAccount);
    $('#account-form').addEventListener('submit', onAccountSubmit);
    $('#monitor-badge').addEventListener('click', openMonitorInfo);
    $('#enter-form').addEventListener('submit', onEnterSubmit);

    $('#team-create-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const name = $('#team-name-input').value.trim();
      if (!name) { setTeamError('Please enter a team name.'); return; }
      teamAction('team.create', { name }).then(() => { $('#team-name-input').value = ''; });
    });
    $('#team-join-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const code = $('#team-code-input').value.trim();
      if (!code) { setTeamError('Please enter the team code.'); return; }
      teamAction('team.join', { code }).then(() => { $('#team-code-input').value = ''; });
    });
    $('#team-leave-btn').addEventListener('click', () => teamAction('team.leave', {}, 'Leave your team? You can join again later with the team code.', 'Leave team'));
    $('#team-newcode-btn').addEventListener('click', () => teamAction('team.newCode', {}, 'Make a new team code? The old code stops working (current members stay on the team).', 'New code'));
    $('#team-rename-btn').addEventListener('click', async () => {
      const input = el('input', { type: 'text', maxlength: '40', value: app.team ? app.team.name : '' });
      const ok = await K.confirmBox('Rename team', [el('label', null, 'New team name'), input], 'Rename');
      if (ok && input.value.trim()) teamAction('team.rename', { name: input.value.trim() });
    });
    $('#team-copy-btn').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(app.team.code); K.toast('Team code copied.'); } catch (e) { K.toast('Copy it by hand: ' + app.team.code); }
    });

    $('#submit-btn').addEventListener('click', openConfirm);
    $('#confirm-yes').addEventListener('click', onConfirmYes);
    $('#retry-btn').addEventListener('click', () => window.location.reload());
    $$('[data-close]').forEach((x) => x.addEventListener('click', closeModals));
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeModals(); });
    // Switching away flushes unsent text; coming back (or regaining the connection) fetches what teammates typed.
    document.addEventListener('visibilitychange', () => {
      const s = app.sync;
      if (s && (!document.hidden || s.dirty.some(Boolean))) exchange(s);
    });
    window.addEventListener('online', () => { if (app.sync) exchange(app.sync); });
  }

  async function init() {
    bindUI();
    K.showView('loading');
    try {
      const d = await K.api({ action: 'status' });
      if (!d.ok) {
        if (d.setup) { K.showView('setup'); return; }
        throw new Error(d.error || 'The server returned an error.');
      }
      app.site = d.site;
      app.contests = d.contests || [];
      setHeader(app.site.siteName || 'Contests');
      if (K.getToken()) await enterSite('');
      else renderAuth();
    } catch (err) {
      $('#error-msg').textContent = err.message;
      K.showView('error');
      return;
    }
    setInterval(tick, 250);
    setInterval(pollStatus, STATUS_POLL_MS);
    tick();
  }

  init();
})();
