#!/usr/bin/env node
// Turns the official question catalogue of the Bundesnetzagentur into web/src/course/*.json and web/public/exam/*.svg.
// Usage: node make-course.mjs <folder of the unpacked official ZIP> <checkout of DARC-e-V/50ohm-contents-dl> [folder with optimised pictures]
// Sources: Prüfungsfragen zum Erwerb von Amateurfunkprüfungsbescheinigungen, Bundesnetzagentur, 4. Auflage, dl-de/by-2-0;
// order of the topics and worked solutions: 50ohm.de, CC BY 4.0. Anything this script does not understand stops it.
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const temml = createRequire(join(root, 'web/package.json'))('temml');
const [official, ohm, svg = join(official, 'svgs')] = process.argv.slice(2);
if (!ohm) { console.error('see the first lines of this file'); process.exit(2); }

const PREFIX = { giga: 'G', mega: 'M', kilo: 'k', centi: 'c', deci: 'd', milli: 'm', micro: 'µ', nano: 'n', pico: 'p' };
const UNIT = { hertz: 'Hz', meter: 'm', volt: 'V', watt: 'W', ampere: 'A', ohm: 'Ω', farad: 'F', henry: 'H', decibel: 'dB', dezibel: 'dB', dB: 'dB', dBm: 'dBm', dBW: 'dBW', dBi: 'dBi', dBd: 'dBd', dBu: 'dBu', baud: 'Bd', bit: 'bit', byte: 'B', second: 's', joule: 'J', hour: 'h', minute: 'min', gram: 'g', percent: '%', degree: '°', ppm: 'ppm', pps: 'pps', tesla: 'T', kelvin: 'K', celsius: '°C', degreeCelsius: '°C', siemens: 'S', coulomb: 'C', radian: 'rad' };
const bad = [];
let where = '';
const fail = (m) => { bad.push(`${where}: ${m}`); return '??'; };
/** Units the way siunitx writes them: \mega\hertz, \volt\per\meter, \milli\meter\squared. */
function unit(s) {
  let out = '', per = false, open = false;
  const left = s.replace(/\\([a-zA-Z]+)|[\s~]+|\\,|\{\}/g, (m, w) => {
    if (!w) return '';
    if (w === 'per') { per = true; return ''; }
    if (w === 'squared' || w === 'square') { out += '²'; return ''; }
    if (w === 'cubed') { out += '³'; return ''; }
    if (PREFIX[w] !== undefined) { out += (per ? '/' : open ? '·' : '') + PREFIX[w]; per = false; open = false; return ''; }
    if (UNIT[w] === undefined) { fail(`unit \\${w}`); return ''; }
    out += (per ? '/' : open ? '·' : '') + UNIT[w]; per = false; open = true; return '';
  });
  return out + left.replace(/[{}]/g, '');
}
function number(s) {
  const m = /^([^e]*?)(?:e([-+]?\d+))?$/.exec(s.trim());
  if (!m) return s;
  const group = (x) => x.replace(/^([-+±]?)(\d{5,})/, (_, g, d) => g + d.replace(/\B(?=(\d{3})+$)/g, '\u202f'));
  const a = group(m[1].replace(/\./g, ',').replace(/\\pm/g, '±').replace(/^-/, '−'));
  const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
  return m[2] ? `${a ? `${a}·` : ''}10${[...m[2].replace('+', '')].map((c) => SUP[c]).join('')}` : a;
}
const join2 = (n, u) => (/^[°]$/.test(u) ? n + u : `${n}\u00a0${u}`);
const ARG = '\\{((?:[^{}]|\\{[^{}]*\\})*)\\}';
const re = (name, n) => new RegExp(`\\\\${name}(?:\\[[^\\]]*\\])?${ARG.repeat(n)}`, 'g');
/** Quantities become text between \u0001 and \u0002. */
const quantities = (s) => s
  .replace(re('qtyrange', 3), (_, a, b, u) => `\u0001${number(a)} bis ${join2(number(b), unit(u))}\u0002`)
  .replace(re('numrange', 2), (_, a, b) => `\u0001${number(a)} bis ${number(b)}\u0002`)
  .replace(re('qty', 2), (_, a, u) => (/[\\^_]/.test(a.replace(/\\pm/g, '')) ? `${a}\\,\u0001${unit(u)}\u0002` : `\u0001${join2(number(a), unit(u))}\u0002`))
  .replace(re('num', 1), (_, a) => `\u0001${number(a)}\u0002`)
  .replace(re('unit', 1), (_, u) => `\u0001${unit(u)}\u0002`);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function math(s, block = false) {
  const q = quantities(s).trim();
  // Mostly the "formula" is just a quantity. Then it is text, which wraps and reads better.
  const flat = q.replace(/\\,|\\ |~/g, '\u00a0').replace(/\\cdot/g, '·').replace(/\\approx/g, '≈').replace(/\\dots/g, '…').replace(/\\pm/g, '±').replace(/\\lambda/g, 'λ').replace(/\\infty/g, '∞').replace(/\\pi/g, 'π').replace(/\\degree/g, '°').replace(/\\%/g, '%').replace(/\^\\circ/g, '°');
  if (!block && !/[\\^_{}]/.test(flat) && !/[A-Za-z]/.test(flat.replace(/\u0001[^\u0002]*\u0002/g, ''))) return esc(flat.replace(/[\u0001\u0002]/g, '').replace(/(\d),(\d)/g, '$1,$2'));
  const tex = q.replace(/\u0001([^\u0002]*)\u0002/g, (_, t) => `\\text{${t.replace(/%/g, '\\%')}}`).replace(/\\enquote\{([^{}]*)\}/g, '\\text{„$1“}').replace(/\\symup/g, '\\mathrm').replace(/(\d),(\d)/g, '$1{,}$2').replace(/([^\\])%/g, '$1\\%');
  try { return temml.renderToString(tex, { displayMode: block, throwOnError: true, strict: false, xml: false }); } catch (e) { return fail(`formula ${s} (${e.message.slice(0, 120)})`); }
}
/** Text of the catalogue as HTML: formulas, quotation marks, underlines. */
function text(s) {
  if (!s) return '';
  // Formulas may stand inside quotation marks, so they are taken out first and put back at the end.
  const kept = [];
  if ((s.match(/\$\$?/g) ?? []).length % 2) return fail(`odd number of $ in ${s}`);
  let t = s.replace(/\$\$?([^$]+)\$\$?/g, (_, m) => `\u0003${kept.push(math(m)) - 1}\u0004`);
  t = esc(quantities(t).replace(/[\u0001\u0002]/g, '')).replace(/\{,\}/g, ',');
  for (let k = 0; k < 3; k++) t = t.replace(/\\enquote\{([^{}]*)\}/g, '„$1“').replace(/\\underline\{([^{}]*)\}/g, '<u>$1</u>').replace(/\\(?:textbf|emph|text|symup|mathrm)\{([^{}]*)\}/g, '$1');
  t = t.replace(/\\\^i/g, 'î').replace(/\\([%&_#])/g, '$1').replace(/\\S\b ?/g, '§ ').replace(/\\dots/g, '…').replace(/~/g, '\u00a0').replace(/\\,/g, '\u202f').replace(/\\ /g, ' ').replace(/\\per/g, '/');
  if (/[\\{}]/.test(t)) return fail(`text ${t}`);
  return t.replace(/\u0003(\d+)\u0004/g, (_, i) => kept[+i]).replace(/[ \t\n]+/g, ' ').trim();
}

const Q = {};
const walk = (s) => { (s.sections ?? []).forEach(walk); (s.questions ?? []).forEach((q) => (Q[q.number] = q)); };
walk(JSON.parse(readFileSync(join(official, 'fragenkatalog.json'), 'utf8').replace(/^\uFEFF/, '')));

/** The worked solutions are Markdown with formulas. Those with pictures or tables of their own are left out. */
function solution(n) {
  const f = join(ohm, 'contents/solutions', `${n}.md`);
  if (!existsSync(f)) return undefined;
  const s = readFileSync(f, 'utf8').trim();
  if (/\[(picture|photo|ref|table|question)|^\s*\||<\w+>/m.test(s)) return undefined;
  const before = bad.length;
  const inline = (t) => text(t.replace(/"([^"$]*)"/g, '„$1“')).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\*([^*]+)\*/g, '<i>$1</i>').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1');
  const html = s.split(/\n\s*\n/).map((p) => {
    p = p.trim();
    const m = /^\$\$?([^$]+)\$\$?$/.exec(p);
    if (m) return `<div class="formula">${math(m[1], true)}</div>`;
    if (/^[*-] /m.test(p) && p.split('\n').every((l) => /^\s*[*-] /.test(l))) return `<ul>${p.split('\n').map((l) => `<li>${inline(l.replace(/^\s*[*-] /, ''))}</li>`).join('')}</ul>`;
    return `<p>${inline(p.replace(/^#+ /, ''))}</p>`;
  }).join('');
  // A solution is extra help: one that cannot be shown properly is left out instead of stopping everything.
  if (bad.length > before) { skipped.push(bad.splice(before)[0]); return undefined; }
  return html;
}
const skipped = [];

const CLASS = { 1: 'N', 2: 'E', 3: 'A' };
const sectionQuestions = (id) => { const f = join(ohm, 'contents/sections', `${id}.md`); return existsSync(f) ? [...readFileSync(f, 'utf8').matchAll(/\[question:(\w+)\]/g)].map((m) => m[1]) : []; };
const own = JSON.parse(readFileSync(join(root, 'web/src/course/units.json'), 'utf8'));
const course = {}, used = new Set();
for (const c of ['N', 'E', 'A']) {
  const toc = JSON.parse(readFileSync(join(ohm, `toc/${c}.json`), 'utf8'));
  course[c] = toc.chapters.map((ch, i) => {
    const take = (ids) => ids.flatMap(sectionQuestions).filter((n) => Q[n] && CLASS[Q[n].class] === c && !used.has(n) && used.add(n));
    const mine = own[c]?.filter((u) => u.chapter === i);
    let units;
    if (mine?.length) units = mine.map((u) => ({ id: u.id, title: u.title, q: take(u.sections) }));
    else {
      // No lessons yet: neighbouring sections together, so that a unit has about eight questions.
      units = [];
      for (const s of ch.sections) {
        const q = take([s.ident]), title = s.title.replace(/ (I|II|III|IV)$/, '');
        if (!q.length) continue;
        const last = units.at(-1);
        if (last && last.q.length + q.length <= 9 && last.names.size < 3) { last.q.push(...q); last.names.add(title); } else units.push({ id: `${c}-${s.ident}`, names: new Set([title]), q: [...q] });
      }
      units = units.map(({ names, ...u }) => ({ id: u.id, title: [...names].join(', '), q: u.q }));
    }
    return { title: own.chapters?.[c]?.[i] ?? ch.title.replace(/  +/g, ' '), units: units.filter((u) => u.q.length) };
  }).filter((ch) => ch.units.length);
}
const missing = Object.keys(Q).filter((n) => !used.has(n));
if (missing.length) bad.push(`questions without a unit: ${missing.join(' ')}`);

const out = join(root, 'web/src/course'), pub = join(root, 'web/public/exam');
rmSync(pub, { recursive: true, force: true });
mkdirSync(pub, { recursive: true });
const wrong = readdirSync(out).filter((f) => /^q-/.test(f));
wrong.forEach((f) => rmSync(join(out, f)));
let count = 0, pictures = 0, solutions = 0;
for (const c of ['N', 'E', 'A']) {
  const v = {};
  for (const q of course[c].flatMap((ch) => ch.units.flatMap((u) => u.q)).map((n) => Q[n])) {
    where = q.number;
    // The right answer is always the first one; answers are told apart by their place, because some are only a picture.
    const e = { t: text(q.question), a: ['a', 'b', 'c', 'd'].map((x) => text(q[`answer_${x}`])) };
    const pic = (p) => { copyFileSync(join(svg, `${p}.svg`), join(pub, `${p}.svg`)); pictures++; return p; };
    if (q.picture_question) { e.p = pic(q.picture_question); e.d = q.alt ?? ''; }
    if (q.picture_a) { e.ap = ['a', 'b', 'c', 'd'].map((x) => pic(q[`picture_${x}`])); e.ad = ['a', 'b', 'c', 'd'].map((x) => q[`alt_${x}`] ?? ''); }
    if (!e.ap && e.a.some((x) => !x)) bad.push(`${q.number}: empty answer`);
    const s = solution(q.number);
    if (s) { e.s = s; solutions++; }
    v[q.number] = e; count++;
  }
  writeFileSync(join(out, `q-${c}.json`), JSON.stringify(v));
}
writeFileSync(join(out, 'map.json'), `${JSON.stringify(course, null, 1).replace(/\[\s+("[A-Z]{2}\d+"(?:,\s+"[A-Z]{2}\d+")*)\s+\]/g, (_, x) => `[${x.replace(/\s+/g, ' ')}]`)}\n`);
console.log(`${count} questions, ${pictures} pictures, ${solutions} solutions (${skipped.length} left out), units: ${['N', 'E', 'A'].map((c) => `${c} ${course[c].reduce((n, x) => n + x.units.length, 0)}`).join(', ')}`);
if (skipped.length) console.log(skipped.slice(0, 6).join('\n'));
if (bad.length) { console.error(`${bad.length} problems:\n${bad.slice(0, 25).join('\n')}`); process.exit(1); }
