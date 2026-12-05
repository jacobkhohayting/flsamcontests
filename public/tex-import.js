/* Reading problems out of a LaTeX file or out of rows copied from a spreadsheet (admin page → Problems → Import).
   Pure text work: nothing here touches the page, so it is easy to test.

   LaTeX: problems are recognised, in this order of preference, as
     1. \begin{problem} ... \end{problem}      (also: prob, question, exercise)
     2. \problem ...  /  \question ...          (one command per problem)
     3. \item ...                               (top-level items of enumerate / itemize lists)
     4. lines starting "Problem 3." or "3." / "3)"
     5. paragraphs separated by blank lines
   Inside a problem, these are picked up and removed from the statement:
     answer      \answer{42}   \ans{42}   \begin{answer}42\end{answer}   % answer: 42   Answer: 42
     points      \points{5}    \pts{5}    % points: 5    \begin{problem}[5]
     solution    \begin{solution} ... \end{solution}
     figure      [asy] ... [/asy]   or   \begin{asy} ... \end{asy}      (kept as Asymptote code to compile)
   Rounds (guts): "\section{Round 2}", "\round{2}", "% round 2" or a line "Round 2" start a new round;
   without such markers the problems simply fill the rounds in order. */
window.TexImport = (function () {
  'use strict';

  const SENT = '\u0001';
  const LISTS = 'enumerate|itemize|description|problems|questions|parts';

  function matchBrace(src, i) {
    let depth = 0;
    for (let k = i; k < src.length; k++) {
      const ch = src[k];
      if (ch === '\\') { k++; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) return k; }
    }
    return -1;
  }

  function cleanAnswer(a) {
    let s = String(a || '').replace(/\s+/g, ' ').trim();
    for (let i = 0; i < 4; i++) {
      s = s.replace(/[.;,]$/, '').trim();          // the full stop that ends "Answer: $4$."
      const m = /^\$\$?([\s\S]*?)\$\$?$/.exec(s) || /^\\\(([\s\S]*)\\\)$/.exec(s) || /^\\boxed\s*\{([\s\S]*)\}$/.exec(s);
      if (!m) break;
      s = m[1].trim();
    }
    return s.replace(/\s*\|\s*/g, '|').trim();
  }

  // Pulls answer / points / solution / figure out of one problem's text.
  function extractMeta(text, optArg) {
    const out = { body: text, answers: '', points: null, solution: '', asy: '' };
    let t = text;

    // figure
    let m = /\[asy\]([\s\S]*?)\[\/asy\]/i.exec(t) || /\\begin\{asy\}([\s\S]*?)\\end\{asy\}/.exec(t);
    if (m) {
      out.asy = m[1].trim();
      t = t.slice(0, m.index) + t.slice(m.index + m[0].length);
      t = t.replace(/\\begin\{center\}\s*\\end\{center\}/g, '').replace(/\\begin\{figure\}(\[[^\]]*\])?\s*(\\centering)?\s*\\end\{figure\}/g, '');
    }

    // solution
    m = /\\begin\{(solution|sol|soln)\}([\s\S]*?)\\end\{\1\}/.exec(t);
    if (m) {
      out.solution = m[2].trim();
      t = t.slice(0, m.index) + t.slice(m.index + m[0].length);
    }

    // answer
    m = /\\begin\{(answer|ans)\}([\s\S]*?)\\end\{\1\}/.exec(t);
    if (m) {
      out.answers = cleanAnswer(m[2]);
      t = t.slice(0, m.index) + t.slice(m.index + m[0].length);
    } else if ((m = /\\(answer|ans|Answer)\s*\{/.exec(t))) {
      const open = m.index + m[0].length - 1;
      const close = matchBrace(t, open);
      if (close > 0) {
        out.answers = cleanAnswer(t.slice(open + 1, close));
        t = t.slice(0, m.index) + t.slice(close + 1);
      }
    } else if ((m = /^[ \t]*%+[ \t]*(?:answer|ans|key)[ \t]*[:=][ \t]*(.+)$/im.exec(t))) {
      out.answers = cleanAnswer(m[1]);
      t = t.slice(0, m.index) + t.slice(m.index + m[0].length);
    } else if ((m = /^[ \t]*(?:\\textbf\{\s*)?(?:Answer|Ans)\s*[:.][ \t]*\}?[ \t]*(.+)$/im.exec(t))) {
      out.answers = cleanAnswer(m[1]);
      t = t.slice(0, m.index) + t.slice(m.index + m[0].length);
    }

    // points
    if ((m = /\\(?:points|pts|point)\s*\{\s*(\d+)\s*\}/.exec(t))) {
      out.points = Number(m[1]);
      t = t.slice(0, m.index) + t.slice(m.index + m[0].length);
    } else if ((m = /^[ \t]*%+[ \t]*(?:points|pts|point)[ \t]*[:=][ \t]*(\d+)[ \t]*$/im.exec(t))) {
      out.points = Number(m[1]);
      t = t.slice(0, m.index) + t.slice(m.index + m[0].length);
    } else if ((m = /^\s*[\[(]\s*(\d+)\s*(?:pts?|points?)\.?\s*[\])]/i.exec(t))) {
      out.points = Number(m[1]);
      t = t.slice(m[0].length);
    } else if (optArg && (m = /^\s*(?:points?\s*=\s*)?(\d+)\s*(?:pts?|points?)?\s*$/i.exec(optArg))) {
      out.points = Number(m[1]);
    }

    // a leading label such as "\textbf{Problem 3.}" or "Problem 3:" is not part of the statement
    t = t.replace(/^\s*\\textbf\{\s*(?:Problem|Question)\s*#?\s*\d+\s*[.:)]?\s*\}\s*/i, '')
      .replace(/^\s*(?:Problem|Question)\s*#?\s*\d+\s*[.:)]\s*/i, '');
    out.body = t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return out;
  }

  // "% round 2", "\section{Round 2}", "\round{2}" or a line "Round 2" → a marker the splitters understand.
  function markRounds(src) {
    return src
      .replace(/\\(?:sub)*section\*?\s*\{\s*(?:\\textbf\{\s*)?Round\s+(\d+)[^}\n]*\}+/gi, SENT + 'R$1' + SENT)
      .replace(/\\round\s*\{\s*(\d+)\s*\}/gi, SENT + 'R$1' + SENT)
      .replace(/^[ \t]*%+[ \t]*round[ \t]*[:#]?[ \t]*(\d+)[ \t]*$/gim, SENT + 'R$1' + SENT)
      .replace(/^[ \t]*(?:\\(?:textbf|large|Large|section\*?)\{\s*)*Round\s+(\d+)\s*[:.]?\s*\}*[ \t]*$/gim, SENT + 'R$1' + SENT);
  }

  const stripMarkers = (s) => s.replace(new RegExp(SENT + 'R\\d+' + SENT, 'g'), '');

  // Each splitter returns [{ text, round, opt }]; `round` is the last round marker seen before the problem.
  function splitByTokens(src, tokenSource, onToken, flags) {
    const re = new RegExp(SENT + 'R(\\d+)' + SENT + '|' + tokenSource, flags || 'g');
    const st = { out: [], cur: null, round: null, depth: 0 };
    let last = 0;
    let m;
    while ((m = re.exec(src))) {
      if (st.cur) st.cur.text += src.slice(last, m.index);
      last = m.index + m[0].length;
      if (m[1]) { st.round = Number(m[1]); continue; }
      onToken(m, st);
      if (m[0] === '') re.lastIndex++;
    }
    if (st.cur) st.cur.text += src.slice(last);
    return st.out;
  }

  function splitEnvs(src) {
    const out = [];
    const re = new RegExp(SENT + 'R(\\d+)' + SENT + '|\\\\begin\\{(problem|prob|question|exercise)\\}(?:\\[([^\\]]*)\\])?([\\s\\S]*?)\\\\end\\{\\2\\}', 'g');
    let round = null;
    let m;
    while ((m = re.exec(src))) {
      if (m[1]) { round = Number(m[1]); continue; }
      out.push({ text: m[4], round, opt: m[3] || '' });
    }
    return out;
  }

  function splitCommands(src) {
    return splitByTokens(src, '\\\\(?:problem|prob|question)(?![a-zA-Z])(?:\\[([^\\]]*)\\])?', (m, st) => {
      st.cur = { text: '', round: st.round, opt: m[2] || '' };
      st.out.push(st.cur);
    });
  }

  function splitItems(src) {
    return splitByTokens(src, '\\\\begin\\{(?:' + LISTS + ')\\}(?:\\[[^\\]]*\\])?|\\\\end\\{(?:' + LISTS + ')\\}|\\\\item(?![a-zA-Z])(?:\\[([^\\]]*)\\])?', (m, st) => {
      const tok = m[0];
      if (tok.indexOf('\\begin') === 0) {
        if (st.depth >= 1 && st.cur) st.cur.text += tok;          // a list inside a problem belongs to that problem
        st.depth++;
      } else if (tok.indexOf('\\end') === 0) {
        st.depth = Math.max(0, st.depth - 1);
        if (st.depth >= 1 && st.cur) st.cur.text += tok;
        else st.cur = null;                                       // the outer list closed: text after it is not a problem
      } else {
        if (st.depth === 0) st.depth = 1;                         // items pasted without their \begin{enumerate}
        if (st.depth === 1) { st.cur = { text: '', round: st.round, opt: '' }; st.out.push(st.cur); }
        else if (st.cur) st.cur.text += tok;
      }
    });
  }

  function splitNumbered(src) {
    return splitByTokens(src, '^[ \\t]*(?:(?:\\\\textbf\\{\\s*)?(?:Problem|Question|Q)\\s*#?\\s*\\d+\\s*[.:)]?\\s*\\}?|\\d{1,3}\\s*[.)])[ \\t]+', (m, st) => {
      st.cur = { text: '', round: st.round, opt: '' };
      st.out.push(st.cur);
    }, 'gm');
  }

  function splitParagraphs(src) {
    const out = [];
    let round = null;
    src.split(/\n[ \t]*\n+/).forEach((para) => {
      const m = new RegExp(SENT + 'R(\\d+)' + SENT).exec(para);
      if (m) round = Number(m[1]);
      const text = stripMarkers(para).trim();
      if (text) out.push({ text, round, opt: '' });
    });
    return out;
  }

  /** LaTeX source → { problems: [{ round|null, body, answers, points|null, solution, asy }], how, notes: [] } */
  function parseTex(input) {
    let src = String(input || '').replace(/\r\n?/g, '\n');
    const doc = /\\begin\{document\}([\s\S]*?)(?:\\end\{document\}|$)/.exec(src);
    if (doc) src = doc[1];
    src = markRounds(src);
    let chunks;
    let how;
    const numberedRe = /^[ \t]*(?:(?:\\textbf\{\s*)?(?:Problem|Question|Q)\s*#?\s*\d+\s*[.:)]?\s*\}?|\d{1,3}\s*[.)])[ \t]+/m;
    if (/\\begin\{(problem|prob|question|exercise)\}/.test(src)) { chunks = splitEnvs(src); how = 'problem environments'; }
    else if (/\\(?:problem|prob|question)(?![a-zA-Z])/.test(src)) { chunks = splitCommands(src); how = '\\problem commands'; }
    else if (/\\item(?![a-zA-Z])/.test(src)) { chunks = splitItems(src); how = '\\item entries'; }
    else if (numberedRe.test(src)) { chunks = splitNumbered(src); how = 'numbered lines'; }
    else { chunks = splitParagraphs(src); how = 'paragraphs separated by blank lines'; }

    const notes = [];
    const problems = [];
    chunks.forEach((c) => {
      const meta = extractMeta(stripMarkers(c.text), c.opt);
      if (!meta.body && !meta.asy && !meta.answers) return;
      problems.push({ round: c.round, body: meta.body, answers: meta.answers, points: meta.points, solution: meta.solution, asy: meta.asy });
    });
    const noAnswer = problems.filter((p) => !p.answers).length;
    if (problems.length && noAnswer) notes.push(noAnswer === problems.length
      ? 'No answers were found in the file. Add them in the editor afterwards, or mark them like \\answer{42} or “% answer: 42” and import again.'
      : noAnswer + (noAnswer === 1 ? ' problem has' : ' problems have') + ' no answer in the file.');
    const figs = problems.filter((p) => p.asy).length;
    if (figs) notes.push(figs + (figs === 1 ? ' problem has' : ' problems have') + ' an Asymptote figure. After importing, press “Compile figures”.');
    return { problems, how, notes };
  }

  // ---------- rows copied from a spreadsheet ----------
  /** Delimited text (tabs or commas, quotes as in CSV) → rows of cells. */
  function parseDelimited(text) {
    const src = String(text || '').replace(/\r\n?/g, '\n').replace(/^﻿/, '');
    const firstLine = src.split('\n')[0] || '';
    const delim = firstLine.indexOf('\t') >= 0 || src.indexOf('\t') >= 0 ? '\t' : ',';
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    let atStart = true;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (quoted) {
        if (ch === '"') {
          if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
        } else cell += ch;
      } else if (ch === '"' && atStart) { quoted = true; atStart = false; }
      else if (ch === delim) { row.push(cell); cell = ''; atStart = true; }
      else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; atStart = true; }
      else { cell += ch; atStart = false; }
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  }

  const COLS = [
    ['contest', /contest/i],
    ['round', /round/i],
    ['n', /problem\s*(#|no|num)|^\s*#\s*$|^\s*(no\.?|number|n)\s*$/i],
    ['answers', /answer|accepted|\bkey\b/i],
    ['points', /point|pts|score/i],
    ['image', /image|figure|svg|url|picture/i],
    ['solution', /solution/i],
    ['body', /problem|text|statement|question/i],
  ];

  /** Spreadsheet rows → { problems: [{ contest, round|null, n|null, body, answers, points|null, image, solution }], contests: [..], notes } */
  function parseTable(text) {
    const rows = parseDelimited(text);
    const notes = [];
    if (!rows.length) return { problems: [], contests: [], notes: ['Nothing to import: paste the rows first.'] };
    let map = {};
    let start = 0;
    const head = rows[0].map((c) => String(c).trim());
    // A header row: at least two cells that start with a column name, and no cell that is just a number.
    const named = head.filter((c) => /^(contest|round|problem|#|no\.?$|number|question|statement|text|accepted|answers?|key|points?|pts|score|image|figure|svg|url|solution)/i.test(c)).length;
    const looksLikeHeader = named >= 2 && !head.some((c) => /^\d+$/.test(c));
    if (looksLikeHeader) {
      head.forEach((label, i) => {
        const hit = COLS.find((c) => c[1].test(label) && map[c[0]] === undefined);
        if (hit) map[hit[0]] = i;
      });
      start = 1;
    } else {
      const width = Math.max.apply(null, rows.map((r) => r.length));
      const numeric = (i) => rows.every((r) => /^\s*\d*\s*$/.test(r[i] || ''));
      if (width >= 4 && numeric(0) && numeric(1)) map = { round: 0, n: 1, body: 2, answers: 3, points: 4, image: 5 };
      else if (width >= 3 && numeric(0)) map = { n: 0, body: 1, answers: 2, points: 3, image: 4 };
      else map = { body: 0, answers: 1, points: 2, image: 3 };
      notes.push('No header row was found, so the columns were read as: ' + Object.keys(map).sort((a, b) => map[a] - map[b]).join(', ') + '.');
    }
    if (map.body === undefined) return { problems: [], contests: [], notes: ['Could not find the column with the problem text. Include the header row when you copy.'] };
    const get = (r, k) => (map[k] === undefined ? '' : String(r[map[k]] == null ? '' : r[map[k]]).trim());
    const num = (s) => (/^\d+$/.test(s) ? Number(s) : null);
    const problems = [];
    for (let i = start; i < rows.length; i++) {
      const r = rows[i];
      const body = get(r, 'body');
      const image = get(r, 'image');
      if (!body && !image && !get(r, 'answers')) continue;
      problems.push({
        contest: get(r, 'contest').toLowerCase().replace(/\s+/g, ''),
        round: num(get(r, 'round')), n: num(get(r, 'n')),
        body, answers: get(r, 'answers'), points: num(get(r, 'points')), image, solution: get(r, 'solution'), asy: '',
      });
    }
    const contests = Array.from(new Set(problems.map((p) => p.contest).filter(Boolean)));
    return { problems, contests, notes };
  }

  /**
   * Gives every problem a place (round, n) in a contest with `rounds` × `perRound` slots.
   * Explicit positions are kept; the rest fill up in order. Returns { placed: [...], dropped: n }.
   */
  function assign(problems, rounds, perRound) {
    const placed = [];
    const taken = new Set();
    let dropped = 0;
    const key = (r, n) => r + ':' + n;
    // 1) problems that say exactly where they go
    problems.forEach((p) => {
      if (p.round && p.n) {
        if (p.round > rounds || p.n > perRound || taken.has(key(p.round, p.n))) { dropped++; p._skip = true; return; }
        taken.add(key(p.round, p.n));
        placed.push(Object.assign({}, p));
        p._skip = true;
      }
    });
    // 2) the others, in order: within their round if they name one, otherwise in the next free slot
    let r = 1;
    const nextIn = (round) => { for (let k = 1; k <= perRound; k++) if (!taken.has(key(round, k))) return k; return 0; };
    problems.forEach((p) => {
      if (p._skip) { delete p._skip; return; }
      let round = p.round;
      let slot = 0;
      if (round) {
        if (rounds === 1) round = 1;                 // a single-round contest ignores round markers
        if (round <= rounds) slot = p.n && !taken.has(key(round, p.n)) && p.n <= perRound ? p.n : nextIn(round);
        if (round > r) r = round;
      } else {
        if (p.n && rounds === 1 && p.n <= perRound && !taken.has(key(1, p.n))) { round = 1; slot = p.n; }
        else {
          while (r <= rounds && !(slot = nextIn(r))) r++;
          round = r;
        }
      }
      if (!slot || round > rounds) { dropped++; return; }
      taken.add(key(round, slot));
      placed.push(Object.assign({}, p, { round, n: slot }));
    });
    placed.sort((a, b) => a.round - b.round || a.n - b.n);
    return { placed, dropped };
  }

  return { parseTex, parseTable, parseDelimited, assign, extractMeta, cleanAnswer };
})();
