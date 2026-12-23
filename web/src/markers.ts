// Labels for fixed stations above the spectrum: bookmarks, radio stations, repeaters, beacons and channels.
import { computed, signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import type { Site } from './about';
import { programMode, usualMode, BLOCKS, type Mode } from './bands';
import { loadDab, store } from './dab';
import { freqText } from './format';
import { genre, lang, tr } from './i18n';
import { CHANNELS, type Kind, type Marker } from './labels';
import { near, programs, programsAt, radio } from './onair';
import { api, fm, info, signals, span, visitor } from './state';

export interface Bookmark { id: number; name: string; freq: number; mode: Mode; note?: string }
export const bookmarks = signal<Bookmark[]>([]);
export const loadBookmarks = () => api<Bookmark[]>('GET', '/bookmarks').then((b) => (bookmarks.value = b)).catch(() => {});

/** NDBs are heard as a tone, VORs say their name in AM. */
export const beaconMode = (s: { system: string }): Mode => (s.system === 'VOR' ? 'am' : 'cw');
export type Station = Site;
const stations = signal<Station[]>([]);
export function useStations() {
  const { center, full } = span.value;
  useEffect(() => { if (!visitor.value) void loadBookmarks(); }, []);
  useEffect(() => {
    if (!full) return;
    if (center > 170e6 && center < 245e6) void loadDab();
    // Not for every step of a scan.
    const t = setTimeout(() => void api<Station[]>('GET', `/stations?low=${center - full / 2}&high=${center + full / 2}`).then((v) => (stations.value = v)).catch(() => {}), 600);
    return () => clearTimeout(t);
  }, [center, full, info.value?.position?.lat]);
}

const RANK: Kind[] = ['bookmark', 'radio', 'block', 'repeater', 'beacon', 'program', 'channel'];

/** Everything known inside the received range, the most important first. */
export const markers = computed<Marker[]>(() => {
  const { center, full } = span.value, low = center - full / 2, high = center + full / 2;
  if (!full) return [];
  const de = lang.value, inside = (x: { freq: number }) => x.freq >= low && x.freq <= high;
  const live = signals.value.filter((s) => s.active && !s.noise);
  const lit = (f: number, tolerance: number) => live.some((s) => Math.abs(s.center - f) < tolerance || Math.abs(s.peak - f) < tolerance);
  const on = new Set(fm.value.map(([f]) => Math.round(f / 1e3)));
  // The label of the block says the same as a bookmark for it.
  const out: Marker[] = bookmarks.value.filter((b) => inside(b) && b.mode !== 'dab').map((b) => ({ freq: b.freq, label: b.name, mode: b.mode, kind: 'bookmark', note: b.note || tr('bookmarks'), lit: b.mode === 'wfm' ? on.has(Math.round(b.freq / 1e3)) : lit(b.freq, 3000) }));
  const marked = new Set(out.filter((m) => m.mode === 'wfm').map((m) => Math.round(m.freq / 1e3)));
  for (const r of radio.value.values()) if (r.name && inside(r) && !marked.has(Math.round(r.freq / 1e3))) out.push({ freq: r.freq, label: r.name, mode: 'wfm', kind: 'radio', note: r.text || genre(r.kind), lit: on.has(Math.round(r.freq / 1e3)) });
  for (const [f] of fm.value) if (!radio.value.get(Math.round(f / 1e3))?.name && !marked.has(Math.round(f / 1e3))) out.push({ freq: f, label: (f / 1e6).toLocaleString(de, { minimumFractionDigits: 1 }), mode: 'wfm', kind: 'radio', note: '', lit: true });
  for (const b of BLOCKS.filter(inside)) {
    const e = store.value.ensembles.find((e) => Math.abs(e.freq - b.freq) < 1e3);
    out.push({ freq: b.freq, label: e ? `${b.name} ${e.name}` : b.name, mode: 'dab', kind: 'block', note: '', lit: !!e });
  }
  for (const s of stations.value.filter(inside)) {
    const parts = s.source !== 'beacon'
      ? [`${s.source === 'repeater' ? `${tr('repeater')} ` : ''}${s.system}${s.access ? ` ${s.access}` : ''}`, s.place, `${s.km} km`, s.input ? `${tr('inputFreq')} ${freqText(s.input)}` : '']
      : [tr('beacon'), s.place, `${s.km} km`];
    out.push({ freq: s.freq, label: s.name, mode: s.source === 'beacon' ? beaconMode(s) : usualMode(s.freq), kind: s.source === 'beacon' ? 'beacon' : 'repeater', note: parts.filter(Boolean).join(' · '), lit: lit(s.freq, s.source === 'beacon' ? 600 : 5000) });
  }
  for (const k of new Set(programs.value.map((p) => p.khz))) {
    const p = programsAt(k * 1000)[0], here = lit(k * 1000, 1000);
    // Most of the world is on the air at any time; without a signal only stations aimed at Europe are worth a label.
    if (p && inside({ freq: k * 1000 }) && (here || near(p) === 0)) out.push({ freq: k * 1000, label: p.station, mode: programMode(p.station), kind: 'program', note: '', lit: here });
  }
  for (const c of CHANNELS.filter(inside)) out.push({ ...c, mode: 'nfm', kind: 'channel', note: '', lit: lit(c.freq, 3000) });
  const rank = (m: Marker) => RANK.indexOf(m.kind) + (m.lit ? 0 : 10);
  return out.sort((a, b) => rank(a) - rank(b));
});
/** The station on a frequency. */
export const markerAt = (f: number) => markers.value.find((m) => Math.abs(m.freq - f) < (m.kind === 'radio' ? 30e3 : m.kind === 'block' ? 1e3 : m.kind === 'beacon' ? 1100 : 2000));
