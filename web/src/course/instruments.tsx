// The instruments the questions talk about, fed by what the receiver hears right now. Without it they show an example.
import { useEffect, useRef, useState } from 'preact/hooks';
import { edge, hear, meter, playing, recording, sounds, wave } from '../state';
import { smeter, period } from './measure';
import { Spots, type Where } from './spots';
import { de, Face, Plot, si } from './widgets';

export type Kind = 'meter' | 'scope' | 'spectrum';
/** Which instruments the text of a question is about. */
export const about = (t: string): Kind[] => [...(/S-Meter|S-Stufe|Anzeigeinstrument/.test(t) ? ['meter' as const] : []), ...(/Oszillogramm|Oszilloskop/.test(t) ? ['scope' as const] : []), ...(/Amplitudenspektrum|Frequenzspektrum/.test(t) ? ['spectrum' as const] : [])];
const RATE = 48000, N = 8192;
/** Two tones, so that the example differs in both pictures. */
const example = (t: number) => { const v = new Float32Array(N); for (let i = 0; i < N; i++) { const x = t + i / RATE; v[i] = 0.5 * Math.sin(2 * Math.PI * 500 * x) + 0.18 * Math.sin(2 * Math.PI * 1500 * x); } return v; };

function Meter({ live }: { live: boolean }) {
  const [, tick] = useState(0), low = useRef(0);
  useEffect(() => { if (live) return; const t = setInterval(() => tick((n) => n + 1), 200); return () => clearInterval(t); }, [live]);
  const m = live ? meter.value : null;
  if (m) low.current = Math.min(low.current, m.level);
  const s = m ? smeter(m.level, m.noise ?? low.current) : 7 + 1.6 * Math.sin(performance.now() / 1500), whole = Math.min(9, Math.max(1, Math.round(s)));
  const say = s > 9.05 ? `S9 + ${Math.round((s - 9) * 10)} dB` : `S${whole}`;
  return <figure><figcaption>S-Meter</figcaption><Face s={s} label={`Zeiger auf ${say}`} />
    <p class="sum"><b>{say}</b>{m && ` · Pegel ${m.level.toFixed(0)} dB`}</p>
    <p class="muted"><small>Eine S-Stufe sind 6 dB. {m ? 'Dieser Empfänger ist nicht geeicht: Sein Rauschen gilt hier als S3.' : ''}</small></p></figure>;
}
const DIVS = [0.2, 0.5, 1, 2, 5];
function Oscilloscope({ live }: { live: boolean }) {
  const [div, setDiv] = useState(0.5), [held, hold] = useState<Float32Array | null>(null), [told, tell] = useState(false), now = useRef<Float32Array>(new Float32Array(N));
  const span = Math.round((div / 1000) * 10 * RATE), p = held ? period(held, RATE) : null;
  return <figure><figcaption>Oszilloskop: der Ton aus dem Lautsprecher</figcaption>
    <Plot moving={!held} height={170} label="Oszillogramm: Spannung nach oben, Zeit nach rechts" draw={(g, w, h, c, t) => {
      if (!held) { if (live) wave(now.current); else now.current = example(t); }
      const v = held ?? now.current;
      g.strokeStyle = c.line; g.lineWidth = 1; g.beginPath();
      for (let i = 0; i <= 10; i++) { g.moveTo((i / 10) * w, 0); g.lineTo((i / 10) * w, h); }
      for (let i = 0; i <= 8; i++) { g.moveTo(0, (i / 8) * h); g.lineTo(w, (i / 8) * h); }
      g.stroke();
      let top = 0; for (const x of v) top = Math.max(top, Math.abs(x));
      // Triggered: the picture begins where the voltage rises through zero.
      let from = 0; if (top > 1e-4) for (let i = 1, armed = false; i < v.length - span; i++) { if (v[i] < -0.1 * top) armed = true; else if (armed && v[i] >= 0) { from = i; break; } }
      g.strokeStyle = c.accent; g.lineWidth = 1.8; g.beginPath();
      for (let i = 0; i <= span; i++) { const x = (i / span) * w, y = h / 2 - (top > 1e-4 ? (v[from + i] ?? 0) / top : 0) * h * 0.375; if (i) g.lineTo(x, y); else g.moveTo(x, y); }
      g.stroke();
    }} />
    <div class="chips" role="group" aria-label="Zeit je Kästchen">{DIVS.map((d) => <button key={d} class="chip" aria-pressed={d === div} onClick={() => setDiv(d)}>{de(d, 1)} ms</button>)}</div>
    <p class="muted"><small>Ein Kästchen nach rechts sind <b>{de(div, 1)} ms</b>.</small></p>
    <p class="chips"><button class="chip" aria-pressed={!!held} onClick={() => { hold(held ? null : now.current.slice()); tell(false); }}>{held ? 'Weiterlaufen lassen' : 'Bild anhalten'}</button>{held && <button class="chip" aria-pressed={told} onClick={() => tell(!told)}>Lösung</button>}</p>
    {held && told && <p class="sum" role="status">{p ? <>Eine Schwingung dauert <b>{si(p, 's')}</b>, also {de(p * 1000 / div, 1)} Kästchen. f = 1 ÷ T = <b>{si(1 / p, 'Hz')}</b></> : 'Hier wiederholt sich nichts gleichmäßig, wie bei Sprache, Musik oder Rauschen. Eine einzelne Frequenz gibt es deshalb nicht.'}</p>}
  </figure>;
}
function Tones({ live }: { live: boolean }) {
  const now = useRef(new Float32Array(N / 2));
  return <figure><figcaption>Amplitudenspektrum desselben Tons</figcaption>
    <Plot moving height={150} label="Amplitudenspektrum: Stärke nach oben, Frequenz nach rechts" draw={(g, w, h, c) => {
      const y0 = h - 18, f1 = 4000;
      g.strokeStyle = c.line; g.fillStyle = c.muted; g.lineWidth = 1; g.beginPath();
      for (let i = 0; i <= 4; i++) { const x = (i / 4) * w; g.moveTo(x, 0); g.lineTo(x, y0); g.textAlign = i === 4 ? 'right' : i ? 'center' : 'left'; g.fillText(`${i} kHz`, x, h - 4); }
      g.moveTo(0, y0); g.lineTo(w, y0); g.stroke(); g.textAlign = 'left';
      const at = live && sounds(now.current) ? (f: number) => now.current[Math.round((f / RATE) * N)] : (f: number) => Math.max(-100, -20 - Math.abs(f - 500) / 1.2, -30 - Math.abs(f - 1500) / 1.2);
      g.strokeStyle = c.live; g.beginPath(); for (let x = 0; x <= w; x++) { const y = y0 - Math.max(0, Math.min(1, (at((x / w) * f1) + 100) / 85)) * (y0 - 4); if (x) g.lineTo(x, y); else g.moveTo(x, y); } g.stroke();
    }} /></figure>;
}

/** What suits a question: a steady tone for the oscilloscope, a strong carrier for the S-meter, else what the text names. */
export const whereFor = (t: string, show: Kind[]): Where => (/SSB/.test(t) ? 'ham40' : /AM-Signal|Fading/.test(t) || show.includes('meter') ? 'broadcast' : 'time');

/** `own`: whoever shows them offers the frequencies. */
export function Instruments({ show, where = 'broadcast', own }: { show: Kind[]; where?: Where; own?: boolean }) {
  const live = playing.value && !!meter.value, free = !!edge.value?.connected && !recording.value;
  return <div class="instruments">
    <p class="muted" role="status"><small>{live ? '● Live vom Empfänger' : 'Beispielsignal, noch nicht vom Empfänger.'}</small></p>
    {!own && <Spots where={where} off={!free} on={live} pick={(p) => hear(p.f, p.m)} most={3} />}
    <div>{show.includes('meter') && <Meter live={live} />}{show.includes('scope') && <Oscilloscope live={live} />}{show.includes('spectrum') && <Tones live={live} />}</div>
  </div>;
}
/** Next to a question: open at once, unless the question brings its own picture. */
export function Shown({ show, picture, text }: { show: Kind[]; picture: boolean; text: string }) {
  const [on, set] = useState(!picture);
  return <div class="shown"><button class="link" aria-expanded={on} onClick={() => set(!on)}>{on ? 'Messgerät ausblenden' : 'Am Empfänger ansehen'}</button>{on && <Instruments show={show} where={whereFor(text, show)} />}</div>;
}
