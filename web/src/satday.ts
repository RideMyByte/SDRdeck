export type Layer = 'color' | 'clouds';
export interface SatPass { recording: number; name: string; time: number; layers: Partial<Record<Layer, [[number, number], [number, number]]>> }

/** The newest picture up to a moment. Only one, because clouds of different hours do not belong together. In the past, a picture of another day says nothing. */
export function newest(passes: SatPass[], layer: Layer, until: number | null): SatPass | null {
  const v = passes.filter((p) => p.layers[layer] && (until === null || (p.time <= until && until - p.time < 86400e3)));
  return v.length ? v.reduce((a, b) => (b.time > a.time ? b : a)) : null;
}
