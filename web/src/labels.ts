// Station labels: what they say and where they fit.
import type { Mode } from './bands';

export type Kind = 'bookmark' | 'radio' | 'repeater' | 'beacon' | 'program' | 'block' | 'channel';
export interface Marker { freq: number; label: string; mode: Mode; kind: Kind; note: string; /** Being received now. */ lit: boolean }

/** Licence-free channels; the numbers are printed on the radios. */
const CB = [965, 975, 985, 1005, 1015, 1025, 1035, 1055, 1065, 1075, 1085, 1105, 1115, 1125, 1135, 1155, 1165, 1175, 1185, 1205, 1215, 1225, 1255, 1235, 1245, 1265, 1275, 1285, 1295, 1305, 1315, 1325, 1335, 1345, 1355, 1365, 1375, 1385, 1395, 1405];
export const CHANNELS: { freq: number; label: string }[] = [
  ...CB.map((k, i) => ({ freq: 26e6 + k * 1e3, label: `CB ${i + 1}` })),
  // Germany and the Czech Republic only
  ...Array.from({ length: 40 }, (_, i) => ({ freq: 26.565e6 + i * 10e3, label: `CB ${i + 41}` })),
  ...[25, 37.5, 50, 87.5, 100, 112.5].map((k, i) => ({ freq: 149e6 + k * 1e3, label: `Freenet ${i + 1}` })),
  ...Array.from({ length: 16 }, (_, i) => ({ freq: 446.00625e6 + i * 12.5e3, label: `PMR ${i + 1}` })),
];

/** Labels on a line of `width` pixels, in `rows` rows; those without room only get a tick. */
export interface Placed { m: Marker; x: number; from: number; to: number; row: number }
export function place(list: Marker[], x: (f: number) => number, width: number, measure: (s: string) => number, rows = 2): Placed[] {
  const taken: [number, number][][] = Array.from({ length: rows }, () => []), out: Placed[] = [], ticks: number[] = [];
  for (const m of list) {
    const at = x(m.freq);
    if (at < 0 || at > width) continue;
    const wide = Math.min(measure(m.label), 130) + 10, from = Math.max(0, Math.min(width - wide, at - wide / 2)), to = from + wide;
    const row = taken.findIndex((r) => r.every(([a, b]) => to + 3 < a || from - 3 > b));
    if (row >= 0) taken[row].push([from, to]);
    // Several entries on one frequency need only one tick.
    else if (ticks.some((t) => Math.abs(t - at) < 3)) continue;
    ticks.push(at);
    out.push({ m, x: at, from, to, row });
  }
  return out;
}
