export type Layer = 'color' | 'clouds';
export interface SatPass { recording: number; name: string; time: number; layers: Partial<Record<Layer, [[number, number], [number, number]]>> }

/** The pictures of one day up to a moment, the oldest first, so that the newest lies on top. */
export function dayOf(passes: SatPass[], layer: Layer, until: number | null): SatPass[] {
  const v = passes.filter((p) => p.layers[layer] && (until === null || p.time <= until)), end = until ?? Math.max(...v.map((p) => p.time));
  return v.filter((p) => end - p.time < 86400e3).sort((a, b) => a.time - b.time);
}
