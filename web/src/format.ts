import { serverNow } from './clock';
import { lang, tr } from './i18n';

const num = (v: number, digits: number) => v.toLocaleString(lang.value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
/** Frequency with a sensible unit, without needless zeros. */
export function freqText(hz: number) {
  const [v, u, max] = hz < 1e6 ? [hz / 1e3, 'kHz', 3] : [hz / 1e6, 'MHz', 6];
  return `${v.toLocaleString(lang.value, { minimumFractionDigits: hz < 1e6 ? 0 : 1, maximumFractionDigits: max, useGrouping: false })} ${u}`;
}
/** Nine or ten digits grouped as MHz.kHz.Hz. */
export const digits = (hz: number) => Math.max(0, Math.round(hz)).toString().padStart(10, '0');
/** Accepts "145.5", "145,500", "7074k", "7074 kHz", "14.074.500". Plain numbers are MHz, large ones kHz or Hz. */
export function parseFreq(s: string): number | null {
  let t = s.trim().toLowerCase().replace(/\s+/g, '');
  const unit = /(mhz|khz|hz|m|k|g|ghz)$/.exec(t)?.[0] ?? '';
  t = t.slice(0, t.length - unit.length).replace(/,/g, '.');
  if (!/^[0-9.]+$/.test(t)) return null;
  const parts = t.split('.');
  if (parts.length > 2) {
    // 14.074.500 is a full value in Hz.
    if (!parts.slice(1).every((p) => p.length === 3)) return null;
    return Number(parts.join(''));
  }
  const v = Number(t);
  if (!Number.isFinite(v)) return null;
  const k: Record<string, number> = { hz: 1, k: 1e3, khz: 1e3, m: 1e6, mhz: 1e6, g: 1e9, ghz: 1e9 };
  return Math.round(v * (unit ? k[unit] : v < 6000 ? 1e6 : v < 1e6 ? 1e3 : 1));
}
export function ago(ms: number, now = serverNow()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return new Date(ms).toLocaleDateString(lang.value);
}
/** Age in words that also fit for days. */
export function since(ms: number, now = serverNow()) {
  const h = Math.max(0, now - ms) / 3600e3;
  return h < 24 ? ago(ms, now) : h < 48 ? `${Math.floor(h)} h` : `${Math.floor(h / 24)} ${tr('dayMany')}`;
}
export const sizeText = (n: number) => (n >= 1e9 ? `${num(n / 1e9, 1)} GB` : n >= 1e6 ? `${num(n / 1e6, n < 1e7 ? 1 : 0)} MB` : `${num(Math.max(1, n / 1e3), 0)} kB`);
/** The middle and half the width of what somebody typed as a frequency: "145.5" means everything that begins like that. */
export function searched(s: string): { near: number; width: number } | null {
  const f = parseFreq(s);
  if (f === null || !/\d/.test(s)) return null;
  const n = s.trim().replace(/,/g, '.').replace(/[a-z\s]+$/i, ''), step = n.split('.').length > 2 ? 0 : (f / Number(n)) * 10 ** -(n.split('.')[1]?.length ?? 0);
  return { near: Math.round(f + step / 2), width: Math.min(1e6, Math.round(step / 2) + 1500) };
}
export const POINTS = { de: ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'], en: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] };
export const compass = (degrees: number) => POINTS[lang.value][Math.round(degrees / 45) % 8];
export const clock = (ms: number) => new Date(ms).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function km(a: [number, number], b: [number, number]) {
  const r = Math.PI / 180;
  const h = Math.sin(((b[0] - a[0]) * r) / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(((b[1] - a[1]) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
export const kmText = (v: number) => `${num(v, v < 10 ? 1 : 0)} km`;

/** A complete WAV file, 16 bit. */
export function wav(parts: Int16Array[], channels: number, rate: number): Blob {
  const n = parts.reduce((s, p) => s + p.length, 0) * 2, h = new DataView(new ArrayBuffer(44));
  const text = (at: number, s: string) => [...s].forEach((c, i) => h.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); h.setUint32(4, 36 + n, true); text(8, 'WAVEfmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, channels, true);
  h.setUint32(24, rate, true); h.setUint32(28, rate * channels * 2, true); h.setUint16(32, channels * 2, true); h.setUint16(34, 16, true); text(36, 'data'); h.setUint32(40, n, true);
  return new Blob([h, ...(parts as Int16Array<ArrayBuffer>[])], { type: 'audio/wav' });
}

/** What can be expected of a satellite picture at this strength in dB. */
export const strength = (db: number): 'none' | 'weak' | 'good' => (db < 2 ? 'none' : db < 5 ? 'weak' : 'good');
/** A few round numbers from 0 to the top of an axis. */
export const steps = (high: number) => { const s = high <= 10 ? 5 : 10; return Array.from({ length: Math.floor(high / s) + 1 }, (_, i) => i * s); };

const LOST_MS = 10 * 60_000;
/** What a weather balloon is doing. The top only counts as the end of the climb when it fell clearly below it. */
export const phase = (s: { last: number; alt: number | null; top: number; climb: number | null }, now: number) => (now - s.last > LOST_MS ? 'gone' : (s.climb ?? 0) < -1 || s.top - (s.alt ?? 0) > 300 ? 'down' : 'up');
/** A list with one entry at another place. */
export function moved<T>(list: T[], from: number, to: number): T[] {
  const v = [...list], [x] = v.splice(from, 1);
  v.splice(to, 0, x);
  return v;
}
/** The beginning of a text in one line. */
export function brief(text: string, max = 110): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, '')} …`;
}
/** The text without the network and the name, where both stand beside it already. */
export function without(name: string | null, text: string): string {
  if (!name) return text;
  const t = text.replace(/^(Meshtastic|MeshCore|MeshCom)\s+/, ''), s = t.startsWith(name) ? t.slice(name.length) : t.replace(`${name}:`, '');
  return s.replace(/^[\s:,>-]+/, '').replace(/\s+/g, ' ');
}
/** Neighbours in a list with the same sender and kind belong together. */
export function inARow<T extends { source: string | null; category: string; decoder: string; data?: any }>(list: T[]): T[][] {
  const out: T[][] = [];
  for (const e of list) {
    const o = out.at(-1), l = o?.[0];
    // What people write stays separate.
    if (l && e.source && l.source === e.source && l.category === e.category && l.decoder === e.decoder && !e.data?.message && !l.data?.message) o!.push(e); else out.push([e]);
  }
  return out;
}
/** The same for the whole spectrum: large units, so that ranges stay short. */
export function wideFreq(hz: number) {
  const [v, u] = hz < 1e6 ? [hz / 1e3, 'kHz'] : hz < 3e9 ? [hz / 1e6, 'MHz'] : hz < 1e12 ? [hz / 1e9, 'GHz'] : [hz / 1e12, 'THz'];
  return `${v.toLocaleString(lang.value, { maximumFractionDigits: 6, useGrouping: false })} ${u}`;
}
/** "7 – 7.2 MHz": the unit once if it is the same. */
export function freqRange(a: number, b: number) {
  const x = wideFreq(a), y = wideFreq(b), u = x.slice(x.indexOf(' '));
  return `${y.endsWith(u) ? x.slice(0, -u.length) : x} – ${y}`;
}
/** Length in metres with a fitting unit. */
export function waveText(m: number) {
  const [v, u] = m >= 1000 ? [m / 1000, 'km'] : m >= 1 ? [m, 'm'] : m >= 0.01 ? [m * 100, 'cm'] : [m * 1000, 'mm'];
  return `${v.toLocaleString(lang.value, { maximumSignificantDigits: 3 })} ${u}`;
}
