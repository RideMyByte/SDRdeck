// A pocket calculator like the ones allowed in the exam: no programs, no text. Its own small parser, no eval.
const FUNCTIONS: Record<string, (x: number) => number> = { sin: (x) => Math.sin((x * Math.PI) / 180), cos: (x) => Math.cos((x * Math.PI) / 180), tan: (x) => Math.tan((x * Math.PI) / 180), log: Math.log10, ln: Math.log, '√': Math.sqrt };
/** Value of an expression such as "300÷145,5" or "10×log(2)"; NaN when it makes no sense. */
export function calculate(text: string, last = 0): number {
  const s = text.replace(/\s/g, '').replace(/,/g, '.').replace(/Ans/g, `(${last.toExponential(15).replace('e', 'E')})`);
  let i = 0;
  const eat = (c: string) => s.startsWith(c, i) && ((i += c.length), true);
  const sum = (): number => { let v = product(); for (;;) { if (eat('+')) v += product(); else if (eat('−') || eat('-')) v -= product(); else return v; } };
  const starts = () => i < s.length && /[\d.(π√a-z]/.test(s[i]);
  const product = (): number => { let v = sign(); for (;;) { if (eat('×') || eat('*')) v *= sign(); else if (eat('÷') || eat('/')) v /= sign(); else if (starts()) v *= power(); else return v; } };
  const sign = (): number => (eat('−') || eat('-') ? -sign() : eat('+') ? sign() : power());
  const power = (): number => { let v = atom(); for (;;) { if (eat('²')) v *= v; else if (eat('^')) return v ** sign(); else return v; } };
  const atom = (): number => {
    if (eat('(')) { const v = sum(); eat(')'); return v; }
    if (eat('π')) return Math.PI;
    for (const [n, f] of Object.entries(FUNCTIONS)) if (eat(n)) return f(atom());
    const m = /^(?:\d+\.?\d*|\.\d+)(?:E[-+−]?\d+)?/.exec(s.slice(i));
    if (!m) { i = s.length + 1; return NaN; }
    i += m[0].length;
    return Number(m[0].replace('−', '-'));
  };
  const v = s ? sum() : NaN;
  return i === s.length ? v : NaN;
}
/** Eight digits, large and small numbers with a power of ten that is a multiple of three, as the units go. */
export function show(v: number): string {
  if (!Number.isFinite(v)) return 'Fehler';
  if (v === 0) return '0';
  const e = Math.floor(Math.log10(Math.abs(v)) / 3) * 3, plain = Math.abs(v) >= 1e-3 && Math.abs(v) < 1e9;
  const t = String(Number((plain ? v : v / 10 ** e).toPrecision(8))).replace('.', ',').replace('-', '−');
  return plain ? t : `${t}E${String(e).replace('-', '−')}`;
}
