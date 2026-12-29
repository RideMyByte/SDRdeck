// The aids that lie on the table in the exam, to be faded in beside every lesson and question: the original pages, and a calculator.
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { calculate, show } from './calc';

export type Tab = 'formeln' | 'frequenzen' | 'rufzeichen' | 'bandplan' | 'rechner';
interface Sheet { file: string; name: string }
const SHEETS: Record<Exclude<Tab, 'rechner'>, Sheet[]> = {
  formeln: [
    { file: 'formeln-1', name: 'Zehnerpotenzen, Ohm, Farbcode' }, { file: 'formeln-2', name: 'Reihe und parallel, Leistung, Wechselspannung' }, { file: 'formeln-3', name: 'Spule, Übertrager, Kondensator' },
    { file: 'formeln-4', name: 'Filter, Schwingkreis, Transistor, ZF' }, { file: 'formeln-5', name: 'Pegel (dB), ERP und EIRP' }, { file: 'formeln-6', name: 'Rauschen, AM, FM' }, { file: 'formeln-7', name: 'Wellenlänge, SWR, Leitungen' },
    { file: 'formeln-8', name: 'MUF, Messfehler, Abtastung' }, { file: 'zeichen-1', name: 'Formelzeichen A–P' }, { file: 'zeichen-2', name: 'Formelzeichen P–Z' }, { file: 'tabellen', name: 'Werkstoffe, Kabeldämpfung' },
  ],
  frequenzen: [{ file: 'afuv-2', name: 'Tabelle' }, { file: 'afuv-3', name: 'Nutzungsbestimmungen' }, { file: 'afuv-1', name: 'Vorbemerkungen' }],
  rufzeichen: [{ file: 'rufzeichen-2', name: 'Rufzeichenreihen und Klassen' }, { file: 'rufzeichen-3', name: 'Klubstationen' }, { file: 'rufzeichen-4', name: 'Notfunk, Gäste, Peilsender' }, { file: 'rufzeichen-5', name: 'Befristung, Zusätze, Ausbildung' }, { file: 'rufzeichen-6', name: 'Remote-Betrieb' }, { file: 'rufzeichen-1', name: 'Grundlagen' }],
  bandplan: [{ file: 'bandplan-2m', name: '2 m' }, { file: 'bandplan-70cm', name: '70 cm' }],
};
const NAMES: [Tab, string][] = [['formeln', 'Formeln'], ['frequenzen', 'Frequenzen'], ['rufzeichen', 'Rufzeichen'], ['bandplan', 'Bandpläne'], ['rechner', 'Rechner']];
export const SHEET_FILES = Object.values(SHEETS).flatMap((v) => v.map((x) => x.file));
const NOTE: Record<Tab, string> = {
  formeln: 'Anhang der Prüfungsfragen, 4. Auflage. Liegt im Teil „Technische Kenntnisse“ bereit; eine eigene Formelsammlung ist nicht erlaubt.',
  frequenzen: 'Anlage 1 der Amateurfunkverordnung, Fassung von Juni 2024. Wird in der Prüfung gestellt.',
  rufzeichen: 'Rufzeichenplan, gültig ab April 2025 (Verfügung 15/2025). Wird in der Prüfung gestellt. Die Hilfsmittelmappe der Bundesnetzagentur enthielt im Dezember 2026 noch die Fassung von 2024; Rufzeichenreihen und Klassen sind darin gleich.',
  bandplan: 'IARU-Bandpläne für 2 m und 70 cm aus dem Anhang der Prüfungsfragen, 4. Auflage. Werden in der Prüfung gestellt.',
  rechner: 'Im Teil „Technische Kenntnisse“ darfst du einen eigenen einfachen wissenschaftlichen oder nicht programmierbaren Taschenrechner ohne Textspeicher benutzen. Übe am besten auch mit deinem eigenen.',
};

/** Which sheet lies open; null when the aids are put away. */
export const aid = signal<string | null>(null);
let last = 'formeln-1';
const tabOf = (f: string): Tab => (f === 'rechner' ? 'rechner' : ((Object.keys(SHEETS) as Exclude<Tab, 'rechner'>[]).find((t) => SHEETS[t].some((s) => s.file === f)) ?? 'formeln'));
export const openAid = (file = last) => { aid.value = file; };

/** The sheet that helps with a question, by the numbering of the catalogue; undefined where the aids have nothing to say. */
export function aidFor(n: string, text = ''): string | undefined {
  const k = n.slice(0, 3), i = Number(n.slice(3));
  if (k === 'VD7' && i >= 6 && i !== 8) return 'afuv-2';
  if (k === 'VD5' && i === 3) return 'afuv-3';
  if (k === 'BC2' && i >= 5) return /70.cm|43\d,/.test(text) ? 'bandplan-70cm' : 'bandplan-2m';
  if (n === 'VD204') return 'rufzeichen-3';
  if (n === 'BD208') return 'rufzeichen-6';
  if (k === 'BD1' || n === 'VD203') return i === 9 && k === 'BD1' ? 'rufzeichen-4' : 'rufzeichen-2';
  if (k === 'BD2' && i <= 11) return 'rufzeichen-5';
  if (/^[VB]/.test(n)) return undefined;
  const topic = n.slice(1, 3), own = n[0] === 'N';
  if (own && !['A1', 'A2', 'B1', 'B3', 'B5', 'B6', 'C1', 'G3', 'G4'].includes(topic)) return undefined;
  const all = n[0] === 'A', at: Record<string, string> = {
    A1: all ? 'formeln-5' : 'formeln-1', A2: 'formeln-1', B1: own ? 'tabellen' : 'formeln-1', B2: 'formeln-1', B3: all ? 'formeln-2' : 'formeln-7', B4: 'formeln-2', B5: own ? 'formeln-1' : 'formeln-2', B6: 'formeln-2',
    C1: all ? 'formeln-3' : 'formeln-1', C2: 'formeln-3', C3: 'formeln-3', C4: 'formeln-3', C6: 'formeln-4', D1: 'formeln-2', D2: 'formeln-4', D4: 'formeln-4', E2: 'formeln-6', E3: 'formeln-6', E4: 'formeln-8',
    F1: 'formeln-4', F2: 'formeln-6', F4: 'formeln-5', F6: 'formeln-8', G1: 'formeln-7', G2: all ? 'formeln-5' : 'formeln-7', G3: own ? 'formeln-7' : 'tabellen', G4: own ? 'formeln-5' : 'formeln-7', G5: 'formeln-5', H2: 'formeln-8', I1: 'formeln-8', K1: 'formeln-5',
  };
  return at[topic];
}

function Calculator() {
  const [text, set] = useState(''), [result, setResult] = useState<number | null>(null), input = useRef<HTMLInputElement>(null);
  const run = () => { if (text.trim()) setResult(calculate(text, result ?? 0)); };
  const add = (s: string) => { const el = input.current!, a = el.selectionStart ?? text.length, b = el.selectionEnd ?? a; set(text.slice(0, a) + s + text.slice(b)); requestAnimationFrame(() => el.setSelectionRange(a + s.length, a + s.length)); };
  const KEYS: [string, string?][] = [['(', '('], [')', ')'], ['√', '√('], ['x²', '²'], ['xʸ', '^'], ['log', 'log('], ['ln', 'ln('], ['π', 'π'], ['10ˣ', '10^'], ['EXP', 'E'], ['7'], ['8'], ['9'], ['÷'], ['Ans'], ['4'], ['5'], ['6'], ['×'], ['⌫', '\b'], ['1'], ['2'], ['3'], ['−'], ['C', '\0'], ['0'], [','], ['±', '−'], ['+'], ['=', '=']];
  const press = (label: string, s = label) => {
    if (s === '=') run(); else if (s === '\0') { set(''); setResult(null); } else if (s === '\b') set(text.replace(/(?:Ans|log\(|ln\(|√\(|.)$/, '')); else add(s);
  };
  return <form class="calc" onSubmit={(e) => { e.preventDefault(); run(); }}>
    <input ref={input} value={text} onInput={(e) => set(e.currentTarget.value)} aria-label="Rechnung" placeholder="z. B. 300÷145,5" autocomplete="off" spellcheck={false} />
    <output aria-live="polite">{result === null ? '\u00a0' : `= ${show(result)}`}</output>
    <div class="keys">{KEYS.map(([label, s]) => <button key={label} type={s === '=' ? 'submit' : 'button'} class={s === '=' ? 'primary' : ''} onClick={(e) => { e.preventDefault(); press(label, s); }}>{label}</button>)}</div>
  </form>;
}

/** What belongs under a sheet: the table of the bands only gives numbers, and the texts to them are on the next page. */
const BELOW: Record<string, { file: string; text: string }> = { 'afuv-2': { file: 'afuv-3', text: 'Das bedeuten die Nummern in der letzten Spalte:' } };

export function Aids() {
  const [zoom, setZoom] = useState(1), file = aid.value, tab = file ? tabOf(file) : 'formeln', area = useRef<HTMLDivElement>(null);
  useEffect(() => { if (file) last = file; area.current?.scrollTo(0, 0); }, [file]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && aid.value) aid.value = null; }; addEventListener('keydown', k); return () => { removeEventListener('keydown', k); aid.value = null; }; }, []);
  if (!file) return null;
  const sheets = tab === 'rechner' ? [] : SHEETS[tab], at = sheets.findIndex((s) => s.file === file), sheet = sheets[at], many = sheets.length > 6, below = BELOW[file];
  const turn = (by: number, name: string) => <button disabled={!sheets[at + by]} onClick={() => (aid.value = sheets[at + by].file)}>{name}</button>;
  return (
    <aside class="aids" aria-label="Hilfsmittel">
      <header><b>Hilfsmittel</b>{sheet && <span class="pair"><button aria-label="Kleiner" disabled={zoom <= 1} onClick={() => setZoom(zoom - 0.5)}>−</button><button aria-label="Größer" disabled={zoom >= 3} onClick={() => setZoom(zoom + 0.5)}>+</button></span>}<button aria-label="Hilfsmittel schließen" onClick={() => (aid.value = null)}>✕</button></header>
      <div class="chips tabs" role="group" aria-label="Art">{NAMES.map(([t, name]) => <button key={t} class="chip" aria-pressed={t === tab} onClick={() => (aid.value = t === 'rechner' ? 'rechner' : SHEETS[t][0].file)}>{name}</button>)}</div>
      {sheet && (many
        ? <div class="turn">{turn(-1, '‹ Zurück')}<select aria-label="Blatt" value={file} onChange={(e) => (aid.value = e.currentTarget.value)}>{sheets.map((s, i) => <option key={s.file} value={s.file}>{i + 1} von {sheets.length}: {s.name}</option>)}</select>{turn(1, 'Weiter ›')}</div>
        : <div class="chips pages" role="group" aria-label="Blatt">{sheets.map((s) => <button key={s.file} class="chip" aria-pressed={s.file === file} onClick={() => (aid.value = s.file)}>{s.name}</button>)}</div>)}
      <div class="sheet" ref={area}>{sheet ? <img src={`aids/${sheet.file}.webp`} alt={sheet.name} style={{ width: `${zoom * 100}%` }} /> : <Calculator />}
        {below && <><p class="below"><b>{below.text}</b></p><img src={`aids/${below.file}.webp`} alt={sheets.find((s) => s.file === below.file)!.name} style={{ width: `${zoom * 100}%` }} /></>}
        {sheet && !many && <div class="turn">{turn(-1, '‹ Zurück')}<span class="muted">Blatt {at + 1} von {sheets.length}</span>{turn(1, 'Weiter ›')}</div>}<p class="muted"><small>{NOTE[tab]}</small></p></div>
    </aside>
  );
}
