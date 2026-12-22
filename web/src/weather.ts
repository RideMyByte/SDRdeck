// Reads the sea weather forecasts that the German weather service sends as text. Reception damages single characters,
// so every value has to make sense by itself; what does not is left out instead of guessed.

export interface Step { time: number; /** Direction the wind comes from, in degrees. */ from: number | null; wind: string | null; /** Beaufort. */ force: [number, number] | null; gusts: [number, number] | null; /** Metres. */ wave: number | null; line: string }
export interface Area { name: string; lat: number; lon: number; water: number | null; steps: Step[] }

const HOUR = 3600e3, DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const AREA = /^\s*(.+?)\s*\(\s*(\d{1,2}\.\d)\s*([NS])\s+(\d{1,3}\.\d)\s*([EW])\s*\)(.*)$/;
const ROW = /^\s*[A-Z?]{1,4}\s*(\d{0,2})\s*\.\s*(00|06|12|18)Z\S?\s*(.*)$/;

/** The day of the month closest to the time of reception. */
function moment(day: number, hour: number, near: number): number | null {
  if (day < 1 || day > 31) return null;
  const d = new Date(near), all = [-1, 0, 1].map((m) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m, day, hour)).filter((t) => new Date(t).getUTCDate() === day);
  return all.sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0] ?? null;
}
function range(s: string): [number, number] | null {
  const m = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2] ?? m[1]);
  return a <= b && b <= 12 && b - a <= 2 ? [a, b] : null;
}
function bearing(s: string): number | null {
  const v = s.split('-').map((d) => DIRECTIONS.indexOf(d) * 45);
  if (v.length > 2 || v.some((d) => d < 0)) return null;
  if (v.length === 1) return v[0];
  const turn = ((v[1] - v[0] + 540) % 360) - 180;
  return Math.abs(turn) <= 90 ? (v[0] + turn / 2 + 360) % 360 : null;
}
function row(rest: string): Omit<Step, 'time' | 'line'> {
  // Filling characters arrive as "#", "_" or "H"; no direction contains an H.
  let t = rest.replace(/[#_?H]/g, ' ');
  const w = /(?<!\S)(\d{1,2}(?:\.\d)?)\s*M\b/.exec(t), high = w ? Number(w[1]) : NaN;
  if (w) t = t.slice(0, w.index);
  const parts = t.trim().split(/\s+/).filter(Boolean), wind = parts.length && /[A-Z]/.test(parts[0]) ? parts.shift()! : null, from = wind ? bearing(wind) : null;
  const force = parts.length ? range(parts[0]) : null, second = parts.length > 1 ? range(parts[1]) : null;
  // Waves are given in steps of half a metre.
  return { from, wind: from === null ? null : wind, force, gusts: force && second && second[1] > force[1] ? second : null, wave: high <= 20 && (high * 2) % 1 === 0 ? high : null };
}
/** Areas with their forecast steps; none if the text is something else. `near` is when it was received. */
export function forecast(text: string, near: number): Area[] {
  const out: Area[] = [], lost: number[][] = []; // unreadable lines before every step
  let bad = 0;
  for (const l of text.toUpperCase().split('\n')) {
    const a = AREA.exec(l), r = a ? null : ROW.exec(l);
    if (a) {
      const water = /T\W{0,3}(\d{1,2})\s*[A-Z]?\s*$/.exec(a[6]);
      out.push({ name: a[1], lat: Number(a[2]) * (a[3] === 'S' ? -1 : 1), lon: Number(a[4]) * (a[5] === 'W' ? -1 : 1), water: water ? Number(water[1]) : null, steps: [] });
      lost.push([]);
      bad = 0;
    } else if (r && out.length) {
      out.at(-1)!.steps.push({ time: moment(Number(r[1]), Number(r[2]), near) ?? NaN, ...row(r[3]), line: l.trim() });
      lost.at(-1)!.push(bad);
      bad = 0;
    } else if (l.trim()) bad++;
  }
  for (const [n, a] of out.entries()) {
    // Steps follow each other every twelve hours; a damaged day is clear from its neighbours.
    const known = a.steps.findIndex((s, i) => [i - 1, i + 1].some((k) => a.steps[k] && Math.abs(a.steps[k].time - s.time) === 12 * HOUR));
    if (known >= 0) a.steps.forEach((s, i) => { if (Number.isNaN(s.time)) s.time = a.steps[known].time + (i - known) * 12 * HOUR; });
    // Back in time, or further ahead than unreadable lines explain: the heading of the next area got lost, and the rest belongs to that one.
    // A single step out of line only has a damaged day.
    const kept: Step[] = [];
    let missing = 0;
    for (const [i, s] of a.steps.entries()) {
      missing += lost[n][i];
      const last = kept.at(-1), ahead = last ? (s.time - last.time) / HOUR : 12;
      if (ahead > 0 && ahead / 12 - 1 <= missing) { kept.push(s); missing = 0; continue; }
      const next = a.steps[i + 1];
      if (!next || !last || next.time <= last.time || (next.time - s.time) / HOUR === 12 || (next.time - s.time) / HOUR === 6) break;
      missing++;
    }
    a.steps = kept.filter((s) => !Number.isNaN(s.time));
  }
  return out.filter((a) => a.steps.length);
}

/** Names by position, because the received name is often damaged. */
const SEAS: [number, number, string, string][] = [
  [55.1, 12.7, 'Western Baltic, north-east', 'Westliche Ostsee, Nordost'], [54.8, 15.5, 'Southern Baltic, south', 'Südliche Ostsee, Süd'], [55.1, 14, 'Southern Baltic, west', 'Südliche Ostsee, West'],
  [55.7, 16, 'Southern Baltic, north-east', 'Südliche Ostsee, Nordost'], [55.5, 19, 'South-eastern Baltic', 'Südöstliche Ostsee'], [57.5, 19.7, 'Central Baltic', 'Zentrale Ostsee'], [59.2, 20.8, 'Northern Baltic', 'Nördliche Ostsee'],
  [57.9, 23.3, 'Gulf of Riga', 'Rigaischer Meerbusen'], [60.1, 26.1, 'Gulf of Finland', 'Finnischer Meerbusen'], [59.7, 21, 'Sea of Åland, south', 'Ålandsee, Süd'], [61.9, 19.8, 'Sea of Bothnia', 'Bottensee'],
  [55.5, 6, 'German Bight, north', 'Deutsche Bucht, Nord'], [56.4, 5.7, 'German Bight, west', 'Deutsche Bucht, West'], [54, 7.2, 'East Frisian coast', 'Ostfriesische Küste'], [58.3, 9.8, 'Skagerrak', 'Skagerrak'], [57, 11.4, 'Kattegat', 'Kattegat'],
  [54.6, 10.5, 'Bay of Kiel', 'Kieler Bucht'], [54.2, 11.4, 'Bay of Mecklenburg', 'Mecklenburger Bucht'], [54.7, 12.8, 'West of Rügen', 'Westlich Rügen'], [54.3, 14, 'Bodden waters, east', 'Boddengewässer Ost'], [63.6, 21.1, 'The Quark', 'Quark'], [65.1, 23.4, 'Bay of Bothnia', 'Bottenwiek'],
  [54, -13.9, 'West of Ireland', 'Westlich von Irland'], [53.5, -5.3, 'Isle of Man, south', 'Isle of Man, Süd'],
];
export function seaName(a: Pick<Area, 'name' | 'lat' | 'lon'>, lang: 'en' | 'de') {
  const s = SEAS.find((s) => Math.abs(s[0] - a.lat) < 0.05 && Math.abs(s[1] - a.lon) < 0.05);
  return s ? s[lang === 'de' ? 3 : 2] : a.name.toLowerCase().replace(/(^|[\s.\-])(\p{L})/gu, (_, b, c) => b + c.toUpperCase());
}
/** The step with the strongest wind, gusts included. */
export function strongest(areas: Area[]): { area: Area; step: Step; force: number } | null {
  let best: { area: Area; step: Step; force: number } | null = null;
  for (const area of areas) for (const step of area.steps) {
    const force = Math.max(step.force?.[1] ?? -1, step.gusts?.[1] ?? -1);
    if (force >= 0 && (!best || force > best.force)) best = { area, step, force };
  }
  return best;
}
/** Other reports: a heading of its own line or before a colon, and the text that belongs to it. */
export function sections(text: string): { head: string | null; body: string }[] {
  const out: { head: string | null; body: string }[] = [];
  for (const raw of text.split('\n')) {
    const l = raw.trim(), m = /^([^:]{3,60}):\s*(.*)$/.exec(l);
    if (!l) continue;
    const title = m && !/\d{2}$/.test(m[1]) ? m : null;
    if (title) out.push({ head: title[1], body: title[2] });
    else if (out.length) out.at(-1)!.body = `${out.at(-1)!.body} ${l}`.trim();
    else out.push({ head: null, body: l });
  }
  return out;
}
/** A long report arrives in pieces. Newest first in, newest first out; the pieces of a report follow within minutes. */
export function pieces<T extends { time: number; decoder: string; freq: number | null }>(list: T[], gap = 4 * 60e3): T[][] {
  const out: T[][] = [];
  for (const e of list) {
    const open = out.find((g) => g.at(-1)!.decoder === e.decoder && g.at(-1)!.freq === e.freq && g.at(-1)!.time - e.time <= gap);
    if (open && e.decoder.startsWith('dwd')) open.push(e); else out.push([e]);
  }
  return out;
}
