/* Organizer pages: the problem editor (a contest's "Problems" tab), figures, and importing from LaTeX or a spreadsheet. */
(function () {
  'use strict';

  const A = window.Admin;
  const K = window.Kit;
  const el = K.el;
  const SAVE_DELAY_MS = 900;
  const MAX_IMAGE_CHARS = 900000;

  // ---------- figures ----------
  const readAs = (file, how) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new Error('Could not read that file.'));
    if (how === 'text') fr.readAsText(file); else fr.readAsDataURL(file);
  });

  const loadImage = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That file is not an image the browser can read.'));
    img.src = src;
  });

  /** A picked file → something the server stores: SVG markup, or a data: image small enough to keep. */
  async function fileToFigure(file) {
    if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
      const text = await readAs(file, 'text');
      if (!/<svg[\s>]/i.test(text)) throw new Error('That SVG file does not contain an image.');
      return text;
    }
    if (!/^image\//.test(file.type)) throw new Error('Choose an image file (PNG, JPEG, GIF, WebP or SVG). For a PDF figure, export it as SVG or PNG first.');
    const dataUrl = await readAs(file, 'dataurl');
    if (dataUrl.length <= MAX_IMAGE_CHARS && /^data:image\/(png|jpeg|gif|webp)[;,]/i.test(dataUrl)) return dataUrl;
    // Too large (or a format the server does not keep): shrink it. Figures do not need more than ~1600 pixels.
    const img = await loadImage(dataUrl);
    let scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    for (let i = 0; i < 7; i++) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const out = canvas.toDataURL('image/jpeg', 0.86);
      if (out.length <= MAX_IMAGE_CHARS) return out;
      scale *= 0.75;
    }
    throw new Error('That image is too large even after shrinking. Export it smaller, or as SVG.');
  }

  function asyDialog(initial, onUse) {
    A.modal('Asymptote figure', (body, close, foot) => {
      const code = el('textarea', { rows: '11', class: 'code', spellcheck: 'false' });
      code.value = initial || 'size(160);\ndraw(unitcircle);\ndot((0,0));\nlabel("$O$", (0,0), SW);';
      const aops = A.checkbox('The code comes from AoPS (adds “import olympiad; import cse5;” in front)', false);
      const out = el('div', 'asy-out');
      let result = null;
      const use = el('button', { type: 'button', class: 'btn btn-primary', text: 'Use this figure', disabled: true });
      const compile = el('button', { type: 'button', class: 'btn', text: 'Draw it' });
      compile.addEventListener('click', async () => {
        K.clear(out).appendChild(el('p', 'muted', 'Drawing… (this can take a few seconds)'));
        use.disabled = true;
        result = null;
        compile.disabled = true;
        try {
          const d = await A.api('admin.asy', { code: code.value, preamble: aops.input.checked ? 'import olympiad; import cse5;' : '' }, 0);
          result = { image: d.image, source: (aops.input.checked ? 'import olympiad; import cse5;\n' : '') + code.value.trim() };
          K.clear(out).appendChild(el('img', { class: 'problem-image', src: d.image, alt: 'The compiled figure' }));
          use.disabled = false;
        } catch (err) {
          K.clear(out).appendChild(el('pre', 'error asy-error', err.message));
        } finally {
          compile.disabled = false;
        }
      });
      use.addEventListener('click', () => { if (result) { close(); onUse(result); } });
      body.append(
        el('p', 'muted small', 'Browsers cannot run Asymptote, so the code is sent to the Asymptote project’s own public server (asymptote.ualberta.ca) and the finished drawing is stored with the problem. If that server is unavailable, run “asy -f svg figure.asy” on your computer and upload the SVG instead.'),
        code, aops, out);
      foot.append(el('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: close }), compile, use);
    }, { wide: true });
  }

  function pasteFigureDialog(onUse) {
    A.modal('Figure from SVG code or a link', (body, close, foot) => {
      const ta = el('textarea', { rows: '8', class: 'code', spellcheck: 'false', placeholder: '<svg xmlns="http://www.w3.org/2000/svg" …>…</svg>\n\nor\n\nhttps://example.com/figure.png' });
      const err = el('p', { class: 'error', hidden: true });
      const use = el('button', { type: 'button', class: 'btn btn-primary', text: 'Use' });
      use.addEventListener('click', () => {
        const v = ta.value.trim();
        if (!/^<\?xml|^<svg[\s>]|^<!DOCTYPE svg|^https:\/\//i.test(v)) { err.textContent = 'Paste SVG code (it starts with <svg) or a link that starts with https://'; err.hidden = false; return; }
        close();
        onUse(v);
      });
      body.append(el('p', 'muted small', 'Paste the SVG code of a figure (for example exported from Asymptote, TikZ, GeoGebra or Desmos), or the https:// link of an image. A stored SVG or uploaded image is better than a link: it cannot disappear, and participants’ browsers do not contact another website.'), ta, err);
      foot.append(el('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: close }), use);
    });
  }

  // ---------- one problem ----------
  function editor(contestId, p, multi, onChange) {
    const key = p.round + ':' + p.n;
    const status = el('span', 'ped-status muted small', '');
    const points = el('input', { type: 'number', min: '0', max: '1000', value: String(p.filled || p.answers ? p.points : (p.points || 1)), class: 'ped-points' });
    const text = el('textarea', { rows: '5', class: 'code ped-body', spellcheck: 'true', placeholder: 'Problem statement. Math goes between $…$ — e.g. Compute $\\frac{1}{2}+\\frac{1}{3}$.' });
    text.value = p.body;
    const preview = el('div', 'problem-text preview-box');
    const answers = el('input', { type: 'text', class: 'code', maxlength: '1000', value: p.answers, spellcheck: 'false', placeholder: 'e.g. \\frac{5}{6}   or   1/2|0.5' });
    const answersPreview = el('div', 'ped-answers');
    const tryInput = el('input', { type: 'text', class: 'code', maxlength: '200', spellcheck: 'false', placeholder: 'type what a participant might enter' });
    const tryOut = el('span', 'ped-try small');
    const solution = el('textarea', { rows: '3', class: 'code', placeholder: 'Optional. Shown with the results only if you switch that on.' });
    solution.value = p.solution;
    const fig = el('div', 'ped-figure');
    const st = { dirty: {}, timer: null, saving: false, image: p.image, imageSource: p.imageSource, pointsTouched: !!(p.filled || p.answers) };

    const paintPreview = () => {
      if (text.value.trim()) K.renderRichText(preview, text.value);
      else K.clear(preview).appendChild(el('span', 'muted', 'The problem appears here as participants will see it.'));
    };
    const paintAnswers = () => {
      K.clear(answersPreview);
      const alts = answers.value.split('|').map((x) => x.trim()).filter(Boolean);
      if (!alts.length) {
        answersPreview.appendChild(text.value.trim()
          ? el('span', 'warn small', 'No accepted answer yet — every answer would be marked wrong.')
          : el('span', 'muted small', 'No accepted answer yet.'));
        return;
      }
      alts.forEach((a, i) => {
        if (i) answersPreview.appendChild(el('span', 'muted small', 'or'));
        const span = el('span', 'ans-chip');
        K.renderAnswer(span, a, '');
        answersPreview.appendChild(span);
      });
    };
    const paintFigure = () => {
      K.clear(fig);
      if (st.image) fig.appendChild(el('img', { class: 'ped-thumb', src: st.image, alt: 'Figure' }));
      const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,.svg', hidden: true });
      file.addEventListener('change', async () => {
        if (!file.files.length) return;
        try {
          const value = await fileToFigure(file.files[0]);
          await saveFigure(value, '');
        } catch (err) { K.toast(err.message, 'error', 7000); }
        file.value = '';
      });
      const row = el('div', 'row wrap', [
        el('span', 'muted small', st.image ? 'Figure:' : 'No figure.'),
        el('button', { type: 'button', class: 'btn btn-sm', text: st.image ? 'Replace with an image…' : 'Add an image…', onclick: () => file.click() }),
        el('button', { type: 'button', class: 'btn btn-sm', text: st.imageSource ? 'Edit Asymptote…' : 'Asymptote…', onclick: () => asyDialog(st.imageSource, (r) => saveFigure(r.image, r.source)) }),
        el('button', { type: 'button', class: 'btn btn-sm', text: 'SVG code or link…', onclick: () => pasteFigureDialog((v) => saveFigure(v, '')) }),
        st.image || st.imageSource ? el('button', { type: 'button', class: 'btn btn-sm', text: 'Remove figure', onclick: () => saveFigure('', '') }) : null,
        file,
      ]);
      fig.appendChild(row);
      if (st.imageSource && !st.image) fig.appendChild(el('p', 'warn small', 'This problem has Asymptote code that has not been drawn yet. Open “Edit Asymptote…”, or press “Compile figures” at the top.'));
    };

    function setStatus(kind, textValue) {
      status.textContent = textValue;
      status.className = 'ped-status small ' + (kind === 'error' ? 'error' : kind === 'ok' ? 'ok' : 'muted');
    }

    async function flush() {
      clearTimeout(st.timer);
      st.timer = null;
      if (st.saving || !Object.keys(st.dirty).length) return;
      const sending = st.dirty;
      st.dirty = {};
      st.saving = true;
      setStatus('', 'Saving…');
      try {
        await A.api('admin.problem.save', { contest: contestId, problem: Object.assign({ round: p.round, n: p.n }, sending) }, 1);
        setStatus('ok', '✓ Saved');
      } catch (err) {
        st.dirty = Object.assign(sending, st.dirty);       // keep what was not saved; newer typing wins
        setStatus('error', 'Not saved: ' + err.message);
      } finally {
        st.saving = false;
        if (Object.keys(st.dirty).length && !status.classList.contains('error')) schedule();
        onChange();
      }
    }
    function schedule() {
      clearTimeout(st.timer);
      st.timer = setTimeout(flush, SAVE_DELAY_MS);
      setStatus('', 'Typing…');
      onChange();
    }
    const touch = (field, value) => {
      st.dirty[field] = value;
      // A problem that is being written for the first time gets its point value saved with it.
      if (!st.pointsTouched) { st.dirty.points = Number(points.value) || 0; st.pointsTouched = true; }
      schedule();
    };

    async function saveFigure(image, source) {
      setStatus('', 'Saving figure…');
      try {
        await A.api('admin.problem.save', { contest: contestId, problem: { round: p.round, n: p.n, image, imageSource: source } }, 0);
        // Show it right away: stored images come back as links only after a reload.
        st.image = image ? (/^https:\/\//i.test(image) || /^data:/i.test(image) ? image : K.imageSrc(image)) : '';
        st.imageSource = source;
        setStatus('ok', '✓ Saved');
        paintFigure();
        onChange();
      } catch (err) {
        setStatus('error', 'Figure not saved: ' + err.message);
      }
    }

    let tryTimer = null;
    const runTry = () => {
      clearTimeout(tryTimer);
      const given = tryInput.value;
      if (!given.trim()) { tryOut.textContent = ''; return; }
      tryTimer = setTimeout(async () => {
        try {
          const d = await A.api('admin.grade', { given, accepted: answers.value });
          if (tryInput.value !== given) return;
          tryOut.textContent = d.correct ? '✓ would be marked correct' : '✗ would be marked wrong';
          tryOut.className = 'ped-try small ' + (d.correct ? 'ok' : 'error');
        } catch (err) { tryOut.textContent = ''; }
      }, 350);
    };

    text.addEventListener('input', () => { paintPreview(); if (!answers.value.trim()) paintAnswers(); touch('body', text.value); });
    answers.addEventListener('input', () => { paintAnswers(); touch('answers', answers.value); runTry(); });
    points.addEventListener('input', () => { st.pointsTouched = true; touch('points', Number(points.value) || 0); });
    solution.addEventListener('input', () => touch('solution', solution.value));
    tryInput.addEventListener('input', runTry);
    [text, answers, points, solution].forEach((x) => x.addEventListener('blur', () => { if (Object.keys(st.dirty).length) flush(); }));

    paintPreview();
    paintAnswers();
    paintFigure();

    const node = el('div', { class: 'card ped', id: 'p-' + p.round + '-' + p.n }, [
      el('div', 'ped-head', [
        el('strong', null, (multi ? 'Round ' + p.round + ' · ' : '') + 'Problem ' + p.n),
        el('label', 'ped-points-label', ['Points ', points]),
        status,
      ]),
      el('div', 'ped-grid', [text, preview]),
      el('div', 'ped-grid', [
        el('div', null, [el('label', null, 'Accepted answer(s)'), answers, el('p', 'muted small field-hint', 'Several spellings? Separate them with |'), answersPreview]),
        el('div', null, [el('label', null, 'Test an answer'), tryInput, el('p', 'field-hint', [tryOut])]),
      ]),
      fig,
      el('details', null, [el('summary', 'small', 'Solution (optional)'), solution]),
    ]);
    return {
      node, key,
      pending: () => Object.keys(st.dirty).length > 0 || st.saving,
      flush,
      state: () => ({ round: p.round, n: p.n, body: text.value, answers: answers.value, points: Number(points.value) || 0, image: st.image, imageSource: st.imageSource }),
      figure: saveFigure,
    };
  }

  // ---------- import ----------
  function importDialog(d, reload) {
    const c = d.contest;
    const slots = c.rounds * c.perRound;
    A.modal('Import problems', (body, close, foot) => {
      let mode = 'tex';
      let parsed = null;       // { placed, dropped, notes, how }
      const modeRow = el('div', 'tabs');
      const texTab = el('button', { type: 'button', class: 'tab', text: 'From LaTeX', 'aria-selected': 'true' });
      const tabTab = el('button', { type: 'button', class: 'tab', text: 'From a spreadsheet', 'aria-selected': 'false' });
      modeRow.append(texTab, tabTab);
      const help = el('div', 'muted small');
      const ta = el('textarea', { rows: '10', class: 'code', spellcheck: 'false' });
      const file = el('input', { type: 'file', accept: '.tex,.txt,.csv,.tsv,text/plain' });
      file.addEventListener('change', async () => { if (file.files.length) { ta.value = await readAs(file.files[0], 'text'); read(); } });
      const contestPick = el('select', { hidden: true });
      const defPoints = el('input', { type: 'number', min: '0', max: '1000', value: '1' });
      const replace = A.checkbox('Remove all problems that are in this contest now, and keep only the imported ones', false, 'Without this, imported problems overwrite the same positions and everything else stays.');
      const out = el('div', 'import-out');
      const go = el('button', { type: 'button', class: 'btn btn-primary', text: 'Import', disabled: true });

      const setMode = (m) => {
        mode = m;
        texTab.setAttribute('aria-selected', String(m === 'tex'));
        tabTab.setAttribute('aria-selected', String(m === 'table'));
        K.clear(help);
        if (m === 'tex') {
          ta.placeholder = '\\begin{problem}\nWhat is $\\frac{1}{2}+\\frac{1}{3}$?\n\\answer{\\frac{5}{6}}\n\\end{problem}';
          help.append(
            'Paste your .tex source or choose the file. Problems are found as \\begin{problem}…\\end{problem}, as \\item entries, as “Problem 3.” / “3.” lines, or as paragraphs. ',
            'Inside a problem, mark the answer with ', el('code', null, '\\answer{42}'), ' or a line ', el('code', null, '% answer: 42'), ' (several accepted spellings: ', el('code', null, '% answer: 1/2 | 0.5'),
            '), points with ', el('code', null, '\\points{5}'), ', a solution with \\begin{solution}…\\end{solution}, and a figure as [asy]…[/asy]. ',
            c.rounds > 1 ? 'A line “% round 2” or \\section{Round 2} starts the next round; without such lines the problems fill the rounds in order.' : '');
        } else {
          ta.placeholder = 'Round\tProblem #\tProblem\tAnswer\tPoints\tImage';
          help.append('Copy the rows in your spreadsheet (with the header row) and paste them here. Columns are recognised by their names: Round, Problem #, Problem (or Text), Answer, Points, Image, Solution. This also reads the Problems tab of the old Google Sheet version of this site.');
        }
        read();
      };
      texTab.addEventListener('click', () => setMode('tex'));
      tabTab.addEventListener('click', () => setMode('table'));

      function read() {
        K.clear(out);
        go.disabled = true;
        parsed = null;
        contestPick.hidden = true;
        if (!ta.value.trim()) return;
        let problems;
        let notes;
        let how = '';
        if (mode === 'tex') {
          const r = window.TexImport.parseTex(ta.value);
          problems = r.problems; notes = r.notes.slice(); how = r.how;
        } else {
          const r = window.TexImport.parseTable(ta.value);
          problems = r.problems; notes = r.notes.slice();
          if (r.contests.length > 1) {
            const keep = contestPick.value;
            K.clear(contestPick);
            r.contests.forEach((x) => contestPick.appendChild(el('option', { value: x, text: 'Rows of contest “' + x + '”' })));
            contestPick.value = r.contests.includes(keep) ? keep : (r.contests.includes(c.id) ? c.id : r.contests[0]);
            contestPick.hidden = false;
            problems = problems.filter((p) => p.contest === contestPick.value);
          }
          problems.forEach((p, i) => {
            if (p.image && !/^<\?xml|^<svg[\s>]|^<!DOCTYPE svg|^https:\/\/|^data:image\//i.test(p.image)) {
              notes.push('Row ' + (i + 1) + ': the image “' + p.image.slice(0, 40) + '” was left out (it must be SVG code or an https:// link).');
              p.image = '';
            }
          });
        }
        const a = window.TexImport.assign(problems, c.rounds, c.perRound);
        parsed = { placed: a.placed, dropped: a.dropped };
        if (!a.placed.length && !a.dropped) { out.appendChild(el('p', 'warn', 'No problems were found in that text.')); notes.forEach((n) => out.appendChild(el('p', 'muted small', n))); return; }
        out.appendChild(el('p', null, [el('strong', null, K.plural(a.placed.length, 'problem') + ' ready to import'), how ? ' (read as ' + how + ').' : '.']));
        if (a.dropped) {
          out.appendChild(el('p', 'warn', K.plural(a.dropped, 'problem') + ' did not fit: this contest has room for ' + slots + (c.rounds > 1 ? ' (' + c.rounds + ' rounds of ' + c.perRound + ')' : '') + '. Make the contest bigger on the Setup tab first, then import again.'));
        }
        notes.forEach((n) => out.appendChild(el('p', 'muted small', n)));
        const table = el('table', 'import-table');
        table.appendChild(el('thead', null, [el('tr', null, ['Position', 'Problem', 'Answer', 'Points', 'Figure'].map((h) => el('th', null, h)))]));
        const tb = el('tbody');
        a.placed.forEach((p) => {
          const stmt = el('div', 'problem-text small-preview');
          K.renderRichText(stmt, p.body);
          tb.appendChild(el('tr', null, [
            el('td', null, (c.rounds > 1 ? 'R' + p.round + ' · ' : '') + 'P' + p.n),
            el('td', null, [stmt]),
            el('td', null, p.answers ? [el('code', null, p.answers)] : [el('span', 'warn small', 'none')]),
            el('td', 'num', p.points == null ? '(' + (Number(defPoints.value) || 0) + ')' : String(p.points)),
            el('td', null, p.asy ? 'Asymptote' : p.image ? 'yes' : ''),
          ]));
        });
        table.appendChild(tb);
        out.appendChild(el('div', 'table-wrap', [table]));
        go.textContent = 'Import ' + K.plural(a.placed.length, 'problem');
        go.disabled = !a.placed.length;
      }
      let readTimer = null;
      ta.addEventListener('input', () => { clearTimeout(readTimer); readTimer = setTimeout(read, 400); });
      contestPick.addEventListener('change', read);
      defPoints.addEventListener('input', () => { clearTimeout(readTimer); readTimer = setTimeout(read, 400); });

      go.addEventListener('click', async () => {
        if (!parsed || !parsed.placed.length) return;
        if (replace.input.checked && d.entries && !(await K.confirmBox('Replace the problems?', 'This contest already has participants. Replacing the problems does not change answers that were already submitted.', 'Replace', true))) return;
        go.disabled = true;
        const def = Number(defPoints.value) || 0;
        const list = parsed.placed.map((p) => {
          const o = { round: p.round, n: p.n, body: p.body || '', answers: p.answers || '', points: p.points == null ? def : p.points, solution: p.solution || '' };
          if (p.image) o.image = p.image;
          if (p.asy) { o.imageSource = p.asy; if (!p.image) o.image = ''; }
          return o;
        });
        try {
          // In pieces, so that many problems with pasted SVG figures never make one request too large.
          let first = true;
          let batch = [];
          let size = 0;
          const send = async () => {
            if (!batch.length && !first) return;
            await A.api('admin.problems.import', { contest: c.id, problems: batch, replace: first && replace.input.checked }, 0);
            first = false; batch = []; size = 0;
          };
          for (const p of list) {
            const len = JSON.stringify(p).length;
            if (batch.length && (size + len > 700000 || batch.length >= 40)) await send();
            batch.push(p); size += len;
          }
          await send();
          close();
          K.toast(K.plural(list.length, 'problem') + ' imported.');
          reload(list.some((p) => p.imageSource));
        } catch (err) {
          if (!(err.data && (err.data.auth || err.data.setup))) K.toast(err.message, 'error', 8000);
          go.disabled = false;
        }
      });

      body.append(modeRow, help, el('div', 'row wrap import-file', [file, contestPick]), ta,
        el('div', 'grid3', [A.field('Points for problems that do not say', defPoints)]), replace, out);
      foot.append(el('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: close }), go);
      setMode('tex');
    }, { wide: true });
  }

  // ---------- the tab ----------
  async function render(body, d) {
    const c = d.contest;
    const id = c.id;
    const multi = c.rounds > 1;
    const editors = [];
    const reload = (compileAfter) => {
      A.setDirty(false);
      if (compileAfter) { try { sessionStorage.setItem('contest.compile', id); } catch (e) { /* ignore */ } }
      A.go('#/contest/' + encodeURIComponent(id) + '/problems');
    };
    const refreshDirty = () => A.setDirty(editors.some((e) => e.pending()));

    const summary = el('span', 'muted');
    const paintSummary = () => {
      const st = editors.map((e) => e.state());
      const filled = st.filter((s) => s.body.trim() || s.image).length;
      const total = st.reduce((n, s) => n + (s.body.trim() || s.image || s.answers.trim() ? s.points : 0), 0);
      summary.textContent = filled + ' of ' + st.length + ' problems written · highest possible score ' + total;
    };
    const compileBtn = el('button', { type: 'button', class: 'btn btn-sm', text: 'Compile figures' });
    async function compileAll(onlyMissing) {
      const todo = editors.filter((e) => { const s = e.state(); return s.imageSource && (!onlyMissing || !s.image); });
      if (!todo.length) { K.toast('No problem has Asymptote code' + (onlyMissing ? ' waiting to be drawn.' : '.')); return; }
      compileBtn.disabled = true;
      let done = 0;
      let failed = 0;
      for (const e of todo) {
        const s = e.state();
        K.toast('Drawing figure ' + (done + failed + 1) + ' of ' + todo.length + '…', '', 30000);
        try {
          const r = await A.api('admin.asy', { code: s.imageSource }, 0);
          await e.figure(r.image, s.imageSource);
          done++;
        } catch (err) {
          failed++;
          if (err.data && err.data.asyDown) { K.toast(err.message, 'error', 10000); compileBtn.disabled = false; return; }
          const node = e.node.querySelector('.ped-status');
          if (node) { node.textContent = 'Figure: ' + err.message; node.className = 'ped-status small error'; }
        }
      }
      compileBtn.disabled = false;
      K.toast(K.plural(done, 'figure') + ' drawn' + (failed ? ', ' + failed + ' failed (see the messages on those problems).' : '.'), failed ? 'error' : '', 8000);
    }
    compileBtn.addEventListener('click', () => compileAll(false));

    const bar = el('div', 'card slim card-head', [
      summary,
      el('div', 'row wrap', [
        compileBtn,
        el('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Import problems…', onclick: () => importDialog(d, reload) }),
      ]),
    ]);
    body.appendChild(bar);
    body.appendChild(el('p', 'muted small', [
      'Changes save by themselves. Write problems the way you would in LaTeX: math between $…$ or $$…$$, plus \\textbf, \\emph, itemize / enumerate and line breaks. The right-hand side shows what participants will see. ',
      d.entries ? el('strong', null, 'This contest already has participants: edits show up for them right away, and if you change an accepted answer, press “Regrade” on the Participants & grades tab. ') : '',
      'To change how many problems there are, use the Setup tab.',
    ]));

    let lastRound = 0;
    d.problems.forEach((p) => {
      if (multi && p.round !== lastRound) { body.appendChild(el('h3', 'round-heading', 'Round ' + p.round)); lastRound = p.round; }
      const e = editor(id, p, multi, () => { refreshDirty(); paintSummary(); });
      editors.push(e);
      body.appendChild(e.node);
    });
    paintSummary();

    let wanted = null;
    try { wanted = sessionStorage.getItem('contest.compile'); sessionStorage.removeItem('contest.compile'); } catch (e) { /* ignore */ }
    if (wanted === id) compileAll(true);

    return () => { editors.forEach((e) => { if (e.pending()) e.flush(); }); A.setDirty(false); };
  }

  A.tabs.problems = { render };
})();
