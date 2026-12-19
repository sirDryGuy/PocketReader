// Textbook mode: equations, tables and code read the way a person would say them ("x squared plus 2",
// "Row 2: City, Paris; Population, 2.1 million") instead of the voice spelling out symbols or skipping them.
// Only what's spoken changes; the page shows the book's own text.
//
// 'auto' (the default) only changes clear maths symbols (², √, ≤, π…), which the voice would
// otherwise skip or misread. 'on' also reads powers written with ^, letter fractions, tables and code.

const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '-', 'ⁿ': 'n', 'ⁱ': 'i', '⁽': '(', '⁾': ')' };
const SUB = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', '₊': '+', '₋': '-', 'ₙ': 'n', 'ᵢ': 'i', 'ⱼ': 'j', 'ₖ': 'k', 'ₓ': 'x' };
const GREEK = { α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ε: 'epsilon', ζ: 'zeta', η: 'eta', θ: 'theta', ι: 'iota', κ: 'kappa',
  λ: 'lambda', μ: 'mu', ν: 'nu', ξ: 'xi', π: 'pi', ρ: 'rho', σ: 'sigma', τ: 'tau', υ: 'upsilon', φ: 'phi', χ: 'chi', ψ: 'psi', ω: 'omega',
  Γ: 'capital gamma', Δ: 'delta', Θ: 'capital theta', Λ: 'capital lambda', Π: 'capital pi', Φ: 'capital phi', Ψ: 'capital psi', Ω: 'omega' };
const SYMBOLS = [
  ['≤', ' is less than or equal to '], ['≥', ' is greater than or equal to '], ['≠', ' is not equal to '], ['≈', ' is approximately '],
  ['≡', ' is equivalent to '], ['∝', ' is proportional to '], ['±', ' plus or minus '], ['∓', ' minus or plus '], ['×', ' times '], ['÷', ' divided by '],
  ['−', ' minus '], ['∞', ' infinity '], ['∑', ' the sum of '], ['∏', ' the product of '], ['∫', ' the integral of '], ['∮', ' the contour integral of '],
  ['∂', ' partial '], ['∇', ' del '], ['∈', ' is in '], ['∉', ' is not in '], ['⊂', ' is a subset of '], ['⊆', ' is a subset of '], ['∪', ' union '],
  ['∩', ' intersection '], ['∀', ' for all '], ['∃', ' there exists '], ['∅', ' the empty set '], ['¬', ' not '], ['∧', ' and '], ['∨', ' or '],
  ['⇒', ' implies '], ['⟹', ' implies '], ['⇔', ' if and only if '], ['⟺', ' if and only if '], ['→', ' goes to '], ['↦', ' maps to '],
  ['∠', ' angle '], ['⊥', ' is perpendicular to '], ['∥', ' is parallel to '], ['∴', ' therefore '], ['°', ' degrees '], ['′', ' prime '], ['″', ' double prime '],
  ['½', ' one half '], ['⅓', ' one third '], ['⅔', ' two thirds '], ['¼', ' one quarter '], ['¾', ' three quarters '], ['⅛', ' one eighth '],
];
const MATH_CHARS = /[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿ₀-₉√∛∜≤≥≠≈≡∝±∓×÷−∞∑∏∫∮∂∇∈∉⊂⊆∪∩∀∃∅¬∧∨⇒⟹⇔⟺↦∠⊥∥∴½⅓⅔¼¾⅛]|[α-ωΓΔΘΛΠΦΨΩ]/;
const FRACTIONS = { '1/2': 'one half', '1/3': 'one third', '2/3': 'two thirds', '1/4': 'one quarter', '3/4': 'three quarters', '1/8': 'one eighth', '1/10': 'one tenth' };
const FUNCS = { sin: 'sine of', cos: 'cos of', tan: 'tan of', log: 'log of', ln: 'the natural log of', exp: 'e to the', sqrt: 'the square root of', max: 'the max of', min: 'the min of', abs: 'the absolute value of' };

/** "2" → "squared", "3" → "cubed", anything else → "to the power of …". */
function power(base, exp) {
  exp = exp.replace(/^\((.*)\)$/, '$1').trim();
  if (exp === '2') return `${base} squared`;
  if (exp === '3') return `${base} cubed`;
  if (exp === '-1') return `${base} to the minus one`;
  return `${base} to the power of ${exp.replace(/-/g, ' minus ').replace(/\+/g, ' plus ')}`;
}

/** Is this bit of text code (a program line), not prose? */
export function looksLikeCode(s) {
  const t = s.trim();
  if (t.length > 300) return false;
  let score = 0;
  if (/[;{}]\s*$/.test(t)) score += 2;
  if (/\b(function|return|def|const|let|var|import|class|public|void|int|for|while|if)\b[^.]*[({=:]/.test(t)) score += 1;
  if (/=>|==|!=|&&|\|\||\+\+|->|::|\w\(\)/.test(t)) score += 2;
  if (/\b[a-z]+[A-Z]\w*\b|\b[a-z]+_[a-z_]+\b/.test(t)) score += 1;
  if (/^\s*(#|\/\/)/.test(t)) score += 1;
  return score >= 3;
}

/** A line of code as a programmer would read it out. */
function readCode(s) {
  return s
    .replace(/===/g, ' is identical to ').replace(/!==/g, ' is not identical to ')
    .replace(/==/g, ' is equal to ').replace(/!=/g, ' is not equal to ')
    .replace(/<=/g, ' is less than or equal to ').replace(/>=/g, ' is greater than or equal to ')
    .replace(/=>|->/g, ' arrow ').replace(/&&/g, ' and ').replace(/\|\|/g, ' or ')
    .replace(/\+\+/g, ' plus plus ').replace(/--/g, ' minus minus ').replace(/\+=/g, ' plus equals ').replace(/-=/g, ' minus equals ')
    .replace(/(\w)\(\)/g, '$1 ').replace(/\{/g, ', open brace, ').replace(/\}/g, ', close brace, ')
    .replace(/\[/g, ' open bracket ').replace(/\]/g, ' close bracket ')
    .replace(/(\w)\(/g, '$1 of (').replace(/[()]/g, ', ')
    .replace(/\s=\s|=/g, ' equals ').replace(/</g, ' is less than ').replace(/>/g, ' is greater than ')
    .replace(/(\w)\.(\w)/g, '$1 dot $2').replace(/;/g, '. ').replace(/^\s*(#|\/\/)\s*/, 'Comment: ')
    .replace(/\b([a-z]+)_([a-z_]+)\b/g, (m) => m.replace(/_/g, ' '))
    .replace(/\b([a-z]+)([A-Z][a-z]+)+\b/g, (m) => m.replace(/([A-Z])/g, ' $1').toLowerCase())
    .replace(/(\s*,\s*)+/g, ', ').replace(/^,\s*|\s*,\s*$/g, '');
}

/**
 * A table written with | or tabs ("| City | Population |") read row by row, each value with its
 * column's name. Returns null when the text isn't a table.
 */
export function readTable(s) {
  const lines = s.split(/\n/).map((l) => l.trim()).filter(Boolean);
  const sep = lines.filter((l) => (l.match(/\|/g) || []).length >= 2).length >= 2 ? '|' : lines.filter((l) => (l.match(/\t/g) || []).length >= 1).length >= 2 ? '\t' : null;
  if (!sep) return null;
  const rows = lines.filter((l) => !/^\|?[\s:|-]+\|?$/.test(l)) // the |---|---| line under the header
    .map((l) => l.replace(/^\|/, '').replace(/\|$/, '').split(sep).map((c) => c.trim()));
  if (rows.length < 2) return null;
  const head = rows[0];
  const out = [`A table with ${head.filter(Boolean).length} columns: ${head.filter(Boolean).join(', ')}.`];
  rows.slice(1).forEach((r, i) => {
    const cells = r.map((c, k) => (c ? (head[k] && k > 0 ? `${head[k]}, ${c}` : c) : null)).filter(Boolean);
    out.push(`Row ${i + 1}: ${cells.join('; ')}.`);
  });
  return out.join(' ');
}

/** Equations read as words. `full` also does ^ powers, letter fractions and * as "times". */
function readMath(s, full) {
  let t = s;
  // Superscripts: x² → x squared, 10⁻³ → 10 to the power of minus 3
  t = t.replace(/([\p{L}\p{N})\]])([⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿⁱ⁽⁾]+)/gu, (m, base, sup) => power(base, [...sup].map((c) => SUP[c]).join('')));
  // Subscripts: x₁ → x sub 1
  t = t.replace(/([\p{L}])([₀-₉₊₋ₙᵢⱼₖₓ]+)/gu, (m, base, sub) => `${base} sub ${[...sub].map((c) => SUB[c]).join('')} `);
  t = t.replace(/√\s*\(([^)]+)\)/g, ' the square root of $1 ').replace(/√\s*([\p{L}\p{N}.]+)/gu, ' the square root of $1 ').replace(/√/g, ' the square root of ');
  t = t.replace(/∛\s*([\p{L}\p{N}.]+)/gu, ' the cube root of $1 ').replace(/∜\s*([\p{L}\p{N}.]+)/gu, ' the fourth root of $1 ');
  t = t.replace(/\bd([a-z])\s*\/\s*d([a-z])\b/g, ' d $1 by d $2 ');
  for (const [k, v] of SYMBOLS) if (t.includes(k)) t = t.split(k).join(v);
  t = t.replace(/[α-ωΓΔΘΛΠΦΨΩ]/g, (c) => ` ${GREEK[c] || c} `);
  t = t.replace(/\b(sin|cos|tan|log|ln|exp|sqrt|max|min|abs)\s*\(([^()]{1,30})\)/g, (m, f, x) => `${FUNCS[f]} ${x}`);
  t = t.replace(/\b([fghFGHPp])\(([a-z0-9, ]{1,12})\)/g, '$1 of $2');
  if (full) {
    t = t.replace(/([\p{L}\p{N})]+)\s*\^\s*(\([^)]{1,20}\)|-?[\p{L}\p{N}]+)/gu, (m, base, exp) => power(base, exp));
    // 3/4 → three quarters, 5/8 → 5 over 8 (not dates like 12/05/2020 or 50/50)
    t = t.replace(/(?<![\p{N}/])\b(\d{1,2})\/(\d{1,2})\b(?![/\p{N}])/gu, (m, a, b) => FRACTIONS[m] || (+a < +b && +b <= 16 ? `${a} over ${b}` : m));
    // a/b → a over b (single letters, not words like and/or)
    t = t.replace(/(?<![\p{L}\p{N}/])([a-zA-Z]\d?|\d+|\))\s*\/\s*([a-zA-Z]\d?|\()(?![\p{L}\p{N}/])/gu, '$1 over $2');
    t = t.replace(/(\w)\s*\*\s*(\w)/g, '$1 times $2');
    t = t.replace(/([\p{L}\p{N})])\s*<\s*([\p{L}\p{N}(-])/gu, '$1 is less than $2').replace(/([\p{L}\p{N})])\s*>\s*([\p{L}\p{N}(-])/gu, '$1 is greater than $2');
  }
  // "=" between parts of an equation
  t = t.replace(/([\p{L}\p{N})\]])\s*=\s*(?=[\p{L}\p{N}(\-−√])/gu, '$1 equals ');
  return t;
}

/** What the voice says for `s` in textbook mode ('auto' | 'on' | 'off'). */
export function readTextbook(s, mode = 'auto') {
  if (!s || mode === 'off') return s;
  const full = mode === 'on';
  if (full) {
    const table = readTable(s);
    if (table) return table;
    if (looksLikeCode(s)) return tidy(readCode(s));
  }
  if (!full && !MATH_CHARS.test(s)) return s;
  return tidy(readMath(s, full));
}

const tidy = (t) => t.replace(/[ \t]+/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim();

/** Does a page look like a textbook (lots of maths, tables or code)? */
export function looksTechnical(text) {
  if (!text) return false;
  const math = (text.match(new RegExp(MATH_CHARS.source, 'g')) || []).length + (text.match(/\w\^\w|\w\s*=\s*\w/g) || []).length;
  const table = (text.match(/\|.*\|.*\|/g) || []).length;
  return math >= 6 || table >= 3;
}
