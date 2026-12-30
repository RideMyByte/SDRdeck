// Controls of the receiver itself, for the side column and for the settings.
import { freqText, parseFreq } from './format';
import { lang, tr, type Key } from './i18n';
import { Compare } from './compare';
import { Keep } from './keep';
import { admin, device, edge, listeners } from './state';

export const antennaName = (a: string) => a.replace(/^Antenna /, `${tr('antenna')} `);
/** Names of the gain stages of the RSP family; other receivers keep theirs. */
export const gainName = (n: string) => (n === 'IFGR' ? tr('cutIf') : n === 'RFGR' ? tr('cutLna') : `${tr('gain')} ${n}`);
export const NOTCHES: [string, Key][] = [['rfnotch_ctrl', 'notchFm'], ['dabnotch_ctrl', 'notchDab']];

export function Receiver({ full }: { full?: boolean }) {
  const d = edge.value?.device;
  if (!admin.value || !d) return null;
  const t = d.tuning;
  return (
    <section class="panel device">
      <div class="title"><h2>{tr('device')}{full && `: ${d.info.label || d.info.driver}`}</h2><small class={d.peak_dbfs > -1 ? 'bad' : 'muted'}>{d.peak_dbfs > -1 ? tr('clipping') : `${tr('peak')} ${d.peak_dbfs.toFixed(0)} dBFS`}{full && ` · ${tr('listeners')} ${listeners.value}`}</small></div>
      {d.info.antennas.length > 1 && <div class="choice" role="group" aria-label={tr('antenna')}>{d.info.antennas.map((a) => <button key={a} aria-pressed={t.antenna === a} onClick={() => device({ antenna: a })}>{antennaName(a)}</button>)}</div>}
      {d.info.gains.map((g) => {
        const v = t.gains?.find((x) => x[0] === g.name)?.[1] ?? g.min;
        return <label key={g.name} class="slider">{gainName(g.name)}<input type="range" disabled={!!t.agc && g.name.startsWith('IF')} min={g.min} max={g.max} step={g.step || 1} value={v} onChange={(e) => device({ gains: [[g.name, Number(e.currentTarget.value)]] })} /><output>{v.toLocaleString(lang.value)}{g.name === 'IFGR' ? ' dB' : ''}</output></label>;
      })}
      <div class="chips">
        {d.info.has_agc && <button class="chip" aria-pressed={!!t.agc} onClick={() => device({ agc: !t.agc })}>{tr('agc')}</button>}
        {NOTCHES.map(([k, name]) => { const o = t.options?.find((x) => x[0] === k); return o && <button key={k} class="chip" aria-pressed={o[1] === 'true'} onClick={() => device({ options: [[k, String(o[1] !== 'true')]] })}>{tr(name)}</button>; })}
      </div>
      <label title={tr('widthHint')}>{tr('widthSeen')}<select value={t.rate} onChange={(e) => device({ rate: Number(e.currentTarget.value) })}>{[...new Set([...d.info.rates, t.rate ?? 0])].filter(Boolean).sort((a, b) => a - b).map((r) => <option key={r} value={r}>{(r / 1e6).toLocaleString(lang.value)} MHz</option>)}</select></label>
      <Keep />
      {d.info.antennas.length > 1 && <Compare />}
      {full && <div class="grid">
        <label>{tr('center')}<input key={t.center} defaultValue={freqText(t.center ?? 0)} onChange={(e) => { const f = parseFreq(e.currentTarget.value); if (f !== null) device({ center: f }); }} /></label>
      </div>}
    </section>
  );
}
