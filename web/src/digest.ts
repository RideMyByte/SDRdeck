// Puts all weather reports of the last days together into one picture. The newest report wins for every place and hour,
// and nothing is concluded from what was not received.
import { forecast, sections, type Area, type Step } from './weather';

export interface Piece { time: number; decoder: string; freq: number | null; text: string; data?: any }
export interface Bulletin { time: number; decoder: string; text: string }
export interface Seen extends Step { seen: number }
export interface Sea extends Omit<Area, 'steps'> { steps: Seen[]; region: Region }
export type Region = 'north' | 'west' | 'baltic' | 'far';
export interface Coast { group: string | null; places: string[]; wind: string | null; sky: string | null }
export interface Observation { place: string; wind: string | null; force: number | null; sky: string | null; temp: number | null; pressure: number | null; time: number }
export interface Day { day: number; top: Seen; sea: Sea; wave: number | null }
export interface Digest {
  situation: { time: number; text: string; /** The beginning was not received. */ cut: boolean }[];
  coast: { time: number; day: string; list: Coast[] } | null;
  warnings: { time: number; list: { place: string; text: string; none: boolean }[] } | null;
  observed: Observation[];
  seas: Sea[];
  notices: { time: number; station: string; subject: string | null; number: number | null; freq: number | null; text: string }[];
}

const GAP = 4 * 60e3, HEADER = /^\W*[A-Z]{4}\d{2}\s*EDZW\W?H?\s*\d{6}/;
/** Reports follow each other without a pause and arrive in pieces; the header line or "=" separates them. Oldest first in and out. */
export function bulletins(list: Piece[]): Bulletin[] {
  const out: Bulletin[] = [], open = new Map<string, { b: Bulletin; last: number }>();
  for (const e of list) {
    if (!e.decoder.startsWith('dwd')) continue;
    const key = `${e.decoder}${e.freq}`;
    let o = open.get(key);
    const start = () => { const b = { time: e.time, decoder: e.decoder, text: '' }; out.push(b); open.set(key, (o = { b, last: e.time })); };
    if (!o || e.time - o.last > GAP) start();
    for (const l of e.text.split('\n')) {
      if (HEADER.test(l) || /^\s*\d{3}\s*$/.test(l)) { if (o!.b.text.trim()) start(); continue; }
      if (/^\s*=\s*$/.test(l)) { start(); continue; }
      o!.b.text += `${l}\n`;
    }
    o!.last = e.time;
  }
  return out.filter((b) => b.text.trim());
}

const region = (lat: number, lon: number): Region => (lat >= 53 && lat <= 57 && lon >= 2 && lon <= 9.2 ? 'north' : lat >= 53.5 && lat <= 55.2 && lon > 9.2 && lon <= 14.3 ? 'west' : lat >= 53 && lat <= 66.5 && lon > 9.2 && lon <= 31 ? 'baltic' : 'far');

const WIND = '(?:NORD|SUED|OST|WEST)+', OBS = new RegExp(`^\\W*([A-Z][A-Z./ -]+?)\\s+(?:(${WIND})\\s+(\\d{1,2})|(?:--|UMLAUFEND)\\s+(?:--|\\d{1,2}))\\s+(.+?)\\s+(-?\\d{1,2})\\s+GRAD\\s+(\\d{3,4})\\s*HPA`);
function observations(b: Bulletin): Observation[] {
  const at = /(\d{2})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2})\s*UTC/.exec(b.text), time = at ? Date.UTC(2000 + Number(at[3]), Number(at[2]) - 1, Number(at[1]), Number(at[4]), Number(at[5])) : b.time;
  return b.text.split('\n').flatMap((l) => {
    const m = OBS.exec(l.replace(/#/g, ' '));
    if (!m) return [];
    const p = Number(m[6]), pressure = p >= 920 && p <= 1070 ? p : null, temp = Number(m[5]), force = m[3] ? Number(m[3]) : null;
    return [{ place: m[1].trim(), wind: m[2] ?? null, force: force !== null && force <= 12 ? force : null, sky: /[A-Z]{3}/.test(m[4]) ? m[4].trim() : null, temp: temp > -45 && temp < 45 ? temp : null, pressure, time: Math.abs(time - b.time) < 12 * 3600e3 ? time : b.time }];
  });
}
function coast(b: Bulletin): Digest['coast'] {
  const from = /VORHERSAGE FUER\s+([A-Z]+(?:\s*(?:UND|BIS)\s*[A-Z]+)?)\s*:/.exec(b.text);
  if (!from) return null;
  const list: Coast[] = [];
  let group: string | null = null, field: 'wind' | 'sky' | null = null;
  for (const raw of b.text.slice(from.index + from[0].length).split('\n')) {
    const l = raw.trim(), m = /^([A-Z][A-Z/ .-]{2,60}):\s*(.*)$/.exec(l);
    if (!l) continue;
    if (m && /^(WIND|SICHT|WETTER)/.test(m[1])) {
      field = m[1] === 'WIND' ? 'wind' : 'sky';
      if (list.length) list.at(-1)![field] = m[2];
    } else if (m) {
      // A heading without values is the coast that the next places belong to.
      const last = list.at(-1);
      if (last && last.wind === null && last.sky === null) { group = last.places[0]; list.pop(); }
      list.push({ group, places: [m[1]], wind: null, sky: null });
      field = null;
    } else if (field && list.length) list.at(-1)![field] = `${list.at(-1)![field]} ${l}`.trim();
  }
  const out: Coast[] = [];
  for (const c of list) {
    if (c.wind === null && c.sky === null) continue;
    const same = out.find((o) => o.group === c.group && o.wind === c.wind && o.sky === c.sky);
    if (same) same.places.push(...c.places); else out.push(c);
  }
  return out.length ? { time: b.time, day: from[1], list: out } : null;
}
function situation(b: Bulletin): Digest['situation'][number] | null {
  const full = /WETTERLAGE\s*:?/.exec(b.text), end = b.text.search(/^\W*VORHERSAGE/m);
  // Without its heading the text counts only if it leads up to a forecast by day.
  if (!full && !/^\W*VORHERSAGE FUER\s+[A-Z]+\s*:/m.test(b.text)) return null;
  const text = b.text.slice(full ? full.index + full[0].length : 0, end < 0 ? undefined : end).replace(/\s+/g, ' ').replace(/^\s*[A-Z]\s/, '').trim();
  return text.length > 60 ? { time: b.time, text, cut: !full } : null;
}
function warnings(b: Bulletin): Digest['warnings'] {
  if (!/WARNINGS? FOR SEA AREAS|WARNUNGEN? FUER/.test(b.text)) return null;
  const list = sections(b.text.slice(b.text.search(/WARNINGS? FOR SEA AREAS|WARNUNGEN? FUER/))).filter((s) => s.head && s.body && !/WARNING|WARNUNG|AREAS/.test(s.head)).map((s) => ({ place: s.head!, body: s.body.replace(/\s*(?:\bNR\W*\d+\W*)?(?:\bAMTLICHE [A-Z]+-WARNUNG|\bSEEWETTERDIENST HAMBURG)[\s\S]*$/, '') })).map((s) => ({ place: s.place, text: s.body, none: /^(NO WARNING|KEINE WARNUNG)\W*$/.test(s.body) }));
  return list.length ? { time: b.time, list } : null;
}

/** Any order in. */
export function digest(events: Piece[]): Digest {
  const list = [...events].sort((a, b) => a.time - b.time), all = bulletins(list).reverse(), out: Digest = { situation: [], coast: null, warnings: null, observed: [], seas: [], notices: [] };
  for (const b of all) {
    out.coast ??= coast(b);
    out.warnings ??= warnings(b);
    const s = situation(b);
    if (s && !out.situation.some((o) => o.text === s.text || o.cut === s.cut)) out.situation.push(s);
    for (const o of observations(b)) if (!out.observed.some((x) => x.place === o.place)) out.observed.push(o);
    for (const a of forecast(b.text, b.time)) {
      let sea = out.seas.find((o) => Math.abs(o.lat - a.lat) < 0.05 && Math.abs(o.lon - a.lon) < 0.05);
      if (!sea) out.seas.push((sea = { ...a, steps: [], region: region(a.lat, a.lon) }));
      for (const step of a.steps) {
        const old = sea.steps.findIndex((x) => x.time === step.time);
        if (old < 0) sea.steps.push({ ...step, seen: b.time });
        else if (!sea.steps[old].force && step.force) sea.steps[old] = { ...step, seen: b.time };
      }
    }
  }
  for (const s of out.seas) s.steps.sort((a, b) => a.time - b.time);
  for (const e of list.reverse()) {
    if (!e.decoder.startsWith('navtex')) continue;
    const n = { time: e.time, station: e.data?.station ?? '?', subject: e.data?.subject ?? null, number: e.data?.number ?? null, freq: e.freq, text: e.text.replace(/^NAVTEX[^\n]*\n/, '').trim() };
    if (n.text && !out.notices.some((o) => o.station === n.station && o.subject === n.subject && o.number === n.number && o.number !== null)) out.notices.push(n);
  }
  return out;
}
const power = (s: Step) => Math.max(s.gusts?.[1] ?? 0, s.force?.[1] ?? 0) * 100 + (s.force?.[1] ?? 0) * 5 + (s.wave ?? 0) / 10;
/** The strongest wind and the highest wave of every day (local time) in a region. */
export function days(seas: Sea[], since: number): Day[] {
  const out = new Map<number, Day>();
  for (const sea of seas) for (const s of sea.steps) {
    if (s.time < since || !s.force) continue;
    const d = new Date(s.time).setHours(0, 0, 0, 0), o = out.get(d);
    if (!o) out.set(d, { day: d, top: s, sea, wave: s.wave });
    else { if (power(s) > power(o.top)) { o.top = s; o.sea = sea; } o.wave = Math.max(o.wave ?? 0, s.wave ?? 0); }
  }
  return [...out.values()].sort((a, b) => a.day - b.day);
}
export const peak = (list: Day[]) => list.reduce<Day | null>((a, b) => (!a || power(b.top) > power(a.top) ? b : a), null);

const KEEP_UE = /(aktuell|manuell|zuerst|quer|neue|steuer|dauer|mauer|sauer|feuer|teuer|genaue|abflaue|blaue|graue|raue)/;
const NOUN = /^(?:.*(?:tief|hoch|see|küste|trog|ung|felder|winde?|front|keil|bucht|inseln?|meer|kanal|rücken|sicht|böen|regen|schauer|nebel|gewitter|schnee|land|mündung|gewässer|frankreich|atlantik|spanien|gebiet|verlauf|zone|ausläufer|luft|sund|hälfte|teil|norden|süden|osten|westen|tag|nacht|abend|mittag|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember|ostern|mitte|norwegen|dänemark|belgien|niederlanden?|schottland|färöern?|azoren|biskaya|baltikum|skandinavien|britischen|polen|russland|skagerrak|kattegat|rügen|fehmarn|flensburg|helgoland|hamburg|cuxhaven|elbe|sylt|hpa|woche(?:nende)?|grönland|island|irland|england))$/;
/** Reports come in capitals without umlauts. Written like this they are easier to read; damaged words stay as they are. */
export function readable(s: string): string {
  const words = s.toLowerCase().replace(/\p{L}+/gu, (w) => {
    const u = KEEP_UE.test(w) ? w : w.replace(/ae/g, 'ä').replace(/oe/g, 'ö').replace(/(?<![aeq])ue/g, 'ü');
    return NOUN.test(u) ? u[0].toUpperCase() + u.slice(1) : u;
  });
  return words.replace(/(^|[.!?]\s+)(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(/\bnorwegischen See\b/g, 'Norwegischen See').replace(/\bhpa\b/gi, 'hPa');
}
