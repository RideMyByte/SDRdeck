// What the station has stored for a frequency, how the receiver differs from it, and where to store something else.
import type { Active, DecoderInfo } from './state';

export interface Setting { center?: number; rate?: number; antenna?: string; agc?: boolean; gains?: [string, number][]; options?: [string, string][] }
export interface Rule { name: string; from: number; to: number; tuning: Setting }
export interface Preset { tuning: Setting; rules: { name: string; from: number; to: number }[] }
export type Change = { what: 'antenna' | 'rate' | 'agc' | 'gain' | 'option'; name: string; now: unknown; then: unknown };
export interface Target { key: string; kind: 'channel' | 'decoder' | 'band' | 'rule' | 'own'; name: string; ranges: [number, number][] }

/** Rules narrower than this are channels, see the settings. */
export const CHANNEL = 100e3;

/** What was changed by hand. A preset that says nothing about something agrees with everything. */
export function changes(now: Setting, then: Setting): Change[] {
  const v: Change[] = [];
  if (then.antenna && then.antenna !== now.antenna) v.push({ what: 'antenna', name: '', now: now.antenna, then: then.antenna });
  if (then.rate && then.rate !== now.rate) v.push({ what: 'rate', name: '', now: now.rate, then: then.rate });
  if (then.agc != null && then.agc !== !!now.agc) v.push({ what: 'agc', name: '', now: !!now.agc, then: then.agc });
  for (const [name, g] of then.gains ?? []) {
    const own = now.gains?.find((x) => x[0] === name)?.[1];
    // Automatic gain moves this stage by itself.
    if (own != null && Math.abs(own - g) > 0.5 && !((then.agc ?? now.agc) && name.startsWith('IF'))) v.push({ what: 'gain', name, now: own, then: g });
  }
  for (const [name, o] of then.options ?? []) {
    const own = now.options?.find((x) => x[0] === name)?.[1];
    if (own != null && own !== o) v.push({ what: 'option', name, now: own, then: o });
  }
  return v;
}

/** Where the present settings can be stored. Decoders keep them only on their frequencies inside `low` to `high`:
    an antenna for 145 MHz is no good for the same decoder on short wave. */
export function targets(freq: number, pass: [number, number], low: number, high: number, band: { name: string; from: number; to: number } | undefined, preset: Preset | null, decoders: DecoderInfo[], active: Active[], text: (f: number) => string): Target[] {
  const half = Math.max(Math.abs(pass[0]), Math.abs(pass[1]), 5e3) * 1.5;
  const v: Target[] = [{ key: 'channel', kind: 'channel', name: text(freq), ranges: [[Math.round(freq - half), Math.round(freq + half)]] }];
  for (const d of decoders) {
    if (!d.available || !d.enabled) continue;
    const reach = Math.max(Math.abs(d.input.low), Math.abs(d.input.high), 5e3);
    const hunted = (d.hunt?.ranges ?? []).filter(([a, b]) => a < high && b > low);
    // The dial frequency has to belong to it, or it would be stored for something that is not on the screen.
    const here = active.some((a) => a.decoder === d.id && freq >= Math.min(a.low, a.freq - 5e3) && freq <= Math.max(a.high, a.freq + 5e3)) || hunted.some(([a, b]) => freq >= a && freq <= b);
    if (!here) continue;
    const fixed = d.frequencies.filter((f) => f + d.input.low >= low && f + d.input.high <= high).map((f): [number, number] => [Math.round(f - reach), Math.round(f + reach)]);
    const ranges = [...fixed, ...hunted];
    if (ranges.length) v.push({ key: `d-${d.id}`, kind: 'decoder', name: d.name, ranges });
  }
  const taken = new Set<string>();
  for (const r of preset?.rules ?? []) {
    if (r.to - r.from <= CHANNEL) continue;
    taken.add(`${r.from}-${r.to}`);
    v.push({ key: `r-${r.from}-${r.to}`, kind: 'rule', name: r.name, ranges: [[r.from, r.to]] });
  }
  if (band && !taken.has(`${band.from}-${band.to}`)) v.push({ key: 'band', kind: 'band', name: band.name, ranges: [[band.from, band.to]] });
  v.push({ key: 'own', kind: 'own', name: '', ranges: [] });
  return v;
}

/** The rules with `tuning` for these ranges. A rule for exactly the same range is replaced and keeps its name. */
export function stored(rules: Rule[], ranges: [number, number][], name: string, tuning: Setting): Rule[] {
  const { center: _, ...t } = tuning;
  const same = (r: Rule, [a, b]: [number, number]) => Math.abs(r.from - a) < 1 && Math.abs(r.to - b) < 1;
  const added = ranges.map((x): Rule => ({ name: rules.find((r) => same(r, x))?.name || name, from: x[0], to: x[1], tuning: t }));
  return [...rules.filter((r) => !ranges.some((x) => same(r, x))), ...added].sort((a, b) => a.from - b.from);
}
