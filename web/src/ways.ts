// Which parts of the ways through a LoRa network are drawn.
import type { Flow } from './network';

/** So many stations show their way at first, and only if it was taken at least so often. */
const SHOWN = 40, OFTEN = 3;
/** Next station with a known place on a way; -1 is this station. `gap`: others without a place lie between. */
export interface Leg { from: number; to: number; gap: boolean }
export function legs(from: number, way: (number | null)[]): Leg[] {
  const out: Leg[] = [];
  let gap = false;
  for (const n of [...way, -1]) if (n === null) gap = true; else { if (n !== from) out.push({ from, to: n, gap }); from = n; gap = false; }
  return out;
}
/** The stations shown at first. Their list is sorted so that the next station of a way always comes before. */
export const main = (v: Flow[]) => v.slice(0, SHOWN).filter((s) => s.ways[0].count >= OFTEN);
