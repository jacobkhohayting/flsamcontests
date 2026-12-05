/* Integrity monitor for the contest page.
 *
 * While a round is open, this notices things the page can see about itself — the tab being hidden, another
 * window becoming active, leaving fullscreen, copying problem text, print / screenshot shortcuts — and hands
 * them to app.js, which sends them to the server together with the answers.
 *
 * It does NOT (and cannot) see the screen, the camera, the microphone, other tabs or windows, other programs,
 * or anything typed outside this page. Everything it records is listed for participants before they enter a
 * contest (see describe() below) and on the privacy page. Participants are told right away when something
 * is noted, so nothing is recorded behind their back.
 */
window.Monitor = (function () {
  'use strict';

  const K = window.Kit;
  const AWAY_RECORD_MS = 500;       // shorter focus blips are ignored entirely
  const AWAY_TELL_MS = 2000;        // from here on the participant is told it was noted
  const STALL_MS = 20000;           // the page's own clock stopped for this long: device asleep / page frozen
  const QUEUE_MAX = 400;

  let m = null;                     // the running session, or null

  const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  function fsSupported() {
    const root = document.documentElement;
    if (!(root.requestFullscreen || root.webkitRequestFullscreen)) return false;
    return document.fullscreenEnabled !== false && document.webkitFullscreenEnabled !== false;
  }
  function requestFs() {
    const root = document.documentElement;
    try {
      if (root.requestFullscreen) return Promise.resolve(root.requestFullscreen({ navigationUI: 'hide' }));
      if (root.webkitRequestFullscreen) return Promise.resolve(root.webkitRequestFullscreen());
    } catch (err) { return Promise.reject(err); }
    return Promise.reject(new Error('unsupported'));
  }
  function exitFs() {
    try {
      if (!fsElement()) return;
      if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } catch (err) { /* ignore */ }
  }

  function deviceInfo() {
    const ua = navigator.userAgent || '';
    const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
      : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
      : /CrOS/.test(ua) ? 'ChromeOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Other';
    return browser + '/' + os;
  }
  const isTouch = () => { try { return window.matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } };

  // ---------- the queue of events waiting to be sent ----------
  const queueKey = (cfg) => 'contest.events.' + cfg.contestId + '.' + cfg.userId;
  const aliveKey = (cfg) => 'contest.alive.' + cfg.contestId + '.' + cfg.userId;

  function loadQueue(cfg) {
    const q = K.store.json(queueKey(cfg));
    return Array.isArray(q) ? q.slice(-QUEUE_MAX) : [];
  }
  function saveQueue() {
    if (m) K.store.set(queueKey(m.cfg), JSON.stringify(m.queue.slice(-QUEUE_MAX)));
  }

  function push(kind, at, dur, detail) {
    if (!m || !m.cfg.options.monitor) return;        // logging is off for this contest: nothing is kept
    m.seq++;
    m.queue.push({
      id: 'e' + Date.now().toString(36) + m.seq.toString(36) + Math.random().toString(36).slice(2, 5),
      k: kind,
      t: Math.round(at == null ? K.now() : at),
      d: Math.max(0, Math.round(dur || 0)),
      x: detail || {},
    });
    if (m.queue.length > QUEUE_MAX) m.queue.splice(0, m.queue.length - QUEUE_MAX);
    saveQueue();
  }

  const tell = (text, kind) => { if (m && m.cfg.onNotice) m.cfg.onNotice(text, kind); };
  const recording = () => !!(m && m.cfg.options.monitor);

  // ---------- leaving the page ----------
  const isAway = () => document.hidden || !document.hasFocus();

  function setVeil(on) {
    if (!m || !m.cfg.options.hideOnBlur) return;
    document.body.classList.toggle('veiled', !!on);
  }

  function checkAway() {
    if (!m) return;
    const away = isAway();
    if (away && m.awaySince == null) {
      m.awaySince = K.now();
      m.awayHidden = document.hidden;
      setVeil(true);
    } else if (away) {
      if (document.hidden) m.awayHidden = true;
    } else if (m.awaySince != null) {
      const d = K.now() - m.awaySince;
      if (d >= AWAY_RECORD_MS) push('away', m.awaySince, d, { hidden: !!m.awayHidden });
      if (d >= AWAY_TELL_MS && recording()) tell('You were away from the contest page for ' + K.fmtSpan(d) + '. This was noted for the organizers.', 'note');
      m.awaySince = null;
      m.awayHidden = false;
      setVeil(false);
    }
  }

  // ---------- fullscreen ----------
  function gate(show) {
    const g = document.getElementById('fs-gate');
    if (g) g.hidden = !show;
    document.body.classList.toggle('gated', !!show);
  }

  function lockKeys() {
    if (!m || !m.cfg.options.keyboardLock) return;
    try { if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {}); } catch (err) { /* not supported */ }
  }
  function unlockKeys() {
    try { if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock(); } catch (err) { /* ignore */ }
  }

  function onFsChange() {
    if (!m || !m.cfg.options.fullscreen) return;
    if (fsElement()) {
      if (m.fsOutSince != null) {
        push('fs_exit', m.fsOutSince, K.now() - m.fsOutSince, {});
        m.fsOutSince = null;
      }
      m.enteredFs = true;
      gate(false);
      lockKeys();
    } else if (!m.fsSkipped) {
      if (m.enteredFs && m.fsOutSince == null) {
        m.fsOutSince = K.now();
        if (recording()) tell('You left fullscreen. This was noted — go back to fullscreen to continue.', 'note');
      }
      gate(true);
    }
  }

  function enterFsClicked() {
    requestFs().then(() => { /* fullscreenchange does the rest */ }).catch(() => {
      const t = document.getElementById('fs-gate-text');
      if (t) t.textContent = 'Fullscreen did not start. Try the button again, or choose “My device can\'t do fullscreen” below.';
    });
  }

  function skipFsClicked() {
    if (!m) return;
    m.fsSkipped = true;
    if (m.fsOutSince != null) { push('fs_exit', m.fsOutSince, K.now() - m.fsOutSince, {}); m.fsOutSince = null; }
    push('fs_declined', null, 0, { fs: fsSupported() });
    gate(false);
  }

  // ---------- copying, printing, shortcuts ----------
  const inProblems = (node) => !!(m && node && m.cfg.container && m.cfg.container.contains(node.nodeType === 1 ? node : node.parentNode));
  const isField = (node) => !!node && node.nodeType === 1 && (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA');

  function onCopy(ev) {
    if (!m) return;
    if (isField(ev.target)) return;                          // copying your own answer is fine
    const sel = document.getSelection ? document.getSelection() : null;
    const from = sel && sel.anchorNode ? sel.anchorNode : ev.target;
    if (!inProblems(from) && !inProblems(ev.target)) return;
    const block = !!m.cfg.options.blockCopy;
    if (block) ev.preventDefault();
    push(ev.type === 'cut' ? 'cut' : 'copy', null, 0, { blocked: block, where: 'problem' });
    if (block) tell('Copying the problems is switched off during this contest' + (recording() ? ' (the attempt was noted).' : '.'), 'note');
  }

  function onPaste(ev) {
    if (!m || !isField(ev.target) || !inProblems(ev.target)) return;
    let len = 0;
    try { len = (ev.clipboardData.getData('text') || '').length; } catch (err) { /* unknown length */ }
    push('paste', null, 0, { len, where: 'answer' });       // the length only — never what was pasted
  }

  function onContextMenu(ev) {
    if (!m || !m.cfg.options.blockCopy || isField(ev.target) || !inProblems(ev.target)) return;
    ev.preventDefault();
    push('menu', null, 0, { blocked: true, where: 'problem' });
  }

  function onDragStart(ev) {
    if (m && m.cfg.options.blockCopy && inProblems(ev.target) && !isField(ev.target)) ev.preventDefault();
  }

  function onKeyDown(ev) {
    if (!m) return;
    const key = (ev.key || '').toLowerCase();
    const mod = ev.ctrlKey || ev.metaKey;
    let combo = '';
    if (mod && !ev.altKey && key === 'p') combo = 'Print';
    else if (mod && !ev.altKey && !ev.shiftKey && key === 's') combo = 'Save page';
    else if (mod && !ev.altKey && !ev.shiftKey && key === 'u') combo = 'View source';
    else if (key === 'f12' || (ev.ctrlKey && ev.shiftKey && (key === 'i' || key === 'j' || key === 'c')) || (ev.metaKey && ev.altKey && (key === 'i' || key === 'j' || key === 'c'))) combo = 'Developer tools';
    if (!combo) return;
    if (m.cfg.options.blockCopy) ev.preventDefault();
    push('key', null, 0, { combo, blocked: !!m.cfg.options.blockCopy });
  }

  function onKeyUp(ev) {
    if (m && ev.key === 'PrintScreen') push('key', null, 0, { combo: 'PrintScreen' });
  }

  function onBeforePrint() {
    if (!m) return;
    push('print', null, 0, { blocked: !!m.cfg.options.blockCopy });
    if (m.cfg.options.blockCopy) tell('Printing is switched off during this contest.', 'note');
  }

  // ---------- window size, displays ----------
  function checkSize() {
    if (!m) return;
    const sw = (window.screen && (screen.availWidth || screen.width)) || 0;
    const sh = (window.screen && (screen.availHeight || screen.height)) || 0;
    const w = window.outerWidth || window.innerWidth || 0;
    const h = window.outerHeight || window.innerHeight || 0;
    const small = !isTouch() && sw >= 1000 && w > 0 && w < 0.6 * sw;
    if (small && !m.small) push('small', null, 0, { w, h, sw, sh });
    m.small = small;
  }
  let sizeTimer = null;
  function onResize() { clearTimeout(sizeTimer); sizeTimer = setTimeout(checkSize, 1500); }

  // ---------- watermark ----------
  function applyWatermark() {
    const c = m && m.cfg.container;
    if (!c) return;
    if (!m.cfg.options.watermark || !m.cfg.label) { c.classList.remove('watermarked'); return; }
    const text = String(m.cfg.label).slice(0, 40).replace(/[<>&"']/g, ' ');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="340" height="170">' +
      '<text x="20" y="100" transform="rotate(-18 170 85)" font-family="sans-serif" font-size="15" fill="#000" fill-opacity="0.055">' + text + '</text></svg>';
    c.style.setProperty('--wm', 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")');
    c.classList.add('watermarked');
  }

  // ---------- ticking ----------
  function tick() {
    if (!m) return;
    const t = Date.now();
    const dt = t - m.lastTick;
    m.lastTick = t;
    if (dt > STALL_MS && m.awaySince == null && !document.hidden) push('stall', K.now() - dt, dt, {});
    checkAway();
    if (t - m.lastAlive > 5000) { m.lastAlive = t; K.store.set(aliveKey(m.cfg), String(K.now())); }
  }

  function onPageHide() {
    if (!m) return;
    K.store.set(aliveKey(m.cfg), String(K.now()));
    saveQueue();
    if (m.cfg.beacon && m.queue.length && navigator.sendBeacon) {
      try {
        const payload = m.cfg.beacon(m.queue.slice(0, 40));
        if (payload) navigator.sendBeacon(K.API_URL, new Blob([JSON.stringify(payload)], { type: 'application/json' }));
      } catch (err) { /* the events stay in the queue and go out next time */ }
    }
  }

  const LISTENERS = [
    [document, 'visibilitychange', checkAway], [window, 'blur', checkAway], [window, 'focus', checkAway], [window, 'pageshow', checkAway],
    [document, 'fullscreenchange', onFsChange], [document, 'webkitfullscreenchange', onFsChange],
    [document, 'copy', onCopy, true], [document, 'cut', onCopy, true], [document, 'paste', onPaste, true],
    [document, 'contextmenu', onContextMenu, true], [document, 'dragstart', onDragStart, true],
    [document, 'keydown', onKeyDown, true], [document, 'keyup', onKeyUp, true],
    [window, 'beforeprint', onBeforePrint], [window, 'resize', onResize], [window, 'pagehide', onPageHide],
  ];

  /**
   * Start (or keep) monitoring.
   * cfg: { contestId, userId, options, label, container, onNotice(text, kind), beacon(events) → payload }
   * Calling it again for the same contest (a new guts round) keeps the session and only refreshes the page hooks.
   */
  function start(cfg) {
    if (m && m.cfg.contestId === cfg.contestId && m.cfg.userId === cfg.userId) {
      m.cfg = cfg;
      applyWatermark();
      document.body.classList.toggle('no-copy', !!cfg.options.blockCopy);
      if (cfg.options.fullscreen && !fsElement() && !m.fsSkipped) gate(true);
      return;
    }
    stop();
    m = {
      cfg, queue: loadQueue(cfg), seq: 0,
      awaySince: null, awayHidden: false,
      fsOutSince: null, fsSkipped: false, enteredFs: false,
      small: false, lastTick: Date.now(), lastAlive: 0, timer: null,
    };
    LISTENERS.forEach((l) => l[0].addEventListener(l[1], l[2], l[3] || false));
    document.getElementById('fs-enter-btn').addEventListener('click', enterFsClicked);
    document.getElementById('fs-skip-btn').addEventListener('click', skipFsClicked);
    document.body.classList.toggle('no-copy', !!cfg.options.blockCopy);
    applyWatermark();

    // Was this round already open on this device a moment ago? Then this is a reload / reopened tab.
    const last = Number(K.store.get(aliveKey(cfg)) || 0);
    const sw = (window.screen && (screen.availWidth || screen.width)) || 0;
    const sh = (window.screen && (screen.availHeight || screen.height)) || 0;
    if (last && K.now() - last < 6 * 3600 * 1000) push('reload', null, 0, { gap: Math.max(0, Math.round(K.now() - last)) });
    else push('start', null, 0, { fs: fsSupported(), touch: isTouch(), w: window.innerWidth, h: window.innerHeight, sw, sh, ua: deviceInfo() });
    try { if (window.screen && screen.isExtended === true) push('screens', null, 0, { screens: true }); } catch (err) { /* not available */ }
    checkSize();

    if (cfg.options.fullscreen) {
      if (!fsSupported()) { m.fsSkipped = true; push('fs_declined', null, 0, { fs: false }); }
      else if (fsElement()) { m.enteredFs = true; lockKeys(); }
      else gate(true);
    }
    checkAway();
    m.timer = setInterval(tick, 1000);
  }

  function stop() {
    if (!m) return;
    if (m.awaySince != null) {                   // still away when the round closed: record what we know
      const d = K.now() - m.awaySince;
      if (d >= AWAY_RECORD_MS) push('away', m.awaySince, d, { hidden: !!m.awayHidden });
    }
    if (m.fsOutSince != null) push('fs_exit', m.fsOutSince, K.now() - m.fsOutSince, {});
    saveQueue();
    clearInterval(m.timer);
    clearTimeout(sizeTimer);
    LISTENERS.forEach((l) => l[0].removeEventListener(l[1], l[2], l[3] || false));
    document.getElementById('fs-enter-btn').removeEventListener('click', enterFsClicked);
    document.getElementById('fs-skip-btn').removeEventListener('click', skipFsClicked);
    document.body.classList.remove('veiled', 'gated', 'no-copy');
    if (m.cfg.container) m.cfg.container.classList.remove('watermarked');
    gate(false);
    unlockKeys();
    if (m.cfg.options.fullscreen) exitFs();
    K.store.del(aliveKey(m.cfg));
    m = null;
  }

  /** Events waiting to be sent (also those left over from before a reload). */
  function pending(cfg, max) {
    const q = m ? m.queue : (cfg ? loadQueue(cfg) : []);
    return q.slice(0, max || 40);
  }

  /** The server has stored these; forget them. */
  function sent(cfg, ids) {
    if (!ids || !ids.length) return;
    const gone = new Set(ids);
    if (m) { m.queue = m.queue.filter((e) => !gone.has(e.id)); saveQueue(); }
    else if (cfg) {
      const rest = loadQueue(cfg).filter((e) => !gone.has(e.id));
      if (rest.length) K.store.set(queueKey(cfg), JSON.stringify(rest)); else K.store.del(queueKey(cfg));
    }
  }

  /**
   * In plain words: what a contest with these options does and records. Shown before entering a contest, behind
   * the "Monitoring is on" badge, and (for all options) on the privacy page.
   */
  function describe(o) {
    const records = [];
    const does = [];
    if (o.monitor) {
      records.push('when you leave this page — switch tabs, minimize the window, or click into another window or program — and for how long (it cannot see where you went)');
      records.push('attempts to copy, cut or right-click the problems, and print, screenshot or developer-tools shortcuts');
      records.push('pasting into an answer box (only that it happened and how many characters — never the text)');
      records.push('which of your devices the page is open on, page reloads, and long silences (page closed, device asleep, no connection)');
      records.push('whether a second display is connected and whether the window is much smaller than the screen');
      if (o.fullscreen) records.push('leaving fullscreen, and for how long');
    }
    if (o.fullscreen) does.push('asks you to stay in fullscreen and hides the problems while you are not');
    if (o.keyboardLock) does.push('in fullscreen, keeps shortcuts such as Alt+Tab inside the page where the browser allows it (hold Esc to leave)');
    if (o.blockCopy) does.push('switches off copying, right-clicking and printing of the problems');
    if (o.hideOnBlur) does.push('hides the problems whenever this window is not the active one');
    if (o.watermark) does.push('shows your name faintly behind the problems');
    if (o.shuffle) does.push('shows the problems in a different order to each participant');
    const never = 'It never records your screen, camera, microphone, what you type outside the answer boxes, or anything in other tabs, windows or programs.';
    return { records, does, never, any: records.length + does.length > 0 };
  }

  /** Builds the describe() text as DOM nodes inside `box`. */
  function renderDescription(box, o, heading) {
    const d = describe(o);
    if (!d.any) {
      box.appendChild(K.el('p', null, 'This contest has no integrity monitoring: the page records only your answers.'));
      return d;
    }
    if (heading) box.appendChild(K.el('h3', 'sub', heading));
    if (d.records.length) {
      box.appendChild(K.el('p', null, 'During this contest the page notes, for the organizers:'));
      box.appendChild(K.el('ul', null, d.records.map((t) => K.el('li', null, t))));
    }
    if (d.does.length) {
      box.appendChild(K.el('p', null, d.records.length ? 'It also:' : 'During this contest the page:'));
      box.appendChild(K.el('ul', null, d.does.map((t) => K.el('li', null, t))));
    }
    box.appendChild(K.el('p', null, [K.el('strong', null, d.never)]));
    if (d.records.length) {
      box.appendChild(K.el('p', 'muted', 'You are told on screen whenever something is noted. A note is not an accusation: organizers look at these together with everything else, and things like a video call or a notification cause them too.'));
    }
    return d;
  }

  return { start, stop, pending, sent, describe, renderDescription, deviceInfo, active: () => !!m };
})();
