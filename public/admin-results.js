/* Organizer pages: participants & grades, results & export (Google Sheets, Excel, CSV), and the integrity report. */
(function () {
  'use strict';

  const A = window.Admin;
  const K = window.Kit;
  const el = K.el;
  const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const hash = (id, tab) => '#/contest/' + encodeURIComponent(id) + '/' + tab;
  const slotLabel = (c, round, n) => (c.rounds > 1 ? 'R' + round + ' · P' + n : 'Problem ' + n);
  const silent = (err) => err && err.data && (err.data.auth || err.data.setup);

  function answerNode(raw) {
    const span = el('span', 'ans-cell');
    K.renderAnswer(span, raw, '(blank)');
    if (raw) span.title = raw;
    return span;
  }
  const mark = (ok) => el('span', ok ? 'mark-ok' : 'mark-bad', ok ? '✓' : '✗');

  /** Keeps a screen up to date: load now, again after every change, and every few seconds while the contest runs. */
  function loader(fetchFn, paint, everyMs, isLive) {
    const st = { busy: false, again: false, stopped: false, timer: null };
    async function load(quiet) {
      if (st.stopped) return;
      if (st.busy) { st.again = true; return; }
      st.busy = true;
      try {
        const data = await fetchFn();
        if (!st.stopped) paint(data);
      } catch (err) {
        if (!quiet && !silent(err)) K.toast(err.message, 'error', 7000);
      } finally {
        st.busy = false;
        if (st.again) { st.again = false; load(true); }
      }
    }
    st.timer = setInterval(() => { if (!document.hidden && isLive() && !document.querySelector('.modal')) load(true); }, everyMs);
    return { load, stop: () => { st.stopped = true; clearInterval(st.timer); } };
  }

  // ====================================================================================
  // Participants & grades
  // ====================================================================================
  async function renderParticipants(body, d) {
    const id = d.contest.id;
    const st = { data: null, open: new Set(), view: 'people', filter: '', drafts: new Map() };
    const info = el('span', 'muted');
    const search = el('input', { type: 'search', placeholder: 'Search names', class: 'search-compact' });
    const byPeople = el('button', { type: 'button', class: 'tab', text: 'By participant', 'aria-selected': 'true' });
    const byProblem = el('button', { type: 'button', class: 'tab', text: 'By problem', 'aria-selected': 'false' });
    const list = el('div');
    const regradeBtn = el('button', { type: 'button', class: 'btn btn-sm', text: 'Regrade', title: 'Grade every submitted answer again against the accepted answers as they are now. Marks you set by hand are kept.' });
    const refreshBtn = el('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh' });

    const live = loader(() => A.api('admin.scores', { contest: id }), (data) => { st.data = data; paint(); }, 8000,
      () => st.data && (st.data.contest.state === 'running' || st.data.contest.state === 'before'));
    const act = async (fn, btn) => { const r = await A.attempt(fn, btn); if (r !== undefined) await live.load(); return r; };

    regradeBtn.addEventListener('click', async () => {
      const r = await act(() => A.api('admin.regrade', { contest: id }, 0), regradeBtn);
      if (r) K.toast(r.changed ? 'Regraded: ' + K.plural(r.changed, 'submission') + ' changed.' : 'Regraded: nothing changed.');
    });
    refreshBtn.addEventListener('click', () => live.load());
    search.addEventListener('input', () => { st.filter = search.value.trim().toLowerCase(); paint(); });
    const setView = (v) => {
      st.view = v;
      byPeople.setAttribute('aria-selected', String(v === 'people'));
      byProblem.setAttribute('aria-selected', String(v === 'problems'));
      search.hidden = v !== 'people';
      paint();
    };
    byPeople.addEventListener('click', () => setView('people'));
    byProblem.addEventListener('click', () => setView('problems'));

    body.append(
      el('div', 'card slim card-head', [info, el('div', 'row wrap', [search, refreshBtn, regradeBtn])]),
      el('div', 'tabs view-tabs', [byPeople, byProblem]),
      list);

    const matches = (e) => !st.filter || (e.name + ' ' + e.username + ' ' + e.team + ' ' + e.members.map((m) => m.name + ' ' + m.username).join(' ')).toLowerCase().includes(st.filter);

    function paint() {
      if (!st.data) return;
      const c = st.data.contest;
      if (A.contest) A.contest.contest = c;                                   // keeps the clock in the header right
      const n = st.data.scores.length;
      const done = st.data.scores.filter((e) => e.maxRound >= c.rounds).length;
      info.textContent = K.plural(n, c.teamBased ? 'team' : 'participant') + ' entered · ' + done + ' finished · highest possible score ' + st.data.maxScore
        + (c.state === 'running' ? ' · updates by itself' : '');
      K.clear(list);
      if (!n) {
        list.appendChild(el('div', 'card center', [el('p', 'muted', 'Nobody has entered this contest yet. '
          + (c.listed ? 'Participants enter from the home page once they are logged in.' : 'It is still hidden — open it to participants on the Setup tab.'))]));
        return;
      }
      if (st.view === 'people') paintPeople(c); else paintProblems(c);
    }

    // ---------- by participant ----------
    function strip(c, e) {
      const box = el('span', 'marks');
      for (let r = 1; r <= c.rounds; r++) {
        const sub = e.rounds[r];
        const group = el('span', 'mark-group');
        for (let i = 0; i < c.perRound; i++) {
          group.appendChild(sub ? el('span', sub.correct[i] ? 'mark-ok' : (sub.answers[i] || '').trim() ? 'mark-bad' : 'mark-none', sub.correct[i] ? '✓' : (sub.answers[i] || '').trim() ? '✗' : '–')
            : el('span', 'mark-none', '·'));
        }
        box.appendChild(group);
      }
      return box;
    }

    function paintPeople(c) {
      const multi = c.rounds > 1;
      const rows = st.data.scores.filter(matches);
      const table = el('table', 'grade-table');
      table.appendChild(el('thead', null, [el('tr', null, ['#', c.teamBased ? 'Team' : 'Name', c.teamBased ? 'Members' : 'Team', 'Score', multi ? 'Rounds in' : 'Submitted', 'Answers', ''].map((h) => el('th', null, h)))]));
      const tb = el('tbody');
      rows.forEach((e) => {
        const isOpen = st.open.has(e.id);
        const toggle = el('button', { type: 'button', class: 'btn btn-sm', text: isOpen ? 'Close' : 'Details' });
        toggle.addEventListener('click', () => { if (isOpen) st.open.delete(e.id); else st.open.add(e.id); paint(); });
        const sub1 = e.rounds[1];
        tb.appendChild(el('tr', isOpen ? 'open-row' : null, [
          el('td', 'num', String(e.rank)),
          el('td', null, [el('strong', null, e.name), !c.teamBased && e.username ? el('span', 'muted small', ' ' + e.username) : null]),
          el('td', null, c.teamBased ? (e.members.map((m) => m.name).join(', ') || '—') : (e.team || '—')),
          el('td', 'num', [el('strong', null, String(e.score)), el('span', 'muted small', ' / ' + st.data.maxScore)]),
          el('td', null, multi ? e.maxRound + ' of ' + c.rounds : sub1 ? K.fmtTime(sub1.at) + (sub1.final ? ' (time ran out)' : '') : 'not yet'),
          el('td', null, [strip(c, e)]),
          el('td', 'num', [toggle]),
        ]));
        if (isOpen) tb.appendChild(el('tr', 'detail-row', [el('td', { colSpan: 7 }, [detail(c, e)])]));
      });
      if (!rows.length) tb.appendChild(el('tr', null, [el('td', { class: 'muted', colSpan: 7, text: 'Nobody matches.' })]));
      table.appendChild(tb);
      list.appendChild(el('div', 'card', [el('div', 'table-wrap', [table]),
        el('p', 'muted small legend', ['✓ right · ✗ wrong · – left blank · · not submitted yet'])]));
    }

    function detail(c, e) {
      const multi = c.rounds > 1;
      const box = el('div', 'entry-detail');
      box.appendChild(el('p', 'small', [el('strong', null, c.teamBased ? 'Members: ' : 'Account: '),
        e.members.length ? e.members.map((m) => m.name + ' (' + m.username + ')' + (m.pledgedAt ? ', agreed to the rules ' + K.fmtTime(m.pledgedAt) : '')).join(' · ') : '—']));
      const keyOf = (round, n) => st.data.key.find((k) => k.round === round && k.n === n) || { answers: '', points: 0 };
      const drafts = st.drafts.get(e.id);
      for (let r = 1; r <= c.rounds; r++) {
        const sub = e.rounds[r];
        if (!sub) {
          const typed = drafts ? drafts.filter((x) => x.round === r && x.value.trim()) : null;
          if (multi && r > e.maxRound + 1 && !(typed && typed.length)) continue;
          const wrap = el('div', 'round-block');
          wrap.appendChild(el('p', null, [el('strong', null, multi ? 'Round ' + r + ': ' : ''), 'not submitted' + (typed ? (typed.length ? ' — typed so far:' : ' — nothing typed.') : '.')]));
          if (typed && typed.length) {
            const t = el('table', 'mini');
            typed.forEach((x) => t.appendChild(el('tr', null, [el('td', null, 'P' + x.n), el('td', null, [answerNode(x.value)]), el('td', 'muted small', (x.by ? x.by + ', ' : '') + K.fmtTime(x.at))])));
            wrap.appendChild(t);
          }
          box.appendChild(wrap);
          continue;
        }
        const wrap = el('div', 'round-block');
        const who = e.members.find((m) => m.id === sub.by);
        const reopen = el('button', { type: 'button', class: 'btn btn-sm', text: multi ? 'Reopen round ' + r : 'Reopen' });
        reopen.addEventListener('click', async () => {
          const later = multi && e.maxRound > r ? ' Rounds ' + (r + 1) + '–' + e.maxRound + ' are reopened too.' : '';
          const ok = await K.confirmBox('Reopen ' + (multi ? 'round ' + r : 'this submission') + ' for ' + e.name + '?',
            'The submission is taken back; the answers stay typed in.' + later + (c.state === 'running'
              ? ' They can change and submit again.' : ' The contest is over, so they can only submit again if you also give more time on the Setup tab.'), 'Reopen', true);
          if (ok) await act(() => A.api('admin.submission.delete', { contest: id, entry: e.id, round: r }, 0), reopen);
        });
        wrap.appendChild(el('div', 'round-block-head', [
          el('span', null, [el('strong', null, multi ? 'Round ' + r : 'Answers'), ' · ' + sub.points + ' points · ',
            sub.final ? 'collected automatically when time ran out' : 'submitted ' + K.fmtTime(sub.at) + (who ? ' by ' + who.name : '')]),
          reopen,
        ]));
        const t = el('table', 'mini');
        t.appendChild(el('thead', null, [el('tr', null, ['', 'Answer', 'Accepted', 'Mark', 'Decide by hand'].map((h) => el('th', null, h)))]));
        for (let i = 0; i < c.perRound; i++) {
          const k = keyOf(r, i + 1);
          const manual = sub.manual && sub.manual[i] != null ? !!sub.manual[i] : null;
          const seg = el('div', 'seg');
          [['Automatic', null], ['Right', true], ['Wrong', false]].forEach(([label, value]) => {
            const b = el('button', { type: 'button', class: 'seg-btn' + (manual === value ? ' active' : ''), text: label });
            b.addEventListener('click', () => { if (manual !== value) act(() => A.api('admin.override', { contest: id, entry: e.id, round: r, index: i, value }, 0), b); });
            seg.appendChild(b);
          });
          t.appendChild(el('tr', null, [
            el('td', 'num', 'P' + (i + 1)),
            el('td', null, [answerNode(sub.answers[i] || '')]),
            el('td', null, k.answers ? [el('code', null, k.answers)] : [el('span', 'warn small', 'none set')]),
            el('td', null, [mark(sub.correct[i]), manual !== null ? el('span', 'muted small', ' by hand') : null, el('span', 'muted small', ' ' + (sub.correct[i] ? k.points : 0) + '/' + k.points)]),
            el('td', null, [seg]),
          ]));
        }
        wrap.appendChild(el('div', 'table-wrap', [t]));
        box.appendChild(wrap);
      }
      const typedBtn = el('button', { type: 'button', class: 'btn btn-sm', text: drafts ? 'Reload typed answers' : 'Show answers typed but not submitted' });
      typedBtn.addEventListener('click', async () => {
        const r = await A.attempt(() => A.api('admin.entry', { contest: id, entry: e.id }), typedBtn);
        if (r) { st.drafts.set(e.id, r.drafts); paint(); }
      });
      const remove = el('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Remove from this contest' });
      remove.addEventListener('click', async () => {
        const ok = await K.confirmBox('Remove ' + e.name + '?', 'Their answers, score and integrity records for this contest are deleted. Their account'
          + (c.teamBased ? 's and team stay' : ' stays') + ', and they can enter again while the contest is open. This cannot be undone.', 'Remove', true);
        if (ok) { st.open.delete(e.id); await act(() => A.api('admin.entry.delete', { contest: id, entry: e.id }, 0), remove); }
      });
      box.appendChild(el('div', 'row wrap', [e.maxRound < c.rounds ? typedBtn : null, remove]));
      return box;
    }

    // ---------- by problem ----------
    function paintProblems(c) {
      st.data.key.forEach((k) => {
        const groups = new Map();
        let submitted = 0;
        let right = 0;
        st.data.scores.forEach((e) => {
          const sub = e.rounds[k.round];
          if (!sub) return;
          submitted++;
          const ans = String(sub.answers[k.n - 1] || '').trim();
          const ok = !!sub.correct[k.n - 1];
          if (ok) right++;
          const g = groups.get(ans) || { ans, names: [], entries: [], right: 0, wrong: 0, hand: 0 };
          g.names.push(e.name);
          g.entries.push(e.id);
          if (ok) g.right++; else g.wrong++;
          if (sub.manual && sub.manual[k.n - 1] != null) g.hand++;
          groups.set(ans, g);
        });
        const card = el('div', 'card');
        const prob = d.problems.find((p) => p.round === k.round && p.n === k.n);
        card.appendChild(el('div', 'card-head', [
          el('h3', null, slotLabel(c, k.round, k.n)),
          el('span', 'muted small', k.points + (k.points === 1 ? ' point' : ' points') + ' · ' + right + ' of ' + submitted + ' right'),
        ]));
        card.appendChild(el('p', 'small', ['Accepted: ', k.answers ? el('code', null, k.answers) : el('span', 'warn', 'no accepted answer set — everything is marked wrong')]));
        if (prob && prob.body.trim()) {
          const text = el('div', 'problem-text small-preview');
          K.renderRichText(text, prob.body);
          card.appendChild(el('details', null, [el('summary', 'small', 'Show the problem'), text]));
        }
        if (!submitted) { card.appendChild(el('p', 'muted small', 'No submissions yet.')); list.appendChild(card); return; }
        const t = el('table', 'mini');
        t.appendChild(el('thead', null, [el('tr', null, ['Answer given', 'As typed', 'How many', 'Mark', ''].map((h) => el('th', null, h)))]));
        [...groups.values()].sort((a, b) => (a.ans === '') - (b.ans === '') || b.names.length - a.names.length).forEach((g) => {
          let action = null;
          if (g.ans && g.wrong) {
            action = el('button', { type: 'button', class: 'btn btn-sm', text: 'Accept this answer' });
            action.addEventListener('click', async () => {
              const ok = await K.confirmBox('Accept “' + g.ans + '”?', g.ans.includes('|')
                ? K.plural(g.wrong, 'submission') + ' with exactly this answer will be marked right by hand.'
                : 'It is added to the accepted answers of this problem and everything is graded again, so everyone who gave it (now or later) gets the points.', 'Accept');
              if (!ok) return;
              if (g.ans.includes('|')) {
                // "|" separates accepted answers, so this one cannot go into the list: mark each submission instead.
                await act(async () => {
                  for (const e of st.data.scores) {
                    const sub = e.rounds[k.round];
                    if (sub && String(sub.answers[k.n - 1] || '').trim() === g.ans && !sub.correct[k.n - 1]) {
                      await A.api('admin.override', { contest: id, entry: e.id, round: k.round, index: k.n - 1, value: true }, 0);
                    }
                  }
                  return true;
                }, action);
              } else {
                await act(async () => {
                  await A.api('admin.problem.save', { contest: id, problem: { round: k.round, n: k.n, answers: k.answers ? k.answers + '|' + g.ans : g.ans } }, 0);
                  if (prob) prob.answers = k.answers ? k.answers + '|' + g.ans : g.ans;
                  return A.api('admin.regrade', { contest: id }, 0);
                }, action);
              }
            });
          }
          t.appendChild(el('tr', null, [
            el('td', null, [answerNode(g.ans)]),
            el('td', null, g.ans ? [el('code', null, g.ans)] : ''),
            el('td', { title: g.names.join(', ') }, g.names.length + (g.names.length <= 3 ? ' (' + g.names.join(', ') + ')' : '')),
            el('td', null, [g.right && g.wrong ? el('span', 'warn', 'mixed') : mark(!!g.right), g.hand ? el('span', 'muted small', ' ' + g.hand + ' by hand') : null]),
            el('td', 'num', action ? [action] : ''),
          ]));
        });
        card.appendChild(el('div', 'table-wrap', [t]));
        list.appendChild(card);
      });
    }

    await live.load();
    return live.stop;
  }

  // ====================================================================================
  // Results & export
  // ====================================================================================
  const TABLE_INFO = [
    ['scores', 'Scores', 'One row per team or person: rank, score, points per round, time of the last submission.', true],
    ['answers', 'Answers', 'One row per team or person and two columns per problem (answer, right or wrong). The first row is the answer key.', true],
    ['answers_long', 'Answers, one per row', 'One row for every single answer — the best shape for filters, pivot tables and charts.', true],
    ['submissions', 'Submissions', 'One row per submitted round in time order: who pressed submit, when, what was graded.', true],
    ['roster', 'Roster', 'Everyone who took part: name, username, team, and when they agreed to the rules.', true],
    ['integrity', 'Integrity summary', 'One row per person: level, times away, copy attempts, devices. About named people — keep that sheet private.', false],
    ['integrity_events', 'Integrity events', 'Every recorded event with its time. About named people — keep that sheet private.', false],
  ];

  function appsScript(base, id, key, tz) {
    return [
      '/**',
      ' * Pulls the results of one contest into this Google Sheet: one tab per table.',
      ' * Paste into Extensions → Apps Script, press Save, then run "refreshContest" once and allow access.',
      ' * Afterwards the sheet has a "Contest" menu with "Refresh results".',
      ' */',
      'const CONTEST_URL = ' + JSON.stringify(base + '/api/contest?export=all&format=json&contest=' + encodeURIComponent(id) + '&tz=' + encodeURIComponent(tz) + '&key=' + encodeURIComponent(key)) + ';',
      '',
      'function onOpen() {',
      "  SpreadsheetApp.getUi().createMenu('Contest').addItem('Refresh results', 'refreshContest').addToUi();",
      '}',
      '',
      'function refreshContest() {',
      '  const res = UrlFetchApp.fetch(CONTEST_URL, { muteHttpExceptions: true });',
      "  if (res.getResponseCode() !== 200) throw new Error('The contest site answered: ' + res.getContentText().slice(0, 200));",
      '  const data = JSON.parse(res.getContentText());',
      '  const book = SpreadsheetApp.getActiveSpreadsheet();',
      '  Object.keys(data.tables).forEach(function (name) {',
      '    const t = data.tables[name];',
      '    const sheet = book.getSheetByName(t.title) || book.insertSheet(t.title);',
      '    sheet.clearContents();',
      '    const width = t.header.length;',
      '    const rows = [t.header].concat(t.rows).map(function (r) {',
      "      r = r.slice(0, width); while (r.length < width) r.push(''); return r;",
      '    });',
      '    // Names and answers stay text, so 1/2 is not turned into a date and =… is never run as a formula.',
      "    (t.text || []).forEach(function (c) { sheet.getRange(1, c + 1, Math.max(rows.length, 1), 1).setNumberFormat('@'); });",
      '    sheet.getRange(1, 1, rows.length, width).setValues(rows);',
      "    sheet.getRange(1, 1, 1, width).setFontWeight('bold');",
      '    sheet.setFrozenRows(1);',
      '  });',
      "  book.toast('Updated ' + data.meta.generatedAt + ' (' + data.meta.timeZone + ')', data.meta.title);",
      '}',
      '',
      '// Optional: run this once to refresh automatically every 5 minutes (Triggers → delete it to stop).',
      'function refreshEveryFiveMinutes() {',
      "  ScriptApp.newTrigger('refreshContest').timeBased().everyMinutes(5).create();",
      '}',
      '',
    ].join('\n');
  }

  async function renderResults(body, d) {
    const id = d.contest.id;
    const tz = A.timeZone();
    const stem = window.Sheets.fileStem(d.contest.title);
    const data = await A.api('admin.scores', { contest: id });
    const c = data.contest;
    const reload = () => A.go(hash(id, 'results'));
    const multi = c.rounds > 1;

    // ----- what participants see -----
    const r = c.options.results;
    const see = el('div', 'card');
    see.appendChild(el('h3', null, 'What participants see'));
    const lines = [];
    if (c.format === 'guts') lines.push(c.options.liveLeaderboard ? 'During the contest: the live leaderboard (team totals only).' : 'During the contest: nothing — the live leaderboard is switched off.');
    else lines.push('During the contest: nothing. This format has no live leaderboard.');
    if (r.mode === 'never') lines.push('Afterwards: nothing. Results are never shown for this contest.');
    else {
      const what = [r.ranking ? 'the ranking with total scores' : null, r.own ? 'which of their own answers were right' : null, r.own && r.key ? 'the correct answers and solutions' : null].filter(Boolean);
      const whatText = what.length ? what.join(', ') : 'nothing (every part is switched off)';
      if (r.mode === 'auto') lines.push('Afterwards: ' + whatText + ' — automatically, as soon as the contest ends.');
      else lines.push('Afterwards: ' + whatText + ' — once you publish.');
      if (r.ranking) lines.push(r.audience === 'public' ? 'The ranking can be opened by anyone who has the link.' : 'The ranking can be opened only by logged-in people who took part.');
    }
    see.appendChild(el('ul', null, lines.map((t) => el('li', null, t))));
    if (r.mode === 'manual') {
      const pub = el('button', { type: 'button', class: 'btn ' + (c.resultsPublished ? '' : 'btn-primary'), text: c.resultsPublished ? 'Unpublish results' : 'Publish results' });
      pub.addEventListener('click', async () => { if (await A.attempt(() => A.api('admin.publish', { contest: id, published: !c.resultsPublished }, 0), pub)) reload(); });
      const state = c.resultsPublished
        ? (c.phase.over ? 'Published — participants can see the results now.' : 'Marked as published — the results appear when the contest ends.')
        : (c.phase.over ? 'Not published yet. Check the grades first, then publish.' : 'Not published. You can publish once the contest has ended.');
      see.appendChild(el('div', 'row wrap', [pub, el('span', c.resultsPublished ? 'ok' : 'muted', state)]));
    } else if (r.mode === 'auto') {
      see.appendChild(el('p', c.phase.over ? 'ok' : 'muted', c.phase.over ? 'The contest is over: results are visible now.' : 'Results appear by themselves when the contest ends.'));
    }
    see.appendChild(el('p', 'muted small', ['Change these choices on the ', el('a', { href: hash(id, 'setup'), text: 'Setup tab' }),
      '. Participants’ results page: ', el('code', null, location.origin + '/leaderboard?contest=' + id)]));
    body.appendChild(see);

    // ----- ranking -----
    const rank = el('div', 'card');
    rank.appendChild(el('div', 'card-head', [el('h3', null, 'Ranking'), el('span', 'muted small', K.plural(data.scores.length, c.teamBased ? 'team' : 'participant') + ' · out of ' + data.maxScore)]));
    if (!data.scores.length) rank.appendChild(el('p', 'muted', 'Nobody has entered yet.'));
    else {
      const t = el('table');
      t.appendChild(el('thead', null, [el('tr', null, ['#', c.teamBased ? 'Team' : 'Name', c.teamBased ? 'Members' : 'Team', 'Score', 'Right', multi ? 'Rounds in' : null, 'Last submission']
        .filter((x) => x !== null).map((h) => el('th', null, h)))]));
      t.appendChild(el('tbody', null, data.scores.map((e) => el('tr', e.rank <= 3 && e.score > 0 ? 'top' : null, [
        el('td', 'num', String(e.rank)), el('td', null, e.name),
        el('td', null, c.teamBased ? e.members.map((m) => m.name).join(', ') : (e.team || '—')),
        el('td', 'num score', String(e.score)), el('td', 'num', String(e.correct)),
        multi ? el('td', 'num', e.maxRound + ' / ' + c.rounds) : null,
        el('td', null, e.last ? K.fmtTime(e.last) : '—'),
      ]))));
      rank.appendChild(el('div', 'table-wrap', [t]));
      rank.appendChild(el('p', 'muted small', 'Equal scores share a rank and are listed by who submitted first. Grades can be corrected on the Participants & grades tab.'));
    }
    body.appendChild(rank);

    // ----- export -----
    const ex = el('div', 'card');
    ex.appendChild(el('h3', null, 'Put the results into Google Sheets'));
    ex.appendChild(el('p', 'muted', 'Pick the tables, then use whichever of the five ways suits you. All of them give the same tables; times are in your time zone (' + tz + ').'));
    const picks = {};
    const pickBox = el('div', 'pick-list');
    TABLE_INFO.forEach(([name, title, help, on]) => {
      picks[name] = A.checkbox(title, on, help, () => paintWays());
      pickBox.appendChild(picks[name]);
    });
    ex.appendChild(pickBox);
    const ways = el('div');
    ex.appendChild(ways);
    body.appendChild(ex);

    const chosen = () => TABLE_INFO.filter((t) => picks[t[0]].input.checked);
    let cache = null;
    async function tables() {
      const names = chosen().map((t) => t[0]);
      const sig = names.join(',');
      if (cache && cache.sig === sig && Date.now() - cache.at < 4000) return cache.out;
      const out = await A.api('admin.export', { contest: id, tz, tables: names });
      cache = { sig, at: Date.now(), out };
      return out;
    }
    const withTables = (btn, fn) => A.attempt(async () => { await fn(await tables()); return true; }, btn);
    const key = A.overview && A.overview.settings.exportKey;

    function way(n, title, text, content) {
      return el('div', 'way', [el('div', 'way-n', String(n)), el('div', 'way-body', [el('h4', null, title), el('p', 'muted small', text), content])]);
    }
    function copyRow(text, label) {
      const input = el('input', { type: 'text', class: 'code', readOnly: true, value: text, 'aria-label': label });
      input.addEventListener('focus', () => input.select());
      const b = el('button', { type: 'button', class: 'btn btn-sm', text: 'Copy' });
      b.addEventListener('click', async () => K.toast((await window.Sheets.copy(text)) ? 'Copied.' : 'Could not copy — select the text and copy it by hand.'));
      return el('div', 'copy-row', [el('span', 'copy-label small', label), input, b]);
    }

    function paintWays() {
      K.clear(ways);
      const list = chosen();
      if (!list.length) { ways.appendChild(el('p', 'warn', 'Tick at least one table.')); return; }

      // 1 — copy and paste
      const copyBtns = el('div', 'row wrap');
      list.forEach(([name, title]) => {
        const b = el('button', { type: 'button', class: 'btn btn-sm', text: 'Copy “' + title + '”' });
        b.addEventListener('click', () => withTables(b, async (out) => {
          const ok = await window.Sheets.copy(window.Sheets.toTsv(out.tables[name], true));
          K.toast(ok ? '“' + title + '” copied (' + K.plural(out.tables[name].rows.length, 'row') + '). Click cell A1 in the sheet and paste.' : 'Could not copy. Use one of the downloads instead.', ok ? '' : 'error', 7000);
        }));
        copyBtns.appendChild(b);
      });
      copyBtns.appendChild(el('a', { class: 'btn btn-sm btn-primary', href: 'https://sheets.new', target: '_blank', rel: 'noopener noreferrer', text: 'Open a new Google Sheet ↗' }));
      ways.appendChild(way(1, 'Copy and paste', 'Quickest. Press a Copy button, click cell A1 of a sheet, paste (Ctrl+V or ⌘V). One table per tab.', copyBtns));

      // 2 — Excel workbook
      const xb = el('button', { type: 'button', class: 'btn btn-sm', text: 'Download ' + stem + '.xlsx' });
      xb.addEventListener('click', () => withTables(xb, async (out) => {
        window.Sheets.download(stem + '.xlsx', window.Sheets.toXlsx(list.map((t) => out.tables[t[0]])), XLSX_TYPE);
      }));
      ways.appendChild(way(2, 'One file with a tab per table', 'An Excel workbook. In Google Sheets choose File → Import → Upload, or drop the file into Google Drive and open it with Google Sheets. Also opens in Excel and Numbers.', el('div', 'row wrap', [xb])));

      // 3 — CSV
      const csvRow = el('div', 'row wrap');
      const guard = A.checkbox('Keep answers such as 1/2 or 007 exactly as typed', true, 'Without this, spreadsheets turn 1/2 into a date. Untick it if a program other than a spreadsheet will read the file.');
      list.forEach(([name, title]) => {
        const b = el('button', { type: 'button', class: 'btn btn-sm', text: title + '.csv' });
        b.addEventListener('click', () => withTables(b, async (out) => {
          window.Sheets.download(stem + '-' + name + '.csv', window.Sheets.toCsv(out.tables[name], guard.input.checked), 'text/csv;charset=utf-8');
        }));
        csvRow.appendChild(b);
      });
      ways.appendChild(way(3, 'CSV files', 'One plain file per table, for File → Import in Google Sheets or for any other program.', el('div', null, [csvRow, guard])));

      // 4 and 5 need the spreadsheet key
      const base = location.origin;
      if (!key) {
        const on = el('button', { type: 'button', class: 'btn btn-sm', text: 'Switch on live links' });
        on.addEventListener('click', async () => {
          if (await A.attempt(() => A.api('admin.settings.save', { exportKey: 'new' }, 0), on)) { A.overview = null; reload(); }
        });
        const off = el('div', null, [el('p', 'small', 'Live links are switched off. Switching them on creates a secret key that lets a spreadsheet read results without your admin password.'), on]);
        ways.appendChild(way(4, 'A sheet that updates itself (=IMPORTDATA)', 'A formula that makes Google Sheets fetch the table from this site by itself.', off));
        ways.appendChild(way(5, 'A “Refresh results” button in your sheet (Apps Script)', 'A short script that fills one tab per table whenever you press the button (or every few minutes).', el('p', 'muted small', 'Needs live links switched on (see 4).')));
        return;
      }
      const formulas = el('div');
      list.forEach(([name, title]) => {
        const url = base + '/api/contest?export=' + name + '&contest=' + encodeURIComponent(id) + '&tz=' + encodeURIComponent(tz) + '&key=' + encodeURIComponent(key);
        formulas.appendChild(copyRow('=IMPORTDATA("' + url + '")', title));
      });
      formulas.appendChild(el('p', 'muted small', 'Paste a formula into cell A1 of an empty tab. Google refreshes it by itself from time to time (not instantly), so use it for a sheet that follows the contest, not for second-by-second scores. Live links may show an answer like 1/2 as a date; the other ways keep it as typed. Anyone who has a link can read that table: treat the sheet as private, and make a new key under Settings to cut old links off.'));
      ways.appendChild(way(4, 'A sheet that updates itself (=IMPORTDATA)', 'A formula that makes Google Sheets fetch the table from this site by itself.', formulas));

      const code = el('textarea', { class: 'code', rows: '9', readOnly: true, spellcheck: 'false' });
      code.value = appsScript(base, id, key, tz);
      const cb = el('button', { type: 'button', class: 'btn btn-sm', text: 'Copy the script' });
      cb.addEventListener('click', async () => K.toast((await window.Sheets.copy(code.value)) ? 'Script copied.' : 'Could not copy — select the text and copy it by hand.'));
      ways.appendChild(way(5, 'A “Refresh results” button in your sheet (Apps Script)',
        'In a Google Sheet open Extensions → Apps Script, replace what is there with this script, save, run “refreshContest” once and allow access. It always brings every table (one tab each) and keeps answers as text.',
        el('div', null, [code, el('div', 'row wrap', [cb])])));
    }
    paintWays();
    return null;
  }

  // ====================================================================================
  // Integrity
  // ====================================================================================
  const LEVEL_TEXT = { high: 'look closely', medium: 'worth a look', low: 'minor', clear: 'nothing noticed' };
  const STAT_CELLS = [
    ['Times away', (s) => s.awayCount],
    ['Time away', (s) => (s.absentMs ? K.fmtSpan(s.absentMs) : '0 s')],
    ['Longest', (s) => (s.longestAwayMs ? K.fmtSpan(s.longestAwayMs) : '—')],
    ['Copy tries', (s) => s.copyCount],
    ['Pastes', (s) => s.pasteCount],
    ['Fullscreen exits', (s) => s.fsExitCount],
    ['Devices', (s) => s.deviceCount],
    ['Reloads', (s) => s.reloads],
  ];

  function eventDetail(ev) {
    const x = ev.detail || {};
    const bits = [];
    if (ev.kind === 'away') bits.push(x.hidden ? 'tab hidden or window minimized' : 'another window or program was active');
    if (ev.kind === 'start' && x.ua) bits.push(x.ua + (x.touch ? ', touch screen' : '') + (x.w ? ', window ' + x.w + '×' + x.h : ''));
    if (ev.kind === 'small' && x.w) bits.push('window ' + x.w + '×' + x.h + ' on a ' + x.sw + '×' + x.sh + ' screen');
    if (x.combo) bits.push(x.combo);
    if (x.len) bits.push(x.len + ' characters');
    if (x.where) bits.push(x.where);
    if (x.blocked) bits.push('blocked');
    if (ev.kind === 'reload' && x.gap) bits.push('page was closed for ' + K.fmtSpan(x.gap));
    return bits.join(', ');
  }

  /** A strip from the start to the end of the contest with the moments this person was not on the page. */
  function timeline(c, m) {
    if (!c.startTime) return null;
    const from = c.startTime;
    const to = Math.max(from + 60000, Math.min(c.endTime, K.now()));
    const bar = el('div', { class: 'tl', title: 'From the start of the contest to ' + (K.now() < c.endTime ? 'now' : 'the end') });
    (m.events || []).forEach((ev) => {
      const span = ev.kind === 'away' || ev.kind === 'gap' || ev.kind === 'stall' || ev.kind === 'fs_exit';
      const point = ev.kind === 'copy' || ev.kind === 'cut' || ev.kind === 'key' || ev.kind === 'print' || ev.kind === 'menu' || ev.kind === 'paste' || ev.kind === 'reload';
      if (!span && !point) return;
      const a = Math.max(from, ev.at);
      const b = Math.min(to, ev.at + (span ? Math.max(ev.dur, 0) : 0));
      if (a > to || b < from) return;
      const seg = el('span', { class: 'tl-seg tl-' + ev.kind, title: ev.label + (ev.dur ? ' — ' + K.fmtSpan(ev.dur) : '') + ' at ' + K.fmtTime(ev.at) });
      seg.style.left = ((a - from) / (to - from) * 100).toFixed(2) + '%';
      seg.style.width = span ? Math.max(0.4, (b - a) / (to - from) * 100).toFixed(2) + '%' : '3px';
      bar.appendChild(seg);
    });
    return bar;
  }

  async function renderIntegrity(body, d) {
    const id = d.contest.id;
    const st = { data: null, open: new Set(), only: 'all' };
    const head = el('div');
    const list = el('div');
    body.append(head, list);
    const live = loader(() => A.api('admin.integrity', { contest: id }), (data) => { st.data = data; paint(); }, 15000,
      () => st.data && st.data.contest.state === 'running');

    function paint() {
      const data = st.data;
      const c = data.contest;
      if (A.contest) A.contest.contest = c;
      K.clear(head);
      K.clear(list);
      const g = c.options.integrity;
      const on = [g.monitor ? 'events recorded' : null, g.blockCopy ? 'copying blocked' : null, g.watermark ? 'watermark' : null, g.fullscreen ? 'fullscreen required' : null,
        g.keyboardLock ? 'keyboard lock' : null, g.hideOnBlur ? 'hidden when not active' : null, g.shuffle ? 'shuffled order' : null].filter(Boolean);
      head.appendChild(el('div', 'card slim', [
        el('p', null, [el('strong', null, 'Switched on for this contest: '), on.length ? on.join(' · ') : 'nothing', ' — ', el('a', { href: hash(id, 'setup'), text: 'change on the Setup tab' })]),
        el('p', 'muted small', 'Read this as a list of things worth asking about, never as proof. A video call, a notification, a parent walking in or a weak connection look exactly like looking something up — and a second phone or a person in the room is invisible to any website. Talk to the participant before drawing conclusions.'),
      ]));
      if (!g.monitor) head.appendChild(el('div', 'card notice', 'Recording of integrity events is switched off for this contest, so only devices and matching wrong answers can be shown.'));
      if (!data.entries.length) { list.appendChild(el('div', 'card center', [el('p', 'muted', 'Nobody has entered this contest yet.')])); return; }

      const counts = { high: 0, medium: 0, low: 0, clear: 0 };
      data.entries.forEach((e) => { counts[e.level]++; });
      const filters = el('div', 'row wrap level-filter');
      [['all', 'Everyone (' + data.entries.length + ')'], ['high', 'High (' + counts.high + ')'], ['medium', 'Medium (' + counts.medium + ')'], ['low', 'Low (' + counts.low + ')'], ['clear', 'Clear (' + counts.clear + ')']].forEach(([k, label]) => {
        filters.appendChild(el('button', { type: 'button', class: 'btn btn-sm' + (st.only === k ? ' btn-primary' : ''), text: label, onclick: () => { st.only = k; paint(); } }));
      });
      filters.appendChild(el('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh', onclick: () => live.load() }));
      head.appendChild(filters);

      if (data.similar.length) {
        const t = el('table', 'mini');
        t.appendChild(el('thead', null, [el('tr', null, ['Between', 'Same wrong answers', 'Which'].map((h) => el('th', null, h)))]));
        data.similar.slice(0, 30).forEach((p) => {
          t.appendChild(el('tr', null, [
            el('td', null, p.a + ' and ' + p.b),
            el('td', 'num', p.same + ' (of ' + p.aWrong + ' and ' + p.bWrong + ' wrong)'),
            el('td', null, p.shared.map((x) => (c.rounds > 1 ? 'R' + x.round + ' ' : '') + 'P' + x.n + ': ' + x.answer).join(' · ')),
          ]));
        });
        list.appendChild(el('div', 'card', [el('h3', null, 'Identical wrong answers'),
          el('p', 'muted small', 'Two entries giving the same wrong answer to several problems can mean answers were shared — or just a common mistake. Look at which problems they are.'),
          el('div', 'table-wrap', [t])]));
      }

      data.entries.filter((e) => st.only === 'all' || e.level === st.only).forEach((e) => {
        const card = el('div', 'card entry-int');
        card.appendChild(el('div', 'card-head', [
          el('h3', null, [e.name, el('span', 'badge level-' + e.level, e.level + ' · ' + LEVEL_TEXT[e.level])]),
          el('span', 'muted small', 'rank ' + e.rank + ' · score ' + e.score),
        ]));
        e.members.forEach((m) => {
          const keyId = e.entryId + ':' + m.userId;
          const isOpen = st.open.has(keyId);
          const block = el('div', 'member-int');
          block.appendChild(el('div', 'member-int-head', [
            el('span', null, [el('strong', null, m.name), el('span', 'muted small', ' ' + m.username), e.members.length > 1 ? el('span', 'badge level-' + m.level, m.level) : null]),
            el('span', 'muted small', m.devices.length ? m.devices.map((x) => x.info || 'unknown device').join(' + ') : 'no device seen'),
          ]));
          const tl = timeline(c, m);
          if (tl && g.monitor) block.appendChild(tl);
          if (m.reasons.length) block.appendChild(el('ul', 'reasons', m.reasons.map((x) => el('li', null, x))));
          else block.appendChild(el('p', 'muted small', m.stats.monitored ? 'Nothing noticed.' : 'No data yet.'));
          const cells = el('div', 'int-stats');
          STAT_CELLS.forEach(([label, fn]) => cells.appendChild(el('span', 'int-stat', [el('span', 'muted', label + ' '), el('strong', null, String(fn(m.stats)))])));
          block.appendChild(cells);
          const events = m.events || [];
          if (events.length) {
            const btn = el('button', { type: 'button', class: 'linklike small', text: isOpen ? 'Hide the event list' : 'Show all ' + K.plural(events.length, 'event') });
            btn.addEventListener('click', () => { if (isOpen) st.open.delete(keyId); else st.open.add(keyId); paint(); });
            block.appendChild(btn);
            if (isOpen) {
              const t = el('table', 'mini');
              t.appendChild(el('thead', null, [el('tr', null, ['Time', 'Into contest', 'What', 'For', 'Details'].map((h) => el('th', null, h)))]));
              events.slice().sort((a, b) => a.at - b.at).forEach((ev) => {
                t.appendChild(el('tr', null, [
                  el('td', null, K.fmtTime(ev.at)),
                  el('td', 'num', c.startTime ? K.fmtDuration(Math.max(0, ev.at - c.startTime)) : ''),
                  el('td', null, ev.label),
                  el('td', 'num', ev.dur ? K.fmtSpan(ev.dur) : ''),
                  el('td', 'muted small', eventDetail(ev)),
                ]));
              });
              block.appendChild(el('div', 'table-wrap', [t]));
            }
          }
          card.appendChild(block);
        });
        list.appendChild(card);
      });
      list.appendChild(el('p', 'muted small', [
        'Bar: from the start of the contest to the end. ', el('span', 'tl-legend tl-away'), ' away from the page · ', el('span', 'tl-legend tl-gap'), ' no contact with the page · ',
        el('span', 'tl-legend tl-fs_exit'), ' outside fullscreen · ', el('span', 'tl-legend tl-copy'), ' copy, paste, shortcut or reload. ',
        'These records are deleted automatically ' + (A.overview && A.overview.settings.retainIntegrityDays ? A.overview.settings.retainIntegrityDays + ' days after the contest ends' : 'only when you delete them') + ' (Settings).',
      ]));
    }

    await live.load();
    return live.stop;
  }

  A.tabs.participants = { render: renderParticipants };
  A.tabs.results = { render: renderResults };
  A.tabs.integrity = { render: renderIntegrity };
})();
