/* Leaderboard and results page (leaderboard.html).
   Shows what the organizers allow for the chosen contest: the live ranking of a guts round, and after a contest
   the final ranking and — to someone who took part and is logged in — their own answers marked right or wrong. */
(function () {
  'use strict';

  const K = window.Kit;
  const $ = (s) => document.querySelector(s);
  const el = K.el;
  const LIVE_REFRESH_MS = 20000;
  const SLOW_REFRESH_MS = 60000;

  let contests = [];
  let current = null;     // contest id being shown
  let schedule = null;    // { state, startTime, endTime } of the shown contest, for the header clock
  let loading = false;
  let lastLoad = 0;
  let live = false;

  function setHeader(title) {
    $('#contest-name').textContent = title;
    document.title = title + ' — leaderboard';
  }

  function renderRanking(d) {
    const table = K.clear($('#board'));
    const guts = d.contest.format === 'guts';
    const head = el('tr', null, [el('th', 'num', '#'), el('th', null, d.contest.teamBased ? 'Team' : 'Name'), el('th', 'num', 'Score')]);
    if (guts) head.appendChild(el('th', 'num', 'Rounds in'));
    table.appendChild(el('thead', null, [head]));
    const body = el('tbody');
    d.rows.forEach((r, i) => {
      const tr = el('tr', (i < 3 && r.score > 0 ? 'top' : '') + (r.you ? ' you' : ''), [
        el('td', 'num', String(r.rank)),
        el('td', null, r.name + (r.you ? ' (you)' : '')),
        el('td', 'num score', String(r.score)),
      ]);
      if (guts) tr.appendChild(el('td', 'num', r.rounds + ' / ' + d.contest.rounds));
      body.appendChild(tr);
    });
    if (!d.rows.length) body.appendChild(el('tr', null, [el('td', { class: 'muted', colSpan: guts ? 4 : 3, text: 'Nobody has entered yet.' })]));
    table.appendChild(body);
    $('#board-foot').textContent = d.final
      ? 'Final results. ' + (d.maxScore ? 'Highest possible score: ' + d.maxScore + '.' : '')
      : 'Live — only total scores are shown. Updates by itself.';
    $('#rank-card').hidden = false;
  }

  function renderOwn(d) {
    $('#own-title').textContent = d.contest.teamBased ? 'Your team’s results — ' + d.name : 'Your results — ' + d.name;
    $('#own-score').textContent = d.score + ' / ' + d.maxScore;
    $('#own-rank').textContent = d.rank ? 'Place ' + d.rank + ' of ' + d.of : '';
    const box = K.clear($('#own-rounds'));
    const multi = d.contest.rounds > 1;
    d.rounds.forEach((r) => {
      const wrap = el('div', 'result-round');
      if (multi) wrap.appendChild(el('h3', null, 'Round ' + r.round + (r.submitted ? ' — ' + K.plural(r.points, 'point') : ' — not submitted')));
      r.problems.forEach((q) => {
        const item = el('div', 'result-item');
        item.appendChild(el('div', 'problem-head', [el('span', null, 'Problem ' + q.n), el('span', 'muted', q.points ? K.plural(q.points, 'pt') : '')]));
        const text = el('div', 'problem-text');
        K.renderRichText(text, q.text);
        item.appendChild(text);
        if (q.image) item.appendChild(el('img', { class: 'problem-image', src: q.image, alt: 'Figure for this problem' }));
        const line = el('div', 'result-line');
        if (r.submitted) {
          const yours = el('span');
          K.renderAnswer(yours, q.yours, '(blank)');
          line.appendChild(el('span', q.correct ? 'mark-ok' : 'mark-bad', q.correct ? '✓ Correct' : '✗ Not correct'));
          line.appendChild(el('div', 'ans', [el('span', 'muted', d.contest.teamBased ? 'Your team answered:' : 'You answered:'), yours]));
        } else {
          line.appendChild(el('span', 'muted', 'Not submitted'));
        }
        if (d.key && q.accepted) {
          const acc = el('span');
          K.renderAnswer(acc, q.accepted.split('|')[0], '');
          line.appendChild(el('div', 'ans', [el('span', 'muted', 'Answer:'), acc]));
        }
        item.appendChild(line);
        if (d.key && q.solution) {
          const sol = el('div', 'problem-text');
          K.renderRichText(sol, q.solution);
          item.appendChild(el('details', null, [el('summary', null, 'Solution'), sol]));
        }
        wrap.appendChild(item);
      });
      box.appendChild(wrap);
    });
    if (!d.rounds.length) box.appendChild(el('p', 'muted', 'Nothing was submitted.'));
    $('#own-card').hidden = false;
  }

  async function load(quiet) {
    if (!current || loading) return;
    loading = true;
    const id = current;
    const token = K.getToken();
    try {
      const d = await K.api({ action: 'leaderboard', contest: id, token }, 1);
      if (id !== current) return;   // the visitor switched contest meanwhile
      lastLoad = Date.now();
      if (!d.ok && !d.hidden) throw new Error(d.error || 'The server returned an error.');
      const c = d.contest;
      schedule = { state: d.state, startTime: d.startTime, endTime: d.endTime };
      K.paintTimer(schedule);
      setHeader(c.title);
      $('#board-title').textContent = c.title;
      const stateLabel = { unscheduled: 'Not scheduled yet', before: 'Starts ' + K.fmtDate(d.startTime), running: 'In progress', ended: 'Ended ' + K.fmtDate(d.endTime) }[d.state] || '';
      $('#board-sub').textContent = c.formatLabel + ' · ' + stateLabel;
      $('#board-updated').textContent = 'Updated ' + K.fmtTime(Date.now());
      live = !!(d.ok && d.live);
      if (d.ok) {
        $('#hidden-card').hidden = true;
        renderRanking(d);
      } else {
        $('#rank-card').hidden = true;
        $('#hidden-text').textContent = d.error;
        const link = $('#login-link');
        link.hidden = !d.needLogin;
        link.href = 'index.html';
        $('#hidden-card').hidden = false;
      }
      // A logged-in participant may also see their own answers once results are out.
      $('#own-card').hidden = true;
      if (token && c.resultsOut) {
        const r = await K.api({ action: 'results', contest: id, token }, 1);
        if (id !== current) return;
        if (r.ok) {
          renderOwn(r);
          if (!d.ok) $('#hidden-card').hidden = true;      // no ranking for this contest, but their own results are shown
        }
      }
      K.showView('board');
    } catch (err) {
      if (K.view() === 'board' && quiet) K.toast(err.message, 'error');
      else { $('#error-msg').textContent = err.message; K.showView('error'); }
    } finally {
      loading = false;
    }
  }

  function choose(id) {
    current = id;
    schedule = null;
    try { history.replaceState(null, '', id ? '?contest=' + encodeURIComponent(id) : location.pathname); } catch (e) { /* ignore */ }
    $('#back-link').href = 'index.html' + (id ? '?contest=' + encodeURIComponent(id) : '');
    K.showView('loading');
    load(false);
  }

  async function refreshContests() {
    const d = await K.api({ action: 'status' });
    if (!d.ok) throw new Error(d.setup ? 'This site is still being set up.' : (d.error || 'The server returned an error.'));
    contests = d.contests || [];
    if (!contests.length) { K.showView('empty'); return false; }
    K.fillContestSelect($('#contest-select'), contests, current || K.urlParam('contest'));
    return true;
  }

  async function init() {
    $('#retry-btn').addEventListener('click', () => window.location.reload());
    $('#contest-select').addEventListener('change', (ev) => choose(ev.target.value));
    try {
      if (!(await refreshContests())) return;
    } catch (err) {
      $('#error-msg').textContent = err.message;
      K.showView('error');
      return;
    }
    choose($('#contest-select').value);
    setInterval(() => K.paintTimer(schedule), 250);
    setInterval(() => {
      if (document.hidden) return;
      if (Date.now() - lastLoad >= (live ? LIVE_REFRESH_MS : SLOW_REFRESH_MS)) load(true);
    }, 5000);
    setInterval(() => { refreshContests().catch(() => {}); }, 120000);
  }

  init();
})();
