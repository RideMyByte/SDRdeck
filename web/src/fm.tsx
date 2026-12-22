// FM radio: stations by name and the search over the whole band.
import { signal } from '@preact/signals';
import { freqText } from './format';
import { tr } from './i18n';
import { loadRadio, radio } from './onair';
import { admin, fm, fmLeft, freq, hear, hearQuietly, info, mode, playing, say, setVolume, span, stop, tune, volume } from './state';

const LOW = 87.5e6, HIGH = 108e6;
const search = signal<number | null>(null);
let run = 0;
export function cancelFm() { run++; search.value = null; }

async function find() {
  const n = ++run, was = { f: freq.value, m: mode.value, on: playing.value };
  const wait = async (ok: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end && n === run && !ok();) await new Promise((r) => setTimeout(r, 200));
  };
  let to = LOW;
  while (to < HIGH - 100e3 && n === run) {
    search.value = (to - LOW) / (HIGH - LOW);
    const f = Math.round(Math.min(HIGH, to + span.value.usable * 0.4) / 1e5) * 1e5;
    hearQuietly(f, 'wfm');
    const here = () => Math.abs(f - span.value.center) < span.value.usable / 2 && span.value.center + span.value.usable / 2 > to;
    await wait(here, 8000);
    if (!here() || n !== run) break;
    fm.value = [];
    await wait(() => fm.value.length > 0, 10_000);
    // The hub needs a moment to choose what to listen to; then it counts down.
    await wait(() => false, 2500);
    await wait(() => fmLeft.value === 0, 60_000);
    to = span.value.center + span.value.usable / 2 - 100e3;
  }
  if (n !== run) return;
  search.value = null;
  await loadRadio();
  say(`${[...radio.value.values()].filter((r) => r.name).length} ${tr('dabFound')}`);
  if (was.on) { setVolume(volume.value); tune(was.f, was.m); } else stop();
}

export function FmStations() {
  const list = [...radio.value.values()].filter((r) => r.name && r.freq >= LOW && r.freq <= HIGH).sort((a, b) => a.freq - b.freq);
  const s = search.value;
  return (
    <div class="stations">
      {list.length > 0 && <div class="chips">{list.map((r) => <button key={r.freq} class="chip" disabled={s !== null} aria-pressed={freq.value === r.freq && mode.value === 'wfm' && playing.value} onClick={() => hear(r.freq, 'wfm')}>{r.name}<small>{freqText(r.freq)}</small></button>)}</div>}
      {!list.length && s === null && <p class="muted">{tr('fmNone')}</p>}
      <FmSearch />
    </div>
  );
}
export function FmSearch() {
  const s = search.value;
  return (
    <div>
      {s !== null ? <div class="inline"><progress value={s} max={1} aria-label={tr('fmSearch')} /><button onClick={() => { cancelFm(); stop(); }}>{tr('end')}</button></div>
        : admin.value || info.value?.user?.role === 'listener' ? <button onClick={() => void find()}>{tr('fmSearch')}</button> : null}
    </div>
  );
}
