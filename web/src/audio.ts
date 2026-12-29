// Playback by scheduling short buffers. AudioWorklet and WebCodecs would be simpler, but browsers
// only offer them on HTTPS, and many receivers are reached by plain HTTP at home.
import { OpusDecoder } from 'opus-decoder';
import { wav } from './format';

const RATE = 48000;
const LEAD = 0.2, MAX_LEAD = 0.7; // seconds of buffer after a gap
/** About 35 minutes in mono. */
const MAX_SAMPLES = 100e6;

export class Player {
  private ctx?: AudioContext;
  private gain?: GainNode;
  /** Looks at the sound before the volume, for the instruments of the course. */
  private tap?: AnalyserNode;
  private at = 0;
  private lead = LEAD;
  private opus?: { d: OpusDecoder<any>; channels: number; ready: boolean };
  private last = 0;
  volume = 0.8;
  private tape?: { parts: Int16Array[]; channels: number; samples: number };
  /** Called when the tape is full. */
  onfull?: () => void;

  /** Keep what is heard from now on. Pauses of the squelch are left out. */
  record() {
    this.tape = { parts: [], channels: 0, samples: 0 };
  }
  /** The recording as a file, or null if there was no sound. */
  finish(): Blob | null {
    const t = this.tape;
    this.tape = undefined;
    return t?.samples ? wav(t.parts, t.channels, RATE) : null;
  }
  private keep(d: Float32Array[]) {
    const t = this.tape!, n = d[0].length;
    // The first sound decides about mono or stereo.
    t.channels ||= d.length;
    const o = new Int16Array(n * t.channels);
    for (let i = 0; i < n; i++) for (let c = 0; c < t.channels; c++) {
      const v = d.length > t.channels ? (d[0][i] + d[1][i]) / 2 : d[Math.min(c, d.length - 1)][i];
      o[i * t.channels + c] = Math.max(-1, Math.min(1, v)) * 32767;
    }
    t.parts.push(o);
    t.samples += o.length;
    if (t.samples > MAX_SAMPLES) this.onfull?.();
  }

  /** Must be called from a tap or click, otherwise browsers keep the sound blocked. */
  start() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'playback' });
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
      this.tap = this.ctx.createAnalyser();
      this.tap.fftSize = 8192;
      this.tap.smoothingTimeConstant = 0.6;
      this.tap.connect(this.gain);
    }
    void this.ctx.resume();
    this.setVolume(this.volume);
    this.at = 0;
    this.lead = LEAD;
  }
  stop() {
    void this.ctx?.suspend();
    this.at = 0;
  }
  /** The latest samples, up to 8192 at 48 kHz. */
  wave(to: Float32Array) {
    this.tap?.getFloatTimeDomainData(to as Float32Array<ArrayBuffer>);
  }
  /** Decibels from 0 to 24 kHz in 4096 steps; false while there is nothing to look at. */
  sounds(to: Float32Array): boolean {
    this.tap?.getFloatFrequencyData(to as Float32Array<ArrayBuffer>);
    return !!this.tap && Number.isFinite(to[1]);
  }
  get running() {
    return this.ctx?.state === 'running';
  }
  setVolume(v: number, keep = true) {
    if (keep) this.volume = v;
    // Square law feels even to the ear.
    if (this.gain && this.ctx) this.gain.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.02);
  }
  packet(b: ArrayBuffer) {
    if (!this.running) return;
    const h = new DataView(b);
    const channels = h.getUint8(2), rate = h.getUint32(4, true);
    if (h.getUint8(1) === 1) this.decode(new Uint8Array(b, 8), channels);
    else this.play(this.upsample(new Int16Array(b, 8), channels, rate));
  }
  private decode(p: Uint8Array, channels: number) {
    if (this.opus?.channels !== channels) {
      this.opus?.d.free();
      const o = { d: new OpusDecoder({ channels, sampleRate: RATE }), channels, ready: false };
      this.opus = o;
      void o.d.ready.then(() => (o.ready = true));
    }
    if (!this.opus!.ready) return;
    const r = this.opus!.d.decodeFrame(p);
    if (r.samplesDecoded) this.play(r.channelData);
  }
  /** Linear interpolation that continues across packets, so that there are no clicks at the joints. */
  private upsample(x: Int16Array, channels: number, rate: number): Float32Array[] {
    const n = x.length / channels, k = RATE / rate, out: Float32Array[] = [];
    for (let c = 0; c < channels; c++) {
      const o = new Float32Array(n * k);
      let prev = channels === 1 ? this.last : x[c] / 32768;
      for (let i = 0; i < n; i++) {
        const v = x[i * channels + c] / 32768;
        for (let j = 0; j < k; j++) o[i * k + j] = prev + ((v - prev) * (j + 1)) / k;
        prev = v;
      }
      if (channels === 1) this.last = prev;
      out.push(o);
    }
    return out;
  }
  private play(d: Float32Array[]) {
    if (this.tape) this.keep(d);
    const c = this.ctx!, now = c.currentTime;
    const b = c.createBuffer(d.length, d[0].length, RATE);
    d.forEach((x, i) => b.copyToChannel(x as Float32Array<ArrayBuffer>, i));
    if (this.at < now + 0.01) {
      // A short gap is a late packet, so keep more in reserve. Longer ones come from the squelch.
      if (this.at > now - 0.5) this.lead = Math.min(MAX_LEAD, this.lead * 1.5);
      this.at = now + this.lead;
    }
    // Clock drift and network bursts must not build up delay.
    if (this.at > now + 1.3) return;
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(this.tap!);
    s.start(this.at);
    this.at += b.duration;
  }
}
