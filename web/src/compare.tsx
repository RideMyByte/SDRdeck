// Tries all antennas and gain settings on the frequency that is set, shows every measurement and stores the
// winner as a rule for the channel or the band if wanted.
import { useEffect, useState } from 'preact/hooks';
import { bandAt } from './bands';
import { freqText } from './format';
import { lang, tr } from './i18n';
import { antennaName, gainName } from './receiver';
import { api, device, edge, freq, pass, say } from './state';

interface Reading { antenna: string; gain: [string, number] | null; snr: number; others: number; noise: number; overload: boolean; burst: number; wavy: number; peak: number }
interface Run { running: boolean; done: number; steps: number; freq: number; time: number; results: Reading[]; all: Reading[]; by_others: boolean; bursty: boolean; tie: boolean; error: string | null; low: number; high: number; tuning?: any }
/** Rules narrower than this are channels, see the settings. */
const CHANNEL = 100e3;

export function Compare() {
  const [r, set] = useState<Run | null>(null), [open, setOpen] = useState(false), [seconds, setSeconds] = useState(1.5), [details, setDetails] = useState(false);
  const load = () => api<Run>('GET', '/compare').then(set).catch(() => {});
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (!r?.running) return; const t = setInterval(() => void load(), 1000); return () => clearInterval(t); }, [r?.running]);
  const start = async () => {
    setOpen(true);
    try { await api('POST', '/compare', { freq: freq.value, low: pass.value[0], high: pass.value[1], seconds, bursty: seconds > 2 }); await load(); } catch (e) { say((e as Error).message); }
  };
  const num = (v: number) => v.toLocaleString(lang.value, { maximumFractionDigits: 1 });
  const value = (x: Reading) => (r!.by_others ? x.others : r!.bursty ? x.burst : x.snr);
  const top = r?.results.length ? Math.max(1, ...r.results.map(value)) : 1;
  /** As a channel: only around the signal; as a band: the rule of the band, changing only what was measured. */
  const store = async (channel: boolean) => {
    const t = r!.tuning, f = r!.freq;
    try {
      const s = await api('GET', '/settings');
      const byRange = (s.antennas ?? []).filter((a: any) => a.from <= f && a.to >= f).sort((a: any, b: any) => a.to - a.from - (b.to - b.from))[0];
      const tuning: any = { agc: false, gains: t.gains };
      // The antenna is only named when it differs from the one the range already uses.
      if (t.antenna && t.antenna !== byRange?.port) tuning.antenna = t.antenna;
      let rules = s.rules as any[];
      if (channel) {
        const half = Math.max(Math.abs(r!.low), Math.abs(r!.high), 5e3) * 1.5;
        const from = Math.round(f - half), to = Math.round(f + half);
        rules = [...rules.filter((x) => !(x.to - x.from < CHANNEL && x.from <= f && x.to >= f)), { name: freqText(f), from, to, tuning }];
        say(`${tr('cmpStoredChannel')} ${freqText(from)} – ${freqText(to)}`);
      } else {
        const own = rules.filter((x) => x.to - x.from >= CHANNEL && x.from <= f && x.to >= f).sort((a, b) => a.to - a.from - (b.to - b.from))[0];
        const b = bandAt(f), from = own?.from ?? b?.from ?? f - 1e6, to = own?.to ?? b?.to ?? f + 1e6;
        const merged = { ...(own ?? { from, to }), tuning: { ...(own?.tuning ?? {}), ...tuning } };
        rules = [...rules.filter((x) => x !== own), merged];
        say(`${tr('cmpStoredBand')} ${freqText(from)} – ${freqText(to)}`);
      }
      await api('PUT', '/settings', { ...s, rules: rules.sort((a, b) => a.from - b.from) });
    } catch (e) { say((e as Error).message); }
  };
  const gainText = (x: Reading) => (x.gain ? `${gainName(x.gain[0])} ${num(x.gain[1])}` : '');
  return (
    <div class="compare">
      <div class="chips">
        <label class="inline">{tr('cmpSeconds')} <select value={seconds} disabled={r?.running} onChange={(e) => setSeconds(Number(e.currentTarget.value))}>
          <option value={1.5}>{tr('cmpSteady')}</option><option value={5}>{tr('cmpShort')}</option><option value={15}>{tr('cmpRare')}</option>
        </select></label>
        <button class="chip" disabled={r?.running || !edge.value?.device.running} onClick={() => void start()}>{tr('cmpStart')}</button>
      </div>
      {r?.running && <p role="status"><progress max={r.steps} value={r.done} /> <small class="muted">{tr('cmpRunning')}</small></p>}
      {open && !r?.running && r?.error && <p class="bad">{r.error}</p>}
      {(open || r?.running) && !!r?.results.length && !r.running && <>
        <p>{freqText(r.freq)}: <b>{r.by_others ? tr('cmpNoSignal') : r.tie ? tr('cmpTie') : `${antennaName(r.results[0].antenna)} ${tr('cmpBest')}`}</b></p>
        <ul class="plain">{r.results.map((x) => <li key={x.antenna}><span>{antennaName(x.antenna)}<small class="muted"> {gainText(x)}{x.overload ? ` · ${tr('clipping')}` : ` · ${num(x.peak)} dBFS`}</small><i class="bar" style={{ width: `${Math.max(2, Math.min(100, (value(x) / top) * 100))}%` }} /></span><b>{num(value(x))} dB</b></li>)}</ul>
        <p class="muted">{tr(r.by_others ? 'cmpOthers' : 'cmpHint')}</p>
        {r.tuning && <div class="chips">
          <button class="chip" onClick={() => device(r.tuning)}>{tr('cmpUse')}</button>
          <button class="chip" onClick={() => void store(true)}>{tr('cmpKeepChannel')}</button>
          <button class="chip" onClick={() => void store(false)}>{tr('cmpKeepBand')}</button>
        </div>}
      </>}
      {!r?.running && !!r?.all?.length && <>
        <button class="link" onClick={() => setDetails(!details)}>{tr(details ? 'cmpLess' : 'cmpAll')}</button>
        {details && <div class="scroll"><table class="readings">
          <thead><tr><th>{tr('antenna')}</th><th>{tr('gain')}</th><th>{tr('cmpSignal')}</th><th>{tr('cmpNoise')}</th><th>{tr('cmpWavy')}</th><th>{tr('peak')}</th></tr></thead>
          <tbody>{r.all.map((x, i) => <tr key={i} class={x.overload ? 'bad' : ''}><td>{antennaName(x.antenna)}</td><td>{gainText(x)}</td><td>{num(r.bursty ? x.burst : x.snr)} dB</td><td>{num(x.noise)} dB</td><td>{num(x.wavy)} dB</td><td>{num(x.peak)} dBFS</td></tr>)}</tbody>
        </table><p class="muted">{tr('cmpTableHint')}</p></div>}
      </>}
    </div>
  );
}
