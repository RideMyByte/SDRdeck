// Finds places for what the weather reports only name: pressure systems, coasts with warnings, stations.
import type { Seen, Sea } from './digest';

const HOUR = 3600e3;
type Point = [lat: number, lon: number];
/** Middle and half the size in degrees of latitude. */
const REGIONS: Record<string, [number, number, number]> = {
  'NORWEGISCHEN? SEE': [67, 2, 4], '(?:EUROPAEISCHE[NS]? )?NORDMEERS?': [68, 0, 4], 'IRMINGER ?SEE': [62, -33, 3], BARENTSSEE: [74, 38, 4], 'WEISSEN MEER': [65.5, 38, 1.5], NORDSEE: [56.5, 3.5, 2.5], OSTSEE: [56.5, 18.5, 2],
  KATTEGAT: [56.8, 11.4, 0.6], SKAGERRAK: [58, 9.3, 0.6], 'BOTTNISCHEN MEERBUSEN': [62, 19.5, 2], 'FINNISCHEN MEERBUSEN': [59.9, 26, 0.6], 'RIGAISCHEN MEERBUSEN': [57.8, 23.5, 0.6], 'DEUTSCHEN? BUCHT': [54.4, 7.2, 0.6], FORTIES: [57.6, 1.2, 0.8], VIKING: [60, 2.5, 0.8], DOGGER: [55, 2, 0.8],
  BISKAYA: [45.5, -5, 1.5], LABRADORSEE: [58, -53, 3], DAENEMARKSTRASSE: [66.5, -28, 1.5], AERMELKANAL: [50, -2, 0.7], NORDATLANTIK: [52, -30, 6], MITTELMEER: [37.5, 14, 3], ADRIA: [43, 15, 1.5], TYRRHENISCHEN: [40, 12, 1.5], 'GOLF VON GENUA': [44, 8.9, 0.5], LIGURISCHEN: [43.5, 8.5, 0.6], 'SCHWARZE[NS]? MEERE?S?': [43.5, 34, 1.5],
  'ISLANDS?': [65, -18.5, 1.6], 'FAEROEERN?': [62, -7, 0.6], 'SHETLAND(?:S|INSELN)?': [60.3, -1.3, 0.6], 'ORKNEYS?': [59, -3, 0.5], HEBRIDEN: [57.7, -7, 0.8], 'KAP FARVELL?': [59.8, -43.9, 0.7], 'GROENLANDS?': [68, -42, 7], 'JAN MAYEN': [71, -8.5, 0.5], SPITZBERGEN: [78.5, 17, 1.5], LOFOTEN: [68.2, 14, 0.8], NORDKAP: [71.2, 25.8, 0.5],
  AZOREN: [38.5, -28, 1.5], MADEIRA: [32.7, -17, 0.5], KANAREN: [28.3, -16, 0.8], GOTLAND: [57.5, 18.5, 0.5], BORNHOLM: [55.1, 14.9, 0.3], ODERMUENDUNG: [53.9, 14.3, 0.3], JUETLAND: [56.2, 9.3, 0.8], 'SCHOTTLANDS?': [57, -4.3, 1.2], 'IRLANDS?': [53.3, -8, 1.3], 'ENGLANDS?': [52.8, -1.3, 1.5], WALES: [52.3, -3.7, 0.7], 'BRITISCHEN INSELN': [54, -4, 2.5], GROSSBRITANNIEN: [54, -2.5, 2.5],
  'NORWEGENS?': [62, 9.5, 2.5], 'SCHWEDENS?': [61, 15, 3.5], 'FINNLANDS?': [63.5, 26.5, 2.5], 'DAENEMARKS?': [56, 10, 0.8], 'SKANDINAVIENS?': [63, 15, 4], LAPPLAND: [68, 24, 1.5], BALTIKUM: [57, 25, 1.5], 'ESTLANDS?': [58.7, 25.5, 0.6], 'LETTLANDS?': [56.9, 25, 0.6], 'LITAUENS?': [55.3, 24, 0.7], 'RUSSLANDS?': [57, 42, 6], 'KASACHSTANS?': [48.5, 66, 4], UKRAINE: [49, 31.5, 2], BELARUS: [53.5, 28, 1.3], 'WEISSRUSSLANDS?': [53.5, 28, 1.3], KARELIEN: [63.5, 33, 1.5], URAL: [58, 60, 4],
  'DEUTSCHLANDS?': [51, 10.2, 2], 'POLENS?': [52, 19.3, 1.7], 'TSCHECHIENS?': [49.8, 15.5, 0.7], 'OESTERREICHS?': [47.6, 14, 0.8], ALPEN: [46.6, 10, 0.8], SCHWEIZ: [46.8, 8.2, 0.5], 'UNGARNS?': [47.1, 19.4, 0.8], 'RUMAENIENS?': [45.8, 25, 1.3], BALKAN: [43.5, 21, 2], 'FRANKREICHS?': [46.7, 2.5, 2.3], 'SPANIENS?': [40.2, -3.7, 2.2], 'PORTUGALS?': [39.6, -8.2, 1.7], 'ITALIENS?': [42.8, 12.5, 2.5], 'NIEDERLANDEN?': [52.3, 5.5, 0.8], 'BELGIENS?': [50.7, 4.6, 0.5], 'GRIECHENLANDS?': [39, 22.3, 1.3], TUERKEI: [39, 35, 1.8],
};
const NAMES = Object.keys(REGIONS), SIDE = '(?:NORD|NOERD|SUED|OST|OEST|WEST)';
const PLACE = new RegExp(`(?<![A-Z])(${SIDE}*|MITTEL)(?:${NAMES.map((n) => `(${n})`).join('|')})(?![A-Z])`);
/** North and east parts of a word such as SUEDOST. */
function heading(s: string): Point {
  const n = (w: string) => s.split(w).length - 1, y = n('NORD') + n('NOERD') - n('SUED'), x = n('OST') + n('OEST') - n('WEST'), l = Math.hypot(x, y) || 1;
  return [y / l, x / l];
}
/** "SUEDWESTLICH VON ISLAND", "SUEDTEIL DER NORWEGISCHEN SEE", "NORDSPANIEN": about where that is. */
export function locate(s: string): Point | null {
  const m = PLACE.exec(s);
  if (!m || /ZWISCHEN/.test(s.slice(0, m.index))) return null;
  const [lat, lon, size] = REGIONS[NAMES[m.slice(2).findIndex(Boolean)]], before = s.slice(0, m.index);
  const beside = new RegExp(`(${SIDE}+)LICH(?: (?:VON|DER|DES))?(?: DEN)? $`).exec(before), within = new RegExp(`(${SIDE}+)(?:TEIL DE[RS]|LICHEN?|LICHES|KUESTE)(?: |$)[A-Z ]*$`).exec(before);
  const [y, x] = heading(beside?.[1] ?? within?.[1] ?? m[1]), far = beside ? (/DICHT/.test(before) ? size + 0.8 : size * 1.4 + 2) : size * 0.6;
  return [lat + y * far, lon + (x * far) / Math.cos((lat * Math.PI) / 180)];
}

export interface Pressure { high: boolean; value: number; at: Point; /** Where it is said to go. */ to: Point | null; text: string }
const VERB = /\b(?:ZIEHT|WANDERT|VERLAGERT|SCHWENKT|SCHWAECHT|VERSTAERKT|FUELLT|AENDERT|ERSTRECKT|WEITET|FOLGT|MIT|UND|BIS|ZU[RM]?|NACH)\b/, GOES = /\b(?:ZIEHT|WANDERT|VERLAGERT)\b/;
/** Highs and lows of a situation report whose place is known. A damaged name or an impossible value is left out. */
export function pressures(text: string): Pressure[] {
  const t = text.toUpperCase().replace(/\s+/g, ' '), out: Pressure[] = [];
  for (const m of t.matchAll(/\b([A-Z]*)(HOCH|TIEF)S? (\d{3,4}) ((?:(?!\b[A-Z]*(?:HOCH|TIEF)S? \d{3,4})[^.])*)/g)) {
    const value = Number(m[3]), high = m[2] === 'HOCH', rest = m[4];
    if (value < 925 || value > 1065 || (high ? value < 1000 : value > 1025)) continue;
    const end = VERB.exec(rest)?.index ?? rest.length, late = /^BILDET SICH/.test(rest);
    const at = (late ? locate(rest.split(/ UND ZIEHT/)[0]) : locate(rest.slice(0, end))) ?? (m[1] === 'AZOREN' ? locate('AZOREN') : null);
    if (!at || out.some((p) => p.high === high && p.value === value)) continue;
    const go = GOES.exec(rest);
    out.push({ high, value, at, to: go ? locate(rest.slice(go.index).split(/\b(?:FUELLT|SCHWAECHT)\b/)[0]) : null, text: `${m[1]}${m[2]} ${m[3]} ${rest}`.trim() });
  }
  return out;
}

const COASTS: Record<string, Point> = {
  'GERMAN BIGHT': [54.6, 6.6], 'WESTERN BALTIC': [54.6, 11.3], 'SOUTHERN BALTIC': [55.1, 15.6], 'OSTFRIESISCHE KUESTE': [53.75, 7.2], ELBMUENDUNG: [53.95, 8.55], HELGOLAND: [54.18, 7.9], 'NORDFRIESISCHE KUESTE': [54.65, 8.5], 'ELBE VON HAMBURG BIS CUXHAVEN': [53.75, 9.4],
  'FLENSBURG BIS FEHMARN': [54.6, 10.3], 'OESTLICH FEHMARN BIS RUEGEN': [54.4, 12.3], 'BODDENGEWAESSER OST UND OESTLICH RUEGEN': [54.4, 14.1], 'OESTLICH RUEGEN': [54.4, 14.1],
};
const STATIONS: Record<string, Point> = {
  SVINOY: [62.33, 5.27], STAVANGER: [58.88, 5.64], EKOFISK: [56.55, 3.21], ABERDEEN: [57.2, -2.2], TYNEMOUTH: [55.02, -1.42], HEMSBY: [52.69, 1.69], LERWICK: [60.14, -1.18], 'DEN HELDER': [52.92, 4.78], NORDERNEY: [53.71, 7.15], HELGOLAND: [54.18, 7.89], CUXHAVEN: [53.87, 8.71], BREMERHAVEN: [53.53, 8.58], 'LIST/SYLT': [55.01, 8.41],
  THYBOROEN: [56.7, 8.22], SKAGEN: [57.74, 10.63], FORNAES: [56.44, 10.96], ROESNAES: [55.74, 10.87], KEGNAES: [54.85, 9.99], 'KIEL-HOLTENAU': [54.38, 10.14], FEHMARN: [54.53, 11.06], WARNEMUENDE: [54.18, 12.08], ARKONA: [54.68, 13.44], BORNHOLM: [55.07, 14.75], VISBY: [57.66, 18.35], UTOE: [59.78, 21.37], RIGA: [56.92, 23.97], HEL: [54.6, 18.81],
  SOESTERBERG: [52.13, 5.28], MANSTON: [51.35, 1.35], JERSEY: [49.21, -2.2], 'BELLE ILE': [47.29, -3.22],
};
/** The same but for one damaged character; short names have to be right. */
function alike(a: string, b: string) {
  if (a === b) return true;
  if (a.length < 6 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0;
  while (i < a.length && a[i] === b[i]) i++;
  while (j < Math.min(a.length, b.length) - i && a.at(-1 - j) === b.at(-1 - j)) j++;
  return Math.max(a.length, b.length) - i - j <= 1;
}
const find = (list: Record<string, Point>, name: string): Point | null => { const k = Object.keys(list).find((n) => alike(n, name)); return k ? list[k] : null; };
export const stationAt = (name: string) => find(STATIONS, name.trim());
export const coastAt = (name: string) => find(COASTS, name.trim().replace(/^SEEGEBIET /, ''));

/** The forecast for a moment: the closest step, if there is one within six hours. */
export function stepAt(s: Sea, time: number): Seen | null {
  const v = s.steps.filter((x) => (x.force || x.from !== null) && Math.abs(x.time - time) <= 6 * HOUR).sort((a, b) => Math.abs(a.time - time) - Math.abs(b.time - time));
  return v[0] ?? null;
}
/** The strongest wind force named in a warning. */
export const strongest = (s: string) => Math.max(0, ...[...s.matchAll(/\b(1[0-2]|[5-9])\b(?!\.\d)/g)].map((m) => Number(m[1])));
