import { serverNow } from './clock';
import { Pictures } from './arriving';
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { stepFreq } from './keys';
import { BANDS, isDigital, PASSBAND, snap, usualMode } from './bands';
import { freqText } from './format';
import { lang, tr, type Key } from './i18n';
import { place, type Kind, type Placed } from './labels';
import { markers } from './markers';
import type { Use } from './spectrum';
import { decoders, edge, freq, mode, pass, recording, hear, hearDab, resetView, setBins, showMarkers, setView, dragView, dropView, showSpectrum, span, spectrumListeners, stored, tune, view, type Spectrum } from './state';

const AXIS = 34; // CSS pixels
/** Height of a row of station labels. */
const ROW = 17;
const PAINT: Record<Kind, string> = { bookmark: '#ffd27a', radio: '#8fc7ff', block: '#8fc7ff', program: '#8fc7ff', repeater: '#ffb24a', beacon: '#c4b1ff', channel: '#9fd49a' };

type Stop = [number, number, number, number];
const ramp = (stops: Stop[]) => {
  const c = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const x = i / 255, j = Math.max(1, stops.findIndex((s) => s[0] >= x));
    const a = stops[j - 1], b = stops[j], t = (x - a[0]) / (b[0] - a[0]);
    const m = (k: 1 | 2 | 3) => Math.round(a[k] + (b[k] - a[k]) * t);
    c[i] = (255 << 24) | (m(3) << 16) | (m(2) << 8) | m(1);
  }
  return c;
};
/** All of them get brighter from start to end, so they are equally readable for colour-blind people. */
const PALETTES = {
  standard: ramp([[0, 9, 13, 18], [0.18, 14, 34, 54], [0.42, 20, 98, 112], [0.62, 96, 170, 110], [0.8, 255, 178, 74], [1, 255, 250, 235]]),
  fire: ramp([[0, 4, 4, 10], [0.25, 60, 12, 80], [0.5, 170, 40, 90], [0.72, 240, 110, 40], [0.9, 252, 200, 70], [1, 255, 255, 220]]),
  ice: ramp([[0, 3, 8, 20], [0.3, 14, 50, 120], [0.6, 40, 130, 200], [0.85, 150, 220, 240], [1, 255, 255, 255]]),
  grey: ramp([[0, 8, 8, 8], [1, 255, 255, 255]]),
};
export const palette = stored<keyof typeof PALETTES>('palette', 'standard');
/** Shift of the dark end and of the bright end in dB, on top of the automatic levels. */
export const levels = stored<[number, number]>('levels', [0, 0]);
/** Keep the strongest value of every frequency in the spectrum. */
export const peaks = stored('peaks', false);
/** The parts of the amateur bands, very faint behind the spectrum. */
export const showPlan = stored('bandplan', true);
type Part = { from: number; to: number; use: Use; name: string };
let plan: Part[] = [], planFor = '', planParts: typeof import('./spectrum') | null = null;
/** Red, green and blue of a use; few and quiet, the text says which it is. */
const TINT: Record<Use, string> = { cw: '255,196,110', digi: '96,200,255', voice: '130,220,140', fm: '130,220,140', beacon: '196,177,255', sat: '196,177,255', rptin: '255,150,120', rptout: '255,150,120', atv: '200,200,200', mixed: '200,200,200' };
const menu = signal(false);
function Look() {
  const slider = (i: 0 | 1, name: Key) => <label class="slider">{tr(name)}<input type="range" min={-30} max={30} step={1} value={levels.value[i]} onInput={(e) => { const v = [...levels.value] as [number, number]; v[i] = Number(e.currentTarget.value); levels.value = v; }} /><output>{levels.value[i] > 0 ? '+' : ''}{levels.value[i]} dB</output></label>;
  return (
    <div class="look panel">
      <div class="chips">{(Object.keys(PALETTES) as (keyof typeof PALETTES)[]).map((p) => <button key={p} class="chip" aria-pressed={palette.value === p} onClick={() => (palette.value = p)}>{tr(`pal_${p}`)}</button>)}</div>
      {slider(0, 'levelDark')}{slider(1, 'levelBright')}
      <label class="check"><input type="checkbox" checked={peaks.value} onChange={(e) => (peaks.value = e.currentTarget.checked)} />{tr('peakHold')}</label>
      <label class="check"><input type="checkbox" checked={showMarkers.value} onChange={(e) => (showMarkers.value = e.currentTarget.checked)} />{tr('markers')}</label>
      <label class="check"><input type="checkbox" checked={showPlan.value} onChange={(e) => (showPlan.value = e.currentTarget.checked)} />{tr('bandplan')}</label>
      <div class="inline"><button onClick={() => { levels.value = [0, 0]; palette.value = 'standard'; }}>{tr('reset')}</button><button onClick={() => (menu.value = false)}>{tr('close')}</button></div>
    </div>
  );
}

function niceStep(hz: number) {
  const p = 10 ** Math.floor(Math.log10(hz));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= hz)!;
}

/** SDRplay names its two gain elements after what they take away. */
const gainText = (name: string, v: number) => (name === 'IFGR' ? `${tr('gainIf')} −${v} dB` : name === 'RFGR' ? `${tr('gainLna')} ${v}` : `${name} ${v} dB`);
/** How the receiver is set at the moment. */
function ReceiverLine() {
  const d = edge.value?.device;
  if (!d?.running) return null;
  const t = d.tuning, width = pass.value[1] - pass.value[0], wide = (hz: number) => (hz >= 1e6 ? `${+(hz / 1e6).toFixed(2)} MHz` : `${+(hz / 1e3).toFixed(2)} kHz`).replace('.', tr('decimal'));
  const switches = new Map(t.options), rec = recording.value;
  const hot = d.peak_dbfs > -1;
  return (
    <div class="receiver" aria-label={tr('receiverNow')}>
      {rec && <span class="hot">● {tr(rec.decode ? 'recDecodes' : 'recNow')} {rec.name} {tr('to')} {new Date(rec.end).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' })}</span>}
      {t.antenna && <span>{t.antenna.replace(/^Antenna /, `${tr('antenna')} `)}</span>}
      <span>{[...(t.agc ? ['AGC'] : []), ...(t.gains ?? []).filter(([n]) => !(t.agc && n.startsWith('IF'))).map(([n, v]) => gainText(n, v))].join(' · ')}</span>
      {([['rfnotch_ctrl', 'notchFm'], ['dabnotch_ctrl', 'notchDab']] as const).map(([k, name]) => switches.has(k) && <span key={k}>{tr(name)} <b class={switches.get(k) === 'true' ? 'on' : ''}>{tr(switches.get(k) === 'true' ? 'on' : 'off')}</b></span>)}
      {switches.get('biasT_ctrl') === 'true' && <span class="hot">Bias-T {tr('on')}</span>}
      {!isDigital(mode.value) && <span>{tr('filter')} {wide(width)}</span>}
      <span>{tr('bandwidth')} {wide(d.usable_bandwidth)}</span>
      {t.rate && <span>{wide(t.rate).replace('MHz', 'MS/s').replace('kHz', 'kS/s')}</span>}
      <span class={hot ? 'hot peak' : 'peak'}>{tr('peak')} {d.peak_dbfs.toFixed(0)} dBFS</span>
    </div>
  );
}

export function Waterfall() {
  const box = useRef<HTMLDivElement>(null);
  const fall = useRef<HTMLCanvasElement>(null);
  const top = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = box.current!, wf = fall.current!, ov = top.current!;
    const g = wf.getContext('2d', { alpha: false })!, o = ov.getContext('2d')!;
    const spare = document.createElement('canvas'), sg = spare.getContext('2d', { alpha: false })!;
    let w = 0, h = 0, dpr = 1, trace = 0;
    let drawn = { center: 0, span: 0 };
    let floor = 60, ceil = 150, smooth: Float32Array | null = null, peak: Float32Array | null = null;
    let row: ImageData | null = null;
    let frame = 0, rest = 0;
    let labels: Placed[] = [];
    const waiting: Spectrum[] = [];

    const size = () => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      trace = Math.round(Math.min(130, r.height * 0.3));
      w = Math.round(r.width); h = Math.round(r.height);
      ov.width = w * dpr; ov.height = h * dpr;
      const n = Math.max(256, Math.min(2048, Math.round(w * Math.min(dpr, 1.5))));
      wf.style.top = `${trace + AXIS}px`;
      wf.style.height = `${h - trace - AXIS}px`;
      if (wf.width !== n || wf.height !== h - trace - AXIS) {
        // Resizing erases a canvas, so carry the picture over: lines keep their height, columns are scaled.
        const tall = Math.max(1, h - trace - AXIS), old = wf.height;
        spare.width = n; spare.height = tall;
        sg.fillStyle = '#090d12';
        sg.fillRect(0, 0, n, tall);
        if (drawn.span) sg.drawImage(wf, 0, 0, wf.width, old, 0, 0, n, old);
        if (wf.width !== n) { row = null; smooth = null; }
        wf.width = n; wf.height = tall;
        g.drawImage(spare, 0, 0);
      }
      setBins(n);
      redraw();
    };
    const x = (f: number) => ((f - view.value.center) / view.value.span + 0.5) * w;
    const freqAt = (px: number) => view.value.center + (px / w - 0.5) * view.value.span;

    // Drawing must never hold up the sound, which arrives on the same connection. So it happens in
    // step with the screen, slow devices skip lines, and after expensive frames there is a pause.
    const spectrum = (s: Spectrum) => {
      waiting.push(s);
      if (waiting.length > 2) waiting.shift();
      redraw();
    };
    const line = (s: Spectrum) => {
      if (s.bins.length !== wf.width) return; // still the old size
      const n = s.bins.length;
      if (s.center !== drawn.center || s.span !== drawn.span) {
        // Keep the history by moving and scaling what is already on screen. After a jump to another
        // band nothing would be left of it; then the old lines just move on, dimmed and marked off.
        const apart = drawn.span > 0 && Math.abs(s.center - drawn.center) >= (s.span + drawn.span) / 2;
        if (apart) {
          g.fillStyle = 'rgba(9,13,18,.35)';
          g.fillRect(0, 0, n, wf.height);
          g.fillStyle = '#56656a';
          g.fillRect(0, 0, n, 1);
        } else {
        sg.fillStyle = '#090d12';
        sg.fillRect(0, 0, n, wf.height);
        if (drawn.span) {
          const k = drawn.span / s.span;
          sg.drawImage(wf, ((drawn.center - s.center) / s.span + 0.5 - k / 2) * n, 0, n * k, wf.height);
        }
        g.drawImage(spare, 0, 0);
        }
        drawn = { center: s.center, span: s.span };
        smooth = null;
        peak = null;
      }
      const known = s.bins.filter((v) => v > 0).sort();
      if (known.length > 20) {
        const lo = known[Math.floor(known.length * 0.2)], hi = known[Math.floor(known.length * 0.995)];
        const k = smooth ? 0.05 : 1;
        floor += (lo - 4 - floor) * k;
        ceil += (Math.max(hi, lo + 50) - ceil) * k;
      }
      row ??= g.createImageData(n, 1);
      const px = new Uint32Array(row.data.buffer), lo = floor + levels.value[0] / 0.6, range = 255 / Math.max(10, ceil + levels.value[1] / 0.6 - lo), colors = PALETTES[palette.value] ?? PALETTES.standard;
      for (let i = 0; i < n; i++) px[i] = colors[Math.max(0, Math.min(255, ((s.bins[i] - lo) * range) | 0))];
      g.drawImage(wf, 0, 1);
      g.putImageData(row, 0, 0);
      if (!smooth || smooth.length !== n) smooth = Float32Array.from(s.bins);
      else for (let i = 0; i < n; i++) smooth[i] += (s.bins[i] - smooth[i]) * (s.bins[i] > smooth[i] ? 0.6 : 0.25);
      if (!peaks.value) peak = null;
      else if (!peak || peak.length !== n) peak = Float32Array.from(smooth);
      else for (let i = 0; i < n; i++) if (smooth[i] > peak[i]) peak[i] = smooth[i];
    };

    if (!planParts) void import('./spectrum').then((m) => { planParts = m; redraw(); }).catch(() => {});
    const redraw = () => { if (!frame) frame = requestAnimationFrame(tick); };
    const tick = (now: number) => {
      frame = 0;
      if (now < rest) return redraw();
      waiting.splice(0).forEach(line);
      paint();
      // The next frame comes late if this one was expensive, including what the browser does afterwards.
      requestAnimationFrame((next) => {
        const cost = next - now;
        if (cost > 40) rest = next + Math.min(400, cost * 2);
      });
    };
    const paint = () => {
      if (!w || !view.value.span) return;
      const v = view.value, left = v.center - v.span / 2, right = v.center + v.span / 2;
      o.setTransform(dpr, 0, 0, dpr, 0, 0);
      o.clearRect(0, 0, w, h);
      o.fillStyle = '#0b1014';
      o.fillRect(0, 0, w, trace + AXIS);
      // Part of the span that the analogue filter attenuates.
      const u = span.value;
      o.fillStyle = 'rgba(4,6,8,.55)';
      const a = x(u.center - u.usable / 2), b = x(u.center + u.usable / 2);
      if (a > 0) o.fillRect(0, 0, Math.min(a, w), h);
      if (b < w) o.fillRect(Math.max(b, 0), 0, w, h);
      // Band plan of the IARU: a breath of colour, a thin edge.
      if (planParts && planFor !== lang.value) {
        planFor = lang.value;
        plan = planParts.BLOCKS.filter((q) => q.lane === 'amateur').flatMap((q) => q.pieces.flatMap((k) => (k.use ? [{ from: k.from, to: k.to, use: k.use, name: planParts!.SHORT[k.use][lang.value] }] : [])));
      }
      const parts = showPlan.value ? plan.filter((q) => q.to > left && q.from < right) : [];
      for (const q of parts) {
        const x0 = Math.max(0, x(q.from)), x1 = Math.min(w, x(q.to));
        o.fillStyle = `rgba(${TINT[q.use]},.07)`;
        o.fillRect(x0, 0, x1 - x0, trace);
        // Edges only where they are not a fence.
        if (x1 - x0 < 6) continue;
        o.fillStyle = `rgba(${TINT[q.use]},.22)`;
        if (x(q.from) >= 0) o.fillRect(Math.round(x0), 0, 1, trace);
      }
      if (smooth) {
        const n = smooth.length, y = (i: number, v = smooth!) => trace - Math.max(0, Math.min(1, (v[i] - floor) / (ceil - floor + 10))) * (trace - 8);
        o.beginPath();
        o.moveTo(0, trace);
        for (let i = 0; i < n; i++) o.lineTo((i / (n - 1)) * w, y(i));
        o.lineTo(w, trace);
        const grad = o.createLinearGradient(0, 0, 0, trace);
        grad.addColorStop(0, 'rgba(255,178,74,.55)'); grad.addColorStop(1, 'rgba(32,120,130,.25)');
        o.fillStyle = grad;
        o.fill();
        o.beginPath();
        for (let i = 0; i < n; i++) o.lineTo((i / (n - 1)) * w, y(i));
        o.strokeStyle = '#9fd8cf'; o.lineWidth = 1;
        o.stroke();
        if (peak?.length === n) {
          o.beginPath();
          for (let i = 0; i < n; i++) o.lineTo((i / (n - 1)) * w, y(i, peak));
          o.strokeStyle = 'rgba(255,210,122,.7)';
          o.stroke();
        }
      }
      o.font = '11px system-ui, sans-serif';
      o.textBaseline = 'middle';
      // Ranges that are being decoded; brighter after a recent reception.
      const taken: [number, number][] = [], isFresh = (d: { last_event: number | null }) => d.last_event !== null && serverNow() - d.last_event < 60_000;
      for (const d of [...decoders.value.active].sort((a, b) => Number(isFresh(b)) - Number(isFresh(a)))) {
        // The station itself has a label, so its text decoder needs none.
        if (d.decoder === 'rds' || d.paused || d.high < left || d.low > right) continue;
        const x0 = x(d.low), x1 = Math.max(x(d.high), x0 + 2), fresh = isFresh(d);
        o.fillStyle = fresh ? 'rgba(69,214,188,.9)' : 'rgba(159,216,207,.4)';
        o.fillRect(x0, trace - 3, x1 - x0, 3);
        const label = d.name.split(' ')[0], wide = o.measureText(label).width;
        if (taken.some(([a, b]) => x0 < b + 4 && x0 + wide + 12 > a)) continue;
        o.textAlign = 'left';
        o.fillStyle = 'rgba(9,13,18,.75)';
        o.fillRect(x0, trace - 18, wide + 8, 15);
        o.fillStyle = fresh ? '#45d6bc' : '#9fb9b5';
        o.fillText(label, x0 + 4, trace - 10);
        taken.push([x0, x0 + wide + 8]);
      }
      // What the parts are for, below the station labels and above the noise.
      o.textAlign = 'center';
      for (const q of parts) {
        const x0 = Math.max(0, x(q.from)), x1 = Math.min(w, x(q.to));
        if (x1 - x0 < o.measureText(q.name).width + 10) continue;
        o.fillStyle = `rgba(${TINT[q.use]},.6)`;
        o.fillText(q.name, (x0 + x1) / 2, (trace > 75 ? 2 : 1) * ROW + 10);
      }
      // Fixed stations
      labels = showMarkers.value ? place(markers.value, x, w, (s) => o.measureText(s).width, trace > 75 ? 2 : 1) : [];
      for (const { m, x: at, from, to, row } of labels) {
        o.globalAlpha = m.lit ? 1 : 0.55;
        o.fillStyle = PAINT[m.kind];
        const y = row < 0 ? trace - 7 : row * ROW + 2;
        o.fillRect(Math.round(at), y, 1, row < 0 ? 7 : trace - y);
        if (row < 0) continue;
        o.fillStyle = 'rgba(9,13,18,.85)';
        o.fillRect(from, y, to - from, ROW - 2);
        o.fillStyle = PAINT[m.kind];
        o.fillRect(from, y, to - from, 2);
        o.textAlign = 'left';
        o.fillText(m.label, from + 5, y + 9, to - from - 10);
      }
      o.globalAlpha = 1;
      // Band names
      for (const q of BANDS) {
        if (q.to < left || q.from > right) continue;
        const x0 = Math.max(0, x(q.from)), x1 = Math.min(w, x(q.to));
        o.fillStyle = { broadcast: '#39566b', amateur: '#6b4f24', citizen: '#3d5d3a', utility: '#4a4a52', space: '#4f4470' }[q.group];
        o.fillRect(x0, trace, Math.max(1, x1 - x0), 14);
        const name = q.name[lang.value];
        if (x1 - x0 > o.measureText(name).width + 10) {
          o.fillStyle = '#eef3f2'; o.textAlign = 'left';
          o.fillText(name, x0 + 5, trace + 7.5);
        }
      }
      // Scale
      const step = niceStep((v.span * 78) / w);
      o.textAlign = 'center';
      for (let f = Math.ceil(left / step) * step; f <= right; f += step) {
        o.fillStyle = '#56656a';
        o.fillRect(x(f), trace + 14, 1, 5);
        o.fillStyle = '#b9c6c7';
        const d = Math.max(0, 6 - Math.floor(Math.log10(step)));
        o.fillText(right > 30e6 || right > 3e6 ? (f / 1e6).toFixed(Math.min(6, d)) : (f / 1e3).toFixed(Math.max(0, d - 3)), x(f), trace + 26);
      }
      // Tuned frequency and passband
      const f = freq.value, p0 = x(f + pass.value[0]), p1 = x(f + pass.value[1]);
      if (p1 > 0 && p0 < w) {
        o.fillStyle = 'rgba(255,178,74,.2)';
        o.fillRect(p0, 0, Math.max(2, p1 - p0), h);
        o.fillStyle = '#ffb24a';
        o.fillRect(x(f) - 0.75, 0, 1.5, h);
      }
    };

    // Tap tunes, dragging moves (the receiver follows when the edge is passed), two fingers or the wheel zoom.
    const touches = new Map<number, { x: number; y: number }>();
    let moved = 0, from = { center: 0, span: 0, x: 0, dist: 0 };
    const begin = () => {
      const p = [...touches.values()];
      const mid = p.reduce((s, q) => s + q.x, 0) / p.length;
      from = { ...view.value, x: mid, dist: p.length > 1 ? Math.abs(p[0].x - p[1].x) : 0 };
    };
    const pos = (e: PointerEvent | WheelEvent) => {
      const r = ov.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const down = (e: PointerEvent) => {
      ov.setPointerCapture(e.pointerId);
      touches.set(e.pointerId, pos(e));
      if (touches.size === 1) moved = 0; else moved = 99;
      begin();
    };
    const move = (e: PointerEvent) => {
      const t = touches.get(e.pointerId);
      if (!t) return;
      const p = pos(e);
      moved += Math.abs(p.x - t.x) + Math.abs(p.y - t.y);
      touches.set(e.pointerId, p);
      if (moved < 8) return;
      const all = [...touches.values()], mid = all.reduce((s, q) => s + q.x, 0) / all.length;
      const k = all.length > 1 && from.dist > 10 ? from.dist / Math.max(10, Math.abs(all[0].x - all[1].x)) : 1;
      const width = Math.min(from.span * k, span.value.full || from.span);
      const anchor = from.center + (from.x / w - 0.5) * from.span;
      dragView(anchor - (mid / w - 0.5) * width, width);
    };
    const up = (e: PointerEvent) => {
      const p = touches.get(e.pointerId);
      touches.delete(e.pointerId);
      if (p && moved < 8 && e.type === 'pointerup') {
        const hit = labels.find((l) => l.row >= 0 && p.x >= l.from && p.x <= l.to && p.y >= l.row * ROW && p.y < (l.row + 1) * ROW + 2);
        if (hit?.m.mode === 'dab') hearDab(hit.m.freq, null); else if (hit) hear(hit.m.freq, hit.m.mode); else tuneAt(p.x);
      }
      if (touches.size) begin(); else if (moved >= 8) dropView();
    };
    const tuneAt = (px: number) => {
      let f = freqAt(px);
      const near = (view.value.span / w) * 14;
      if (smooth && mode.value !== 'usb' && mode.value !== 'lsb') {
        // Fingers are imprecise: take the strongest signal close by. (SSB has no peak at the dial.)
        const n = smooth.length, i0 = Math.max(0, Math.round(((px - 14) / w) * n)), i1 = Math.min(n - 1, Math.round(((px + 14) / w) * n));
        let best = i0;
        for (let i = i0; i <= i1; i++) if (smooth[i] > smooth[best]) best = i;
        if (smooth[best] > floor + 25) f = freqAt((best / n) * w);
      }
      // A station that is known here brings its own settings, also when its label was missed.
      const known = markers.value.filter((m) => m.lit && m.mode !== 'dab' && Math.abs(m.freq - f) < Math.max(near / 2, m.kind === 'radio' || m.mode === 'wfm' ? 60e3 : 3e3)).sort((a, b) => Math.abs(a.freq - f) - Math.abs(b.freq - f))[0];
      if (known) return hear(known.freq, known.mode);
      const s = snap(f);
      // Do not jump to a channel that is far away from the finger.
      tune(Math.abs(s - f) < Math.max(near, PASSBAND[usualMode(f) === 'wfm' ? 'wfm' : mode.value][1]) ? s : Math.round(f / 100) * 100);
    };
    let still = 0;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      clearTimeout(still);
      const v = view.value;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        still = window.setTimeout(dropView, 400);
        return dragView(v.center + ((e.deltaX || e.deltaY) / w) * v.span, v.span);
      }
      const width = Math.min(v.span * Math.exp(e.deltaY * 0.0015), span.value.full);
      const p = pos(e).x;
      setView(freqAt(p) - (p / w - 0.5) * width, width);
    };
    const key = (e: KeyboardEvent) => {
      const v = view.value;
      const go = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (go) for (let i = 0; i < (e.shiftKey ? 10 : 1); i++) stepFreq(go);
      else if (e.key === '+') setView(freq.value, v.span / 1.5);
      else if (e.key === '-') setView(v.center, v.span * 1.5);
      else return;
      e.preventDefault();
    };
    ov.addEventListener('pointerdown', down);
    ov.addEventListener('pointermove', move);
    ov.addEventListener('pointerup', up);
    ov.addEventListener('pointercancel', up);
    ov.addEventListener('wheel', wheel, { passive: false });
    ov.addEventListener('keydown', key);
    const ro = new ResizeObserver(size);
    ro.observe(el);
    size();
    spectrumListeners.add(spectrum);
    const un = [view, freq, pass, lang, edge, decoders, markers, showMarkers, showPlan, palette, levels, peaks].map((s) => s.subscribe(redraw));
    if (!view.value.span) resetView();
    showSpectrum(true);
    return () => {
      showSpectrum(false);
      spectrumListeners.delete(spectrum);
      un.forEach((f) => f());
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div class="waterfall" ref={box}>
      <canvas ref={fall} class="fall" />
      <canvas ref={top} class="overlay" tabIndex={0} role="slider" aria-label={tr('frequency')} aria-valuenow={freq.value} aria-valuetext={freqText(freq.value)} />
      <ReceiverLine />
      <Pictures />
      {menu.value && <Look />}
      {view.value.span < span.value.full * 0.98 && <button class="chip zoomout" onClick={resetView}>{tr('fullSpan')}</button>}
      <div class="zoom"><button aria-label={tr('look')} title={tr('look')} aria-pressed={menu.value} onClick={() => (menu.value = !menu.value)}>◐</button><button aria-label="+" onClick={() => setView(freq.value, view.value.span / 2)}>+</button><button aria-label="−" onClick={() => setView(view.value.center, view.value.span * 2)}>−</button></div>
    </div>
  );
}
