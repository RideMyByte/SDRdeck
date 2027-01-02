// Operating the radio from the keyboard, and links to a frequency.
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { bandAt, linkTo, snap, snapStep, type Mode } from './bands';
import { tr, type Key } from './i18n';
import { freq, mode, play, playing, record, recordingSince, resetView, say, setMode, setView, setVolume, stop, stored, tune, view, volume } from './state';

/** Distance of the step buttons in Hz; 0 follows the band plan. */
export const stepSize = stored('step', 0);
export const STEPS = [0, 10, 100, 500, 1e3, 5e3, 6.25e3, 9e3, 10e3, 12.5e3, 25e3, 50e3, 100e3];
/** Single keys get in the way of some input aids, so they can be switched off. */
export const shortcuts = stored('keys', true);
export const help = signal(false);

export function stepFreq(dir: number) {
  const f = freq.value, s = stepSize.value;
  // Digital radio only has its fixed channels.
  if (!s || bandAt(f)?.mode === 'dab') return tune(snap(f + dir * snapStep(f)));
  const n = f / s;
  tune(Math.round((Number.isInteger(n) ? n + dir : dir > 0 ? Math.ceil(n) + dir - 1 : Math.floor(n) + dir + 1) * s));
}

const MODE_KEYS: Record<string, Mode> = { a: 'am', f: 'nfm', w: 'wfm', u: 'usb', l: 'lsb', c: 'cw' };
export function pressed(e: KeyboardEvent) {
  if (!shortcuts.value || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || !location.hash.startsWith('#/listen') && location.hash) return;
  const on = e.target as HTMLElement | null;
  if (on?.closest?.('input, textarea, select, dialog, [role="tablist"]')) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === ' ') { if (on?.closest?.('button, a, summary')) return; if (playing.value) stop(); else play(); }
  else if (k === 'ArrowLeft' || k === 'ArrowRight') { const d = k === 'ArrowRight' ? 1 : -1; for (let i = 0; i < (e.shiftKey ? 10 : 1); i++) stepFreq(d); }
  else if (k === 'ArrowUp' || k === 'ArrowDown') setVolume(Math.max(0, Math.min(1, volume.value + (k === 'ArrowUp' ? 0.05 : -0.05))));
  else if (k === '+') setView(freq.value, view.value.span / 1.5);
  else if (k === '-') setView(view.value.center, view.value.span * 1.5);
  else if (k === '0') resetView();
  else if (k === 'r') record(recordingSince.value === null);
  else if (k === 'g') document.querySelector<HTMLElement>('.freq [data-edit], button.freq')?.click();
  else if (k === '?') help.value = true;
  else if (MODE_KEYS[k]) setMode(MODE_KEYS[k]);
  else return;
  e.preventDefault();
}
const KEYS: [string, Key][] = [['← →', 'kStep'], ['⇧ ← →', 'kTen'], ['↑ ↓', 'volume'], ['+ − 0', 'kZoom'], ['␣', 'kPlay'], ['G', 'kGo'], ['A F W U L C', 'kMode'], ['R', 'record'], ['/', 'seek'], ['?', 'kHelp']];
export function Help() {
  const d = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (help.value) d.current?.showModal(); }, [help.value]);
  useEffect(() => { addEventListener('keydown', pressed); return () => removeEventListener('keydown', pressed); }, []);
  if (!help.value) return null;
  return (
    <dialog ref={d} class="panel help" onClose={() => (help.value = false)} aria-label={tr('shortcuts')}>
      <h2>{tr('shortcuts')}</h2>
      <dl>{KEYS.map(([k, t]) => <><dt key={k}><kbd>{k}</kbd></dt><dd>{tr(t)}</dd></>)}</dl>
      <label class="check"><input type="checkbox" checked={shortcuts.value} onChange={(e) => (shortcuts.value = e.currentTarget.checked)} />{tr('shortcutsOn')}</label>
      <form method="dialog"><button>{tr('close')}</button></form>
    </dialog>
  );
}

export async function share() {
  const url = `${location.origin}${location.pathname}${linkTo(freq.value, mode.value)}`;
  try { await navigator.clipboard.writeText(url); } catch {
    // Browsers offer the clipboard only on HTTPS; the old way still works.
    const t = document.createElement('textarea');
    t.value = url;
    document.body.append(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    if (!ok) return say(url);
  }
  say(tr('linkCopied'));
}
