// Tries all antennas on the frequency that is set and suggests the best one.
import { useEffect, useState } from 'preact/hooks';
import { freqText } from './format';
import { lang, tr } from './i18n';
import { antennaName, gainName, remember } from './receiver';
import { api, device, freq, pass, say } from './state';

interface Reading { antenna: string; gain: [string, number] | null; snr: number; others: number; noise: number; overload: boolean }
interface Run { running: boolean; done: number; steps: number; freq: number; time: number; results: Reading[]; by_others: boolean; tie: boolean; error: string | null; tuning?: any }

export function Compare() {
  const [r, set] = useState<Run | null>(null), [open, setOpen] = useState(false);
  const load = () => api<Run>('GET', '/compare').then(set).catch(() => {});
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (!r?.running) return; const t = setInterval(() => void load(), 1000); return () => clearInterval(t); }, [r?.running]);
  const start = async () => {
    setOpen(true);
    try { await api('POST', '/compare', { freq: freq.value, low: pass.value[0], high: pass.value[1] }); await load(); } catch (e) { say((e as Error).message); }
  };
  const num = (v: number) => v.toLocaleString(lang.value, { maximumFractionDigits: 1 });
  const use = (keep: boolean) => { device(r!.tuning); if (keep) setTimeout(() => void remember(), 1500); };
  const value = (x: Reading) => (r!.by_others ? x.others : x.snr);
  const top = r?.results.length ? Math.max(1, ...r.results.map(value)) : 1;
  return (
    <div class="compare">
      <button class="chip" disabled={r?.running} onClick={() => void start()}>{tr('cmpStart')}</button>
      {r?.running && <p role="status"><progress max={r.steps} value={r.done} /> <small class="muted">{tr('cmpRunning')}</small></p>}
      {open && !r?.running && r?.error && <p class="bad">{r.error}</p>}
      {open && !r?.running && !!r?.results.length && <>
        <p>{freqText(r.freq)}: <b>{r.by_others ? tr('cmpNoSignal') : r.tie ? tr('cmpTie') : `${antennaName(r.results[0].antenna)} ${tr('cmpBest')}`}</b></p>
        <ul class="plain">{r.results.map((x) => <li key={x.antenna}><span>{antennaName(x.antenna)}<small class="muted">{x.gain && ` ${gainName(x.gain[0])} ${num(x.gain[1])}`}{x.overload && ` · ${tr('clipping')}`}</small><i class="bar" style={{ width: `${Math.max(2, Math.min(100, (value(x) / top) * 100))}%` }} /></span><b>{num(value(x))} dB</b></li>)}</ul>
        <p class="muted">{tr(r.by_others ? 'cmpOthers' : 'cmpHint')}</p>
        {r.tuning && <div class="chips"><button class="chip" onClick={() => use(false)}>{tr('cmpUse')}</button><button class="chip" onClick={() => use(true)}>{tr('cmpKeep')}</button></div>}
      </>}
    </div>
  );
}
