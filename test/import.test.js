// The LaTeX / spreadsheet importer and the spreadsheet writers run in the browser; here they are loaded into Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function load(file) {
  const sandbox = { window: {}, TextEncoder, Uint8Array, Uint32Array, Blob, URL, document: {}, navigator: {}, setTimeout, console };
  vm.runInNewContext(readFileSync(new URL('../public/' + file, import.meta.url), 'utf8'), sandbox);
  return sandbox.window;
}
const T = load('tex-import.js').TexImport;
const S = load('export.js').Sheets;
const plain = (x) => JSON.parse(JSON.stringify(x));

test('LaTeX: problem environments with answers, points, solutions and figures', () => {
  const r = T.parseTex(String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
\section*{Round 1}
\begin{problem}[5]
What is $\frac{1}{2}+\frac{1}{3}$?
\answer{\frac{5}{6}}
\end{problem}

\begin{problem}
Find the area of the circle shown.
[asy]
size(100);
draw(unitcircle);
[/asy]
% answer: \pi | 3.14159
% points: 7
\begin{solution}
It has radius $1$.
\end{solution}
\end{problem}
\section*{Round 2}
\begin{problem}
\textbf{Problem 3.} How many primes are below $10$?

Answer: $4$.
\end{problem}
\end{document}`);
  assert.equal(r.how, 'problem environments');
  assert.equal(r.problems.length, 3);
  assert.deepEqual(plain(r.problems[0]), { round: 1, body: 'What is $\\frac{1}{2}+\\frac{1}{3}$?', answers: '\\frac{5}{6}', points: 5, solution: '', asy: '' });
  assert.equal(r.problems[1].body, 'Find the area of the circle shown.');
  assert.equal(r.problems[1].answers, '\\pi|3.14159');
  assert.equal(r.problems[1].points, 7);
  assert.equal(r.problems[1].solution, 'It has radius $1$.');
  assert.equal(r.problems[1].asy, 'size(100);\ndraw(unitcircle);');
  assert.deepEqual([r.problems[2].round, r.problems[2].body, r.problems[2].answers], [2, 'How many primes are below $10$?', '4']);
  assert.ok(r.notes.some((n) => /Asymptote figure/.test(n)));
});

test('LaTeX: enumerate items, nested lists stay inside their problem', () => {
  const r = T.parseTex(String.raw`
\begin{enumerate}
  \item Compute $2+2$. \ans{4}
  \item Which of these is prime?
    \begin{itemize}
      \item $4$
      \item $7$
    \end{itemize}
    \answer{7}
  % round 2
  \item[(c)] Simplify $\dfrac{6}{8}$.
\end{enumerate}
Thanks for reading.`);
  assert.equal(r.how, '\\item entries');
  assert.equal(r.problems.length, 3);
  assert.equal(r.problems[0].body, 'Compute $2+2$.');
  assert.equal(r.problems[0].answers, '4');
  assert.match(r.problems[1].body, /\\begin\{itemize\}\s*\\item \$4\$\s*\\item \$7\$\s*\\end\{itemize\}/);
  assert.equal(r.problems[1].answers, '7');
  assert.equal(r.problems[2].round, 2);
  assert.equal(r.problems[2].body, 'Simplify $\\dfrac{6}{8}$.');
  assert.ok(r.notes.some((n) => /1 problem has no answer/.test(n)));
});

test('LaTeX: \\problem commands, numbered lines, and plain paragraphs', () => {
  let r = T.parseTex('\\problem First one. \\answer{1}\n\\problem[3 pts] Second one.\n% answer: 2\n');
  assert.deepEqual(plain(r.problems.map((p) => [p.body, p.answers, p.points])), [['First one.', '1', null], ['Second one.', '2', 3]]);
  r = T.parseTex('Problem 1. What is $1+1$?\nAnswer: 2\n\nProblem 2. What is $2+2$?\nAnswer: \\boxed{4}\n');
  assert.equal(r.how, 'numbered lines');
  assert.deepEqual(plain(r.problems.map((p) => [p.body, p.answers])), [['What is $1+1$?', '2'], ['What is $2+2$?', '4']]);
  r = T.parseTex('1. First\n2) Second\n3. Third\n');
  assert.deepEqual(plain(r.problems.map((p) => p.body)), ['First', 'Second', 'Third']);
  r = T.parseTex('Just a statement with $x^2$.\n\nRound 2\n\nAnother statement.\n(5 points) not at start');
  assert.equal(r.how, 'paragraphs separated by blank lines');
  assert.deepEqual(plain(r.problems.map((p) => [p.round, p.body])), [[null, 'Just a statement with $x^2$.'], [2, 'Another statement.\n(5 points) not at start']]);
  assert.equal(T.parseTex('').problems.length, 0);
  assert.equal(T.parseTex('   \n\n  ').problems.length, 0);
  assert.equal(T.cleanAnswer(' $\\boxed{ \\frac{1}{2} }$. '), '\\frac{1}{2}');
});

test('spreadsheet rows: the old Google Sheet layout, quoted cells, and header-less pastes', () => {
  const sheet = [
    'Contest\tRound\tProblem #\tProblem (LaTeX between $...$)\tAccepted answer(s) — alternatives separated by |\tPoints\tImage URL (optional)',
    'fall\t1\t1\tCompute $1+1$.\t2\t5\t',
    'fall\t1\t2\t"A problem with a ""quote"",\na line break and a\ttab"\t1/2|0.5\t6\thttps://example.com/a.png',
    'Spring \t1\t1\tOther contest\t9\t1\t"<svg xmlns=""http://www.w3.org/2000/svg""><circle r=""4""/></svg>"',
    '\t\t\t\t\t\t',
  ].join('\n');
  let r = T.parseTable(sheet);
  assert.deepEqual(plain(r.contests), ['fall', 'spring']);
  assert.equal(r.problems.length, 3);
  assert.deepEqual(plain(r.problems[0]), { contest: 'fall', round: 1, n: 1, body: 'Compute $1+1$.', answers: '2', points: 5, image: '', solution: '', asy: '' });
  assert.equal(r.problems[1].body, 'A problem with a "quote",\na line break and a\ttab');
  assert.equal(r.problems[1].answers, '1/2|0.5');
  assert.equal(r.problems[1].image, 'https://example.com/a.png');
  assert.equal(r.problems[2].image, '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>');
  // no header: Round, #, text, answer, points
  r = T.parseTable('1\t1\tWhat is $2^3$?\t8\t4\n1\t2\tAnd $3^2$?\t9\t4\n');
  assert.deepEqual(plain(r.problems.map((p) => [p.round, p.n, p.body, p.answers, p.points])), [[1, 1, 'What is $2^3$?', '8', 4], [1, 2, 'And $3^2$?', '9', 4]]);
  assert.ok(r.notes.some((n) => /No header row/.test(n)));
  // no header: text, answer
  r = T.parseTable('What is $2^3$?,8\n"Commas, inside",9\n');
  assert.deepEqual(plain(r.problems.map((p) => [p.body, p.answers])), [['What is $2^3$?', '8'], ['Commas, inside', '9']]);
  assert.equal(T.parseTable('').problems.length, 0);
  assert.equal(T.parseTable('Round\tPoints\n1\t5\n').problems.length, 0);
});

test('placing problems into a contest', () => {
  const mk = (n, extra) => Array.from({ length: n }, (_, i) => Object.assign({ round: null, n: null, body: 'P' + (i + 1) }, extra));
  // guts 3 × 3, no markers: fill in order
  let a = T.assign(mk(7), 3, 3);
  assert.deepEqual(plain(a.placed.map((p) => [p.round, p.n, p.body])), [[1, 1, 'P1'], [1, 2, 'P2'], [1, 3, 'P3'], [2, 1, 'P4'], [2, 2, 'P5'], [2, 3, 'P6'], [3, 1, 'P7']]);
  assert.equal(a.dropped, 0);
  // too many
  a = T.assign(mk(12), 3, 3);
  assert.equal(a.placed.length, 9);
  assert.equal(a.dropped, 3);
  // round markers: a short round leaves gaps, later rounds start fresh
  const marked = [{ round: 1, body: 'a' }, { round: 1, body: 'b' }, { round: 2, body: 'c' }, { round: 2, body: 'd' }, { round: 2, body: 'e' }, { round: 2, body: 'f' }, { round: 4, body: 'g' }];
  a = T.assign(marked, 3, 3);
  assert.deepEqual(plain(a.placed.map((p) => [p.round, p.n, p.body])), [[1, 1, 'a'], [1, 2, 'b'], [2, 1, 'c'], [2, 2, 'd'], [2, 3, 'e']]);
  assert.equal(a.dropped, 2);
  // explicit positions win; a team round (1 round) ignores round markers
  a = T.assign([{ round: 2, n: 3, body: 'x' }, { round: null, n: null, body: 'y' }, { round: 2, n: 3, body: 'dup' }], 2, 3);
  assert.deepEqual(plain(a.placed.map((p) => [p.round, p.n, p.body])), [[1, 1, 'y'], [2, 3, 'x']]);
  assert.equal(a.dropped, 1);
  a = T.assign([{ round: 3, n: null, body: 'x' }, { round: 5, n: null, body: 'y' }, { round: null, n: 4, body: 'z' }], 1, 10);
  assert.deepEqual(plain(a.placed.map((p) => [p.round, p.n, p.body])), [[1, 1, 'x'], [1, 2, 'y'], [1, 4, 'z']]);
});

test('spreadsheet writers: text that would be reinterpreted is protected', () => {
  const t = { header: ['Name', 'Answer', 'Score'], text: [0, 1], rows: [['Ann', '1/2', 3], ['=SUM(A1)', '007', 0], ['Bob', '\\frac{1}{2}', 1], ['Cy', '-5', 2], ['Di', 'TRUE', 1], ['Ed', '12', 12], ['Flo', 'a\tb\nc', 1]] };
  assert.equal(S.toTsv(t, true), ['Name\tAnswer\tScore', 'Ann\t="1/2"\t3', '="=SUM(A1)"\t="007"\t0', 'Bob\t\\frac{1}{2}\t1', 'Cy\t="-5"\t2', 'Di\t="TRUE"\t1', 'Ed\t="12"\t12', 'Flo\ta b c\t1'].join('\n'));
  assert.equal(S.toTsv(t, false).split('\n')[1], 'Ann\t1/2\t3');
  const csv = S.toCsv(t, true);
  assert.ok(csv.startsWith('\uFEFFName,Answer,Score\r\nAnn,"=""1/2""",3\r\n'));
  assert.ok(csv.includes('"=""=SUM(A1)"""'));
  assert.ok(csv.endsWith('Flo,"a\tb\nc",1\r\n'));
  for (const s of ['1/2', '3-4', '2026-11-07', '12:30', '007', '1e5', '50%', '$5', '+1', '-x', '=1', '@a', "'q", 'true', '(3)', '1,000']) assert.equal(S.looksReinterpretable(s), true, s);
  for (const s of ['', 'Ann', '\\frac{1}{2}', 'x+1', '2\\sqrt{5}', 'pi/4', 'e', 'Team 7']) assert.equal(S.looksReinterpretable(s), false, s);
  const bytes = S.toXlsx([t]);
  assert.equal(String.fromCharCode(bytes[0], bytes[1]), 'PK');
  assert.equal(S.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
});
