// A spoken CQ call as a wrongly tuned SSB receiver lets it sound: every tone moved by the same number of hertz, or the
// whole spectrum mirrored by the wrong sideband.
export const RATE = 8000, SIZE = 65536;
/** Fourier transform in place; the length is a power of two. */
export function fft(re: Float64Array, im: Float64Array, back = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len *= 2) {
    const h = len / 2, a = ((back ? 2 : -2) * Math.PI) / len, c = Array.from({ length: h }, (_, k) => Math.cos(a * k)), s = Array.from({ length: h }, (_, k) => Math.sin(a * k));
    for (let i = 0; i < n; i += len) for (let k = 0; k < h; k++) {
      const p = i + k, q = p + h, x = re[q] * c[k] - im[q] * s[k], y = re[q] * s[k] + im[q] * c[k];
      re[q] = re[p] - x; im[q] = im[p] - y; re[p] += x; im[p] += y;
    }
  }
}
export interface Spectrum { re: Float64Array; im: Float64Array }
export function spectrum(sound: ArrayLike<number>): Spectrum { const re = new Float64Array(SIZE), im = new Float64Array(SIZE); for (let i = 0; i < Math.min(SIZE, sound.length); i++) re[i] = sound[i]; fft(re, im); return { re, im }; }
/** What comes out of the loudspeaker, for a filter from 100 to 3000 Hz. */
export function received(s: Spectrum, off: number, mirrored: boolean): Float32Array {
  const bin = (f: number) => Math.round((f / RATE) * SIZE), re = new Float64Array(SIZE), im = new Float64Array(SIZE), low = bin(100), high = bin(3000), move = bin(off);
  for (let k = low; k <= high; k++) {
    const from = mirrored ? high + move - k : k - move;
    if (from <= 0 || from > high) continue;
    // Twice, because only the positive half is kept; the real part of the result is the sound.
    re[k] = 2 * s.re[from]; im[k] = (mirrored ? -2 : 2) * s.im[from];
  }
  fft(re, im, true);
  return Float32Array.from(re, (v) => v / SIZE);
}
/** The samples of a WAV file with 16 bits and one channel. */
export function samples(file: ArrayBuffer): Float32Array {
  const d = new DataView(file); let at = 12;
  while (at + 8 < d.byteLength && d.getUint32(at) !== 0x64617461) at += 8 + d.getUint32(at + 4, true);
  return Float32Array.from({ length: Math.min(d.getUint32(at + 4, true), d.byteLength - at - 8) >> 1 }, (_, i) => d.getInt16(at + 8 + 2 * i, true) / 32768);
}
