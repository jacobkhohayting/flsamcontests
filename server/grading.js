// Answer checking. Ported from the Google Sheets version of the site, so answers are judged as before, with one
// repair: a LaTeX command now ends at the first non-letter, as in TeX itself. The old code only recognised a
// command when a space, brace or bracket followed it, so "\tfrac12" or "3\cdot4" slipped through.

/** True if `given` matches any of the `|`-separated accepted answers after normalization. */
export function isCorrect(given, accepted) {
  const g = normalizeAnswer(given);
  if (!g) return false;
  return String(accepted == null ? '' : accepted).split('|').some((alt) => {
    const a = normalizeAnswer(alt);
    if (!a) return false;
    if (a === g) return true;
    const na = toNumber(a);
    const ng = toNumber(g);
    return na !== null && ng !== null && Math.abs(na - ng) <= 1e-9 * Math.max(1, Math.abs(na));
  });
}

/**
 * Collapse common equivalent spellings: \frac{1}{2} = 1/2, 2\sqrt{5} = 2\sqrt5, 45^\circ = 45,
 * x^{2} = x^2, \text{none} = none, $...$ wrappers, spacing, case, trailing period.
 * Both the accepted answer and the submitted answer go through this, so it only has to be consistent.
 */
export function normalizeAnswer(s) {
  let t = s == null ? '' : String(s).trim();
  if (!t) return '';
  t = t.replace(/\$/g, '');
  t = t.replace(/\\[dt]frac(?![a-zA-Z])/g, '\\frac');
  t = t.replace(/\\(left|right|displaystyle|textstyle|boxed|textrm|textbf|textit|text|mathrm|mathbf|mathit|operatorname)(?![a-zA-Z])\s*/g, '');
  t = t.replace(/\\[,;!: ]/g, '').replace(/\\q?quad(?![a-zA-Z])/g, '').replace(/~/g, '');
  t = t.replace(/\\sqrt\s*\{([^{}]*)\}/g, 'sqrt($1)').replace(/\\sqrt\s*(\d)/g, 'sqrt($1)');
  const token = (x) => (/^[-+]?[a-z0-9.\\]+(\([^()]*\))?$/i.test(x) ? x : '(' + x + ')');
  const frac = /\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g;
  const fracRepl = (m, a, b) => token(a.trim()) + '/' + token(b.trim());
  t = t.replace(frac, fracRepl).replace(frac, fracRepl);
  t = t.replace(/\\frac\s*(\d)\s*(\d)/g, '$1/$2');
  t = t.replace(/\\(cdot|times)(?![a-zA-Z])/g, '*').replace(/\\div(?![a-zA-Z])/g, '/');
  t = t.replace(/\\(leq|le)(?![a-zA-Z])/g, '<=').replace(/\\(geq|ge)(?![a-zA-Z])/g, '>=').replace(/\\(neq|ne)(?![a-zA-Z])/g, '!=');
  t = t.replace(/\\infty(?![a-zA-Z])/g, 'inf');
  t = t.replace(/\\?[{}]/g, '');
  t = t.replace(/\^\s*\\circ(?![a-zA-Z])|\\degree(?![a-zA-Z])|°/g, '');
  t = t.replace(/\\%/g, '%');
  t = t.replace(/\\([a-zA-Z]+)/g, '$1');
  t = t.replace(/\s+/g, '');
  t = t.replace(/\(([-a-z0-9.]+)\)/gi, '$1');
  t = t.replace(/^\(([^()]*)\)$/, '$1');
  t = t.replace(/\.$/, '').replace(/^\+/, '');
  return t.toLowerCase();
}

/** True if two answers would be treated as the same answer (used to spot identical wrong answers). */
export function sameAnswer(a, b) {
  const x = normalizeAnswer(a);
  const y = normalizeAnswer(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const nx = toNumber(x);
  const ny = toNumber(y);
  return nx !== null && ny !== null && Math.abs(nx - ny) <= 1e-9 * Math.max(1, Math.abs(nx));
}

function toNumber(s) {
  const x = s.replace(/,/g, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(x)) return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}
