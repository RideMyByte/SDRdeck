import { useEffect, useState } from 'preact/hooks';
import { freqText, parseFreq } from './format';
import { decoderName, lang, tr } from './i18n';
import { every } from './poll';
import { inside, NETWORKS } from './presets';
import { api, say, type Active, type DecoderInfo, type Device, type Tuning } from './state';

export interface Extra { id: string; name: string; on: boolean; source: string; address: string; tuning: Tuning; decoders: string[] }
interface Found { label: string; source: string; same: boolean }
interface State { running: { id: string; connected: boolean; running: boolean; error: string | null; device: Device['info']; tuning: Tuning; usable: number; peak: number; overruns: number }[]; active: (Active & { receiver: string })[]; devices: Found[]; program: boolean }
/** Rates RTL-SDR sticks work with; for others the device says so itself. */
const RATES = [1_024_000, 1_536_000, 2_048_000, 2_560_000];
export function Receivers({ list, decoders, save }: { list: Extra[]; decoders: DecoderInfo[]; save: (v: Extra[]) => Promise<unknown> | void }) {
  const [state, set] = useState<State | null>(null), [draft, edit] = useState<Extra | null>(null);
  const load = () => api<State>('GET', '/receivers').then(set).catch((e) => say(e.message));
  useEffect(() => { void load(); return every(5000, load); }, []);
  if (!state) return null;
  const free = state.devices.filter((d) => !list.some((r) => r.source === d.source));
  const add = (p: (typeof NETWORKS)[number]) => edit({ id: `r${Math.random().toString(36).slice(2, 10)}`, name: p.name, on: true, source: free[0]?.source ?? '', address: '', tuning: { center: p.center, rate: p.rate, agc: true }, decoders: p.decoders });
  const store = async (v: Extra[]) => { await save(v); await load(); };
  const mhz = (r?: number) => `${((r ?? 0) / 1e6).toLocaleString(lang.value)} MS/s`;
  return (
    <section class="panel receivers">
      <h2>{tr('rxTitle')}</h2>
      <p class="muted">{tr('rxHint')}</p>
      <ul class="plain">{list.map((r) => {
        const s = state.running.find((x) => x.id === r.id), a = state.active.filter((x) => x.receiver === r.name);
        return <li key={r.id}><span><b>{r.name}</b> {freqText(r.tuning.center ?? 0)} · {mhz(r.tuning.rate)}<br />
          <small class={s?.running && s.connected ? 'good' : 'muted'}>{!r.on ? tr('rxOff') : s?.connected && s.running ? `${tr('rxRuns')} · ${Math.round(s.peak)} dBFS${s.overruns ? ` · ${tr('rxLost')} ${s.overruns}` : ''}` : tr('rxWaits')}</small>
          {r.on && s?.error && <small class="bad"> {s.error}</small>}
          {a.map((x) => <small key={`${x.decoder}${x.freq}`} class="muted"><br />{decoderName({ id: x.decoder, name: x.name })} {freqText(x.freq)}: {x.events}{x.error && <span class="bad"> {x.error}</span>}</small>)}</span>
          <span class="chips"><button class="link" onClick={() => void store(list.map((x) => (x === r ? { ...r, on: !r.on } : x)))}>{tr(r.on ? 'rxStop' : 'rxStart')}</button>
          <button class="link" onClick={() => edit(r)}>{tr('change')}</button>
          <button class="link" onClick={() => void store(list.filter((x) => x !== r))}>{tr('remove')}</button></span></li>;
      })}</ul>
      {!draft && <div class="chips">{NETWORKS.map((p) => <button key={p.name} class="chip" onClick={() => add(p)}>+ {p.name}</button>)}</div>}
      {!draft && !state.devices.length && <p class="muted">{tr('rxNone')}</p>}
      {draft && <Form key={draft.id} r={draft} state={state} free={free} decoders={decoders} cancel={() => edit(null)} save={async (r) => { await store(list.some((x) => x.id === r.id) ? list.map((x) => (x.id === r.id ? r : x)) : [...list, r]); edit(null); }} />}
    </section>
  );
}

function Form({ r, state, free, decoders, save, cancel }: { r: Extra; state: State; free: Found[]; decoders: DecoderInfo[]; save: (r: Extra) => Promise<void>; cancel: () => void }) {
  const [v, set] = useState(r), [center, setCenter] = useState(freqText(r.tuning.center ?? 0));
  const f = parseFreq(center), rate = v.tuning.rate ?? RATES[0], own = state.running.find((x) => x.id === r.id)?.device;
  const gain = v.tuning.agc === false ? v.tuning.gains?.[0] : undefined, element = own?.gains[0] ?? { name: 'TUNER', min: 0, max: 49.6, step: 0.1 };
  const devices = [...state.devices.filter((d) => d.source === r.source), ...free.filter((d) => d.source !== r.source)];
  if (r.source && !devices.some((d) => d.source === r.source)) devices.push({ label: `${r.source} (${tr('rxGone')})`, source: r.source, same: false });
  const fit = f === null ? [] : decoders.filter((d) => d.parser !== 'none' && inside(d, f, rate));
  const tune = (t: Partial<Tuning>) => set({ ...v, tuning: { ...v.tuning, ...t } });
  return (
    <form class="grid" onSubmit={(e) => {
      e.preventDefault();
      if (f === null) return say(tr('rxFrequency'));
      // Only what can be received there; an empty list would mean all.
      const chosen = v.decoders.filter((d) => fit.some((x) => x.id === d));
      if (!chosen.length) return say(tr('rxChoose'));
      void save({ ...v, name: v.name.trim(), address: v.source ? '' : v.address.trim(), decoders: chosen, tuning: { ...v.tuning, center: f, rate } });
    }}>
      <label>{tr('name')}<input required maxLength={40} value={v.name} onInput={(e) => set({ ...v, name: e.currentTarget.value })} /></label>
      <label>{tr('rxDevice')}<select value={v.source} onChange={(e) => set({ ...v, source: e.currentTarget.value })}>{devices.map((d) => <option key={d.source} value={d.source}>{d.label}</option>)}<option value="">{tr('rxNetwork')}</option></select></label>
      {!v.source && <label>{tr('rxAddress')}<input required placeholder="192.168.1.20:7373" value={v.address} onInput={(e) => set({ ...v, address: e.currentTarget.value })} /></label>}
      <label>{tr('rxCenter')}<input required value={center} onInput={(e) => setCenter(e.currentTarget.value)} /></label>
      <label>{tr('rxWidth')}<select value={rate} onChange={(e) => tune({ rate: Number(e.currentTarget.value) })}>{[...new Set([...(own?.rates.length ? own.rates : RATES), rate])].sort((a, b) => a - b).map((x) => <option key={x} value={x}>{(x / 1e6).toLocaleString(lang.value, { maximumFractionDigits: 3 })} MHz</option>)}</select></label>
      <label class="check"><input type="checkbox" checked={v.tuning.agc !== false} onChange={(e) => tune(e.currentTarget.checked ? { agc: true, gains: undefined } : { agc: false, gains: [[element.name, Math.round((element.min + element.max) / 2)]] })} />{tr('agc')}</label>
      {gain && <label>{tr('rxGain')} {gain[1]} dB<input type="range" min={element.min} max={element.max} step={element.step || 1} value={gain[1]} onInput={(e) => tune({ gains: [[gain[0], Number(e.currentTarget.value)]] })} /></label>}
      <fieldset class="full"><legend>{tr('decoders')}</legend><div class="chips">{fit.map((d) => <label key={d.id} class="check"><input type="checkbox" checked={v.decoders.includes(d.id)} onChange={(e) => set({ ...v, decoders: e.currentTarget.checked ? [...v.decoders, d.id] : v.decoders.filter((x) => x !== d.id) })} /><span>{decoderName(d)}{!d.available ? <small class="bad"> {tr('notInstalled')}</small> : !d.enabled ? <small class="bad"> {tr('rxDisabled')}</small> : null}</span></label>)}{!fit.length && <span class="muted">{tr('rxNoDecoder')}</span>}</div></fieldset>
      {devices.find((d) => d.source === v.source)?.same && <p class="full muted">{tr('rxSame')}</p>}
      {v.source && !state.program && <p class="full bad">{tr('rxProgram')}</p>}
      <span class="full chips"><button>{tr('save')}</button><button type="button" class="link" onClick={cancel}>{tr('cancel')}</button></span>
    </form>
  );
}
