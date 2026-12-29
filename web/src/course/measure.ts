// What the instruments of the course calculate.

/** S units from a level that is not calibrated: the noise counts as S3 and 6 dB are one unit; above S9, 1 stands for 10 dB. */
export function smeter(level: number, noise: number): number {
  const s = 3 + (level - noise) / 6;
  return Math.max(1, Math.min(15, s <= 9 ? s : 9 + ((s - 9) * 6) / 10));
}
/** Length of one oscillation in seconds, or null if nothing repeats evenly. */
export function period(v: Float32Array, rate: number): number | null {
  let top = 0; for (const x of v) top = Math.max(top, Math.abs(x));
  if (top < 1e-4) return null;
  const up: number[] = [];
  for (let i = 1, armed = false; i < v.length; i++) {
    if (v[i] < -0.3 * top) armed = true;
    else if (armed && v[i] >= 0 && v[i - 1] < 0) { up.push(i - 1 + v[i - 1] / (v[i - 1] - v[i])); armed = false; }
  }
  if (up.length < 4) return null;
  const mean = (up[up.length - 1] - up[0]) / (up.length - 1);
  return up.slice(1).every((x, i) => Math.abs(x - up[i] - mean) < mean * 0.12) ? mean / rate : null;
}
