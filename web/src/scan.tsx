import { useState } from 'preact/hooks';
import { snap, bandAt, SCANS, type ScanRange } from './bands';
import { ago, freqText, parseFreq } from './format';
import { lang, tr } from './i18n';
import { dull, hear, heard, info, say, scan, scanHang, scanIds, scanLocked, scanOwn, scanRanges, skipScan, startScan, stayHere, stop, unlock } from './state';

function OwnRange() {
  const add = (e: SubmitEvent) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement, d = new FormData(form);
    const from = parseFreq(String(d.get('from'))), to = parseFreq(String(d.get('to'))), step = Number(d.get('step')) * 1000;
    if (from === null || to === null || from >= to) return say(tr('scanBad'));
    const band = bandAt(from), title = `${freqText(from)} – ${freqText(to)}`;
    const r: ScanRange = { id: `own${Date.now()}`, name: { en: title, de: title }, from, to, step, base: band?.step === step ? snap(from) : from, mode: from < 25e6 || (from >= 108e6 && from < 137e6) ? 'am' : 'nfm' };
    scanOwn.value = [...scanOwn.value, r];
    scanIds.value = [...scanIds.value, r.id];
    form.reset();
  };
  return (
    <form class="inline" onSubmit={add}>
      <input name="from" required inputMode="decimal" placeholder={`${tr('from')} (MHz)`} aria-label={`${tr('from')} (MHz)`} />
      <input name="to" required inputMode="decimal" placeholder={`${tr('to')} (MHz)`} aria-label={`${tr('to')} (MHz)`} />
      <select name="step" aria-label={tr('step')}>{[12.5, 5, 6.25, 8.33, 10, 20, 25].map((s) => <option key={s} value={s === 8.33 ? 25 / 3 : s}>{s.toLocaleString(lang.value)} kHz</option>)}</select>
      <button>{tr('scanAdd')}</button>
    </form>
  );
}

/** Looks for conversations in the chosen ranges and stops where somebody speaks. */
export function Scanner() {
  const [busy, setBusy] = useState(false);
  if (info.value?.user?.role === 'guest') return null;
  const s = scan.value, l = lang.value, ids = scanIds.value;
  const toggle = (id: string) => {
    scanIds.value = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
    if (!scan.value) return;
    if (!scanRanges().length) return stop();
    // Several quick changes lead to one restart.
    if (!busy) { setBusy(true); setTimeout(() => { setBusy(false); if (scan.value) startScan(); }, 600); }
  };
  const remove = (id: string) => {
    if (ids.includes(id)) toggle(id);
    scanOwn.value = scanOwn.value.filter((r) => r.id !== id);
  };
  return (
    <section class="panel scanner">
      <h2>{tr('scanner')}</h2>
      <p class="muted">{tr('scanHint')}</p>
      <div class="chips" role="group" aria-label={tr('scanRanges')}>
        {[...SCANS, ...scanOwn.value].map((r) => (
          <span key={r.id} class="pair"><button class="chip" aria-pressed={ids.includes(r.id)} onClick={() => toggle(r.id)}>{r.name[l]}</button>
            {r.id.startsWith('own') && <button class="chip" aria-label={`${tr('remove')}: ${r.name[l]}`} onClick={() => remove(r.id)}>×</button>}</span>))}
      </div>
      <OwnRange />
      <label class="slider">{tr('scanHang')}<input type="range" min={1} max={15} step={1} value={scanHang.value} disabled={!!s} onInput={(e) => (scanHang.value = Number(e.currentTarget.value))} /><output>{scanHang.value} s</output></label>
      <div class="chips actions">
        {s ? <button class="chip" onClick={stop}>■ {tr('scanStop')}</button> : <button class="primary" disabled={!ids.length} onClick={() => startScan()}>▶ {tr('scanStart')}</button>}
        {s && <>
          <button class="chip" disabled={s.state !== 'hold'} onClick={() => skipScan(false)}>{tr('scanNext')}</button>
          <button class="chip" disabled={s.state !== 'hold'} onClick={stayHere}>{tr('scanStay')}</button>
          <button class="chip" disabled={s.state !== 'hold'} onClick={() => skipScan(true)}>{tr('scanLock')}</button>
        </>}
      </div>
      <p role="status" class="state">{s ? (s.freq !== null ? <b>{tr('scanOn')} {freqText(s.freq)}</b> : tr('scanSearch')) : ''}</p>
      {heard.value.length > 0 && <>
        <h3>{tr('scanHeard')}</h3>
        <div class="chips">{heard.value.slice(0, 20).map((h) => (
          <button key={h.freq} class="chip" aria-pressed={s?.freq === h.freq} onClick={() => hear(h.freq, h.mode)}>{freqText(h.freq)}<small>{ago(h.last)} · {h.times}×</small></button>))}</div>
      </>}
      {dull.value.length > 0 && <p class="muted">{tr('scanDull')}: {dull.value.map(freqText).join(', ')}</p>}
      {scanLocked.value.length > 0 && <>
        <h3>{tr('scanLocked')}</h3>
        <div class="chips">{scanLocked.value.map((f) => <button key={f} class="chip" aria-label={`${tr('remove')}: ${freqText(f)}`} onClick={() => unlock(f)}>{freqText(f)} ×</button>)}</div>
      </>}
    </section>
  );
}
