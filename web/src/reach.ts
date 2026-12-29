// How far a frequency reaches right now: ground wave, dead zone and sky wave from measured values of the ionosphere,
// and the radio horizon above short wave. An estimate for the middle of the day's weather, not a promise.
// Path factor: ITU-R P.1240. Absorption by daylight: the classic formula of Lucas and Haydon. Height: Shimazaki.
export interface Sonde { name: string; km: number; muf: number; fof2: number; foes: number | null; time: string }
export interface Propagation { time: number; sun: Record<string, string>; sondes: Sonde[] }
/** Critical frequency and highest frequency for 3000 km in MHz; `at` is null if nothing was measured. */
export interface Air { fof2: number; muf: number; foes: number; at: number | null; names: string[]; flux: number; spots: number; k: number; xray: string }
export type State = 'open' | 'maybe' | 'near' | 'damped' | 'closed';
/** Kilometres. `skip` is where the sky wave comes down first, `far` where one hop ends or daylight has swallowed it. */
export interface Reach { state: State; ground: number; skip: number | null; far: number | null; /** Several hops are possible. */ on: boolean; es: boolean }

export const HOP = 3500, OLD = 3 * 3600e3;
const R = 6371, rad = Math.PI / 180;
/** The times of the ionosondes are UTC without saying so. */
export const sondeTime = (s: string) => Date.parse(/Z|[+]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);

/** Cosine of the angle between the sun and straight up. */
export function sunAt(t: number, lat: number, lon: number): number {
  const d = new Date(t), day = (t - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400e3, dec = -23.44 * Math.cos((2 * Math.PI * (day + 10)) / 365.25) * rad;
  const b = (2 * Math.PI * (day - 81)) / 364, eq = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b), hour = ((t / 3600e3) % 24) + lon / 15 + eq / 60;
  return Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos((hour - 12) * 15 * rad);
}
export function airOf(p: Propagation | null, now: number, sun: number): Air {
  const n = (k: string, other: number) => { const v = parseFloat(p?.sun[k] ?? ''); return Number.isFinite(v) ? v : other; };
  const flux = n('solarflux', 100), sky = { flux, spots: n('sunspots', 60), k: n('kindex', 2), xray: p?.sun.xray ?? '' };
  const fresh = (p?.sondes ?? []).filter((s) => s.fof2 > 0 && s.muf > s.fof2 && now - sondeTime(s.time) < OLD);
  if (!fresh.length) {
    const fof2 = 2.5 + 0.015 * Math.max(0, flux - 70) + (4 + 0.04 * Math.max(0, flux - 70)) * Math.sqrt(Math.max(0, sun));
    return { ...sky, fof2, muf: 3.3 * fof2, foes: 0, at: null, names: [] };
  }
  const w = fresh.map((s) => 1 / (s.km + 150) ** 2), all = w.reduce((a, b) => a + b, 0), mean = (f: (s: Sonde) => number) => fresh.reduce((a, s, i) => a + f(s) * w[i], 0) / all;
  return { ...sky, fof2: mean((s) => s.fof2), muf: mean((s) => s.muf), foes: Math.max(...fresh.map((s) => s.foes ?? 0)), at: Math.max(...fresh.map((s) => sondeTime(s.time))), names: fresh.map((s) => s.name.split(',')[0]) };
}

/** The magnetic field of the earth splits the wave in two; one half comes back from a little higher frequencies. */
const SPLIT = 0.65;
const share = (km: number) => { const z = 1 - (2 * Math.min(km, 4000)) / 4000; return 0.74 + z * (-0.591 + z * (-0.424 + z * (-0.09 + z * (0.088 + z * (0.181 + z * 0.096))))); };
/** Highest frequency in MHz that still comes back at this distance with one hop. */
export const mufAt = (a: Air, km: number) => a.fof2 + ((a.muf - a.fof2) * share(km)) / share(3000) + SPLIT * (1 - Math.min(km, 4000) / 4000);
/** Loss in dB of one hop in the lower ionosphere, which only daylight makes. */
export function loss(a: Air, mhz: number, km: number, sun: number): number {
  const zenith = Math.acos(Math.max(-1, Math.min(1, sun))), high = Math.max(200, Math.min(450, 1490 / (a.muf / a.fof2) - 176));
  const half = km / 2 / R, up = Math.atan2(Math.cos(half) - R / (R + high), Math.sin(half)), slant = Math.asin((R * Math.cos(up)) / (R + 100));
  const light = (1 + 0.0037 * a.spots) * Math.max(0, Math.cos(0.881 * zenith)) ** 1.3 * (zenith > 102 * rad ? 0 : 1);
  return (677.2 * light) / Math.cos(slant) / ((mhz + 1.4) ** 1.98 + 10.2);
}
/** More loss than this in dB drowns ordinary stations; the lower the frequency, the stronger the noise. */
const most = (mhz: number) => 32 + 20 * Math.log10(mhz / 7);
const GROUND: [number, number][] = [[0.01, 3000], [0.06, 1800], [0.15, 1000], [0.3, 600], [1, 200], [1.8, 129], [3, 100], [30, 30]];
export function ground(mhz: number): number {
  const i = Math.max(1, Math.min(GROUND.length - 1, GROUND.findIndex((g) => g[0] >= mhz))), [a, b] = [GROUND[i - 1], GROUND[i]], t = Math.max(0, Math.min(1, Math.log(mhz / a[0]) / Math.log(b[0] / a[0])));
  return a[1] * (b[1] / a[1]) ** t;
}
/** For short wave and below. */
export function reach(a: Air, mhz: number, sun: number): Reach {
  const g = ground(mhz), es = a.foes * 5 >= mhz && mhz > mufAt(a, HOP);
  const none = (state: State): Reach => ({ state, ground: g, skip: null, far: null, on: false, es });
  // Long waves run along the ground; the model of the sky wave does not hold there.
  if (mhz < 0.3) return none('near');
  if (mhz > mufAt(a, HOP)) return none(mhz <= mufAt(a, HOP) * 1.1 ? 'maybe' : 'closed');
  let skip = 0, far = 0;
  while (mufAt(a, skip) < mhz && skip < HOP) skip += 10;
  for (let d = skip; d <= HOP; d += 25) if (loss(a, mhz, d, sun) <= most(mhz)) far = d; else break;
  if (far <= Math.max(skip, g)) return none('damped');
  return { state: mhz > 0.85 * mufAt(a, HOP) ? 'maybe' : 'open', ground: g, skip, far, on: far >= HOP - 25 && loss(a, mhz, HOP, sun) < most(mhz) / 2, es };
}
export type Fit = 'good' | 'maybe' | 'ground' | 'dead' | 'damped' | 'closed';
/** Whether a place at this distance can be heard on a frequency. The sun counts where the wave turns round. */
export function fits(a: Air, mhz: number, km: number, sun: number): Fit {
  if (km <= ground(mhz)) return 'ground';
  const hops = Math.ceil(km / HOP), d = km / hops, m = mufAt(a, d);
  if (mhz > m) return mhz <= m * 1.1 ? 'maybe' : mhz <= mufAt(a, HOP) ? 'dead' : 'closed';
  const l = hops * loss(a, mhz, d, sun);
  return l > most(mhz) ? 'damped' : hops > 1 || l > most(mhz) * 0.7 || mhz > 0.9 * m ? 'maybe' : 'good';
}
/** Lowest and highest useful frequency for a distance and the one to try first, in MHz. */
export function window_(a: Air, km: number, sun: number): { low: number; high: number; best: number } | null {
  const hops = Math.ceil(km / HOP), d = km / hops, high = Math.min(30, mufAt(a, d));
  let low = 1.5;
  while (low < high && hops * loss(a, low, d, sun) > most(low)) low += 0.1;
  return low >= high ? null : { low, high, best: Math.max(low, 0.85 * high) };
}
/** Radio horizon in km between two heights in metres. */
export const horizon = (a: number, b: number) => 4.12 * (Math.sqrt(a) + Math.sqrt(b));

/** The place at a distance and a direction in degrees. Ends before the pole, which no flat map can show. */
export function go(lat: number, lon: number, km: number, dir: number): [number, number] {
  let at: [number, number] = [lat, lon];
  for (let d = Math.min(km, 100); ; d = Math.min(km, d + 100)) {
    const c = d / R, p = lat * rad, b = dir * rad, q = Math.asin(Math.sin(p) * Math.cos(c) + Math.cos(p) * Math.sin(c) * Math.cos(b)), l = Math.atan2(Math.sin(b) * Math.sin(c) * Math.cos(p), Math.cos(c) - Math.sin(p) * Math.sin(q));
    if (Math.abs(q / rad) > 84) return at;
    at = [q / rad, lon + l / rad];
    if (d >= km) return at;
  }
}
export const ring = (lat: number, lon: number, km: number) => Array.from({ length: 120 }, (_, i) => go(lat, lon, km, i * 3));
export function far(a: [number, number], b: [number, number]): number {
  const [p, q] = [a[0] * rad, b[0] * rad], s = Math.sin((q - p) / 2) ** 2 + Math.cos(p) * Math.cos(q) * Math.sin(((b[1] - a[1]) * rad) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
/** The point half way, where the wave turns round. */
export function middle(a: [number, number], b: [number, number]): [number, number] {
  const v = (x: [number, number]) => [Math.cos(x[0] * rad) * Math.cos(x[1] * rad), Math.cos(x[0] * rad) * Math.sin(x[1] * rad), Math.sin(x[0] * rad)], [p, q] = [v(a), v(b)], m = p.map((x, i) => x + q[i]);
  return [Math.atan2(m[2], Math.hypot(m[0], m[1])) / rad, Math.atan2(m[1], m[0]) / rad];
}
