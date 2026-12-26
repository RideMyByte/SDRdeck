// The situation at a glance: who was on the air, which broadcasts arrive, what the decoders hear and which
// amateur bands are open. Everything comes from this receiver, so it also works without internet.
import { useEffect, useState } from 'preact/hooks';
import { ago, freqText, POINTS } from './format';
import { lang, tr } from './i18n';
import { api, decoders, hear, loadDecoders, server } from './state';
import { every } from './poll';

interface Call { call: string; khz: number; band: string | null; mode: string; last: number; count: number; km: number | null; locator: string | null; name: string | null }
interface Band { band: string; stations: number; km: number; farthest: string; sectors: number[]; last: number; heard: number }
interface Situation {
  calls: Call[]; bands: Band[];
  radio: { freq: number; name: string; kind: string; last: number }[];
  dab: { freq: number; name: string; services: unknown[]; last: number }[];
  services: { decoder: string; category: string; events: number; last: number }[];
  mesh: { net: string; nodes: number; last: number }[];
}
const WINDOWS = [60, 360, 1440, 10080];
/** Kinds of calls: talking, positions, and digital modes that mostly say where a band is open. */
const VOICE = ['DMR', 'D-STAR', 'D-Star', 'YSF', 'NXDN', 'FM', 'CW'];
const PLACES = ['APRS', 'LORA-APRS'];
const kind = (m: string) => (VOICE.includes(m) ? 'voice' : PLACES.includes(m) ? 'places' : 'digital');
const n = (v: number) => v.toLocaleString(lang.value);

function Rose({ s }: { s: number[] }) {
  const max = Math.max(1, ...s), names = POINTS[lang.value];
  return (
    <svg class="rose" viewBox="-12 -12 24 24" role="img" aria-label={s.map((v, i) => (v ? `${names[i]} ${v}` : '')).filter(Boolean).join(', ')}>
      <circle r="10" />
      {s.map((v, i) => v > 0 && <line key={i} x1="0" y1="0" x2={Math.sin((i * Math.PI) / 4) * 10 * Math.sqrt(v / max)} y2={-Math.cos((i * Math.PI) / 4) * 10 * Math.sqrt(v / max)} />)}
    </svg>
  );
}

export function SituationPage() {
  const [minutes, setMinutes] = useState(1440), [only, setOnly] = useState<'voice' | 'places' | 'digital'>('voice');
  const [s, setS] = useState<Situation | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!decoders.value.decoders.length) void loadDecoders();
    const get = () => api<Situation>('GET', `/situation?minutes=${minutes}`).then((v) => { setS(v); setFailed(false); }).catch(() => setFailed(true));
    void get();
    const i = every(60_000, get);
    return () => i();
  }, [minutes]);
  const clock = server.value.clock;
  const name = (id: string) => decoders.value.decoders.find((d) => d.id === id)?.name ?? id;
  if (!s) return <div class="splash">{tr(failed ? 'error' : 'loading')}</div>;
  const calls = s.calls.filter((c) => kind(c.mode) === only);
  const groups = new Map<string, number>();
  for (const c of calls) groups.set(`${c.band ?? freqText(c.khz * 1e3)} · ${c.mode}`, (groups.get(`${c.band ?? freqText(c.khz * 1e3)} · ${c.mode}`) ?? 0) + 1);
  return (
    <div class="situation">
      <section class="panel">
        <h1>{tr('situation')}</h1>
        <p class="muted">{tr('situationHint')}</p>
        <div class="chips" role="group" aria-label={tr('situationWindow')}>
          {WINDOWS.map((m) => <button key={m} class="chip" aria-pressed={minutes === m} onClick={() => setMinutes(m)}>{m < 1440 ? `${m / 60} h` : m === 1440 ? '24 h' : '7 d'}</button>)}
        </div>
        {clock && <p class={clock.synced ? 'muted' : 'bad'}>{tr('clock')}: {clock.synced ? tr(`clock_${clock.source}` as never) : tr('clockNone')}</p>}
      </section>

      <section class="panel">
        <h2>{tr('openBands')}</h2>
        <p class="muted">{tr('openBandsHint')}</p>
        {s.bands.length === 0 ? <p>{tr('openBandsNone')}</p> : <div class="scroll"><table>
          <thead><tr><th>{tr('band')}</th><th>{tr('openNow')}</th><th>{tr('farthest')}</th><th>{tr('directions')}</th></tr></thead>
          <tbody>{s.bands.map((b) => <tr key={b.band} class={b.stations ? 'open' : ''}>
            <th>{b.band}</th>
            <td>{b.stations ? `${n(b.stations)} ${tr('stationsShort')}` : <span class="muted">{tr('lastHeard')} {ago(b.heard)}</span>}</td>
            <td>{b.stations ? `${n(b.km)} km · ${b.farthest}` : ''}</td>
            <td>{b.stations > 0 && <Rose s={b.sectors} />}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>

      <section class="panel">
        <h2>{tr('whoWasOnAir')}</h2>
        <div class="chips" role="group">
          {(['voice', 'places', 'digital'] as const).map((k) => <button key={k} class="chip" aria-pressed={only === k} onClick={() => setOnly(k)}>{tr(`calls_${k}`)} <small>{n(s.calls.filter((c) => kind(c.mode) === k).length)}</small></button>)}
        </div>
        {groups.size > 0 && <p class="muted">{[...groups].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([g, v]) => `${g}: ${n(v)}`).join(' · ')}</p>}
        {calls.length === 0 ? <p>{tr('nobodyHeard')}</p> : <div class="scroll"><table>
          <thead><tr><th>{tr('callsign')}</th><th>{tr('mode')}</th><th>{tr('frequency')}</th><th>{tr('when')}</th><th>{tr('distance')}</th></tr></thead>
          <tbody>{calls.slice(0, 60).map((c) => <tr key={`${c.call}${c.khz}${c.mode}`}>
            <th>{c.call}{c.name && <small class="muted"> {c.name}</small>}</th><td>{c.mode}</td>
            <td><button class="link" onClick={() => hear(c.khz * 1e3, c.khz < 30000 ? (c.khz < 10000 ? 'lsb' : 'usb') : 'nfm')}>{freqText(c.khz * 1e3)}</button></td>
            <td>{ago(c.last)}{c.count > 1 && <small class="muted"> · {n(c.count)}×</small>}</td><td>{c.km != null ? `${n(c.km)} km` : c.locator ?? ''}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>

      <section class="panel">
        <h2>{tr('broadcastsHeard')}</h2>
        {s.radio.length + s.dab.length === 0 ? <p>{tr('nothingInWindow')}</p> : <div class="chips">
          {s.radio.map((r) => <button key={r.freq} class="chip" onClick={() => hear(r.freq, 'wfm')}>{r.name || freqText(r.freq)} <small>{freqText(r.freq)} · {ago(r.last)}</small></button>)}
          {s.dab.map((d) => <span key={d.freq} class="chip">DAB+ {d.name || freqText(d.freq)} <small>{n(d.services.length)} {tr('programmes')} · {ago(d.last)}</small></span>)}
        </div>}
      </section>

      <section class="panel">
        <h2>{tr('servicesHeard')}</h2>
        {s.services.length === 0 ? <p>{tr('nothingInWindow')}</p> : <div class="scroll"><table>
          <tbody>{s.services.map((v) => <tr key={v.decoder}><th>{name(v.decoder)}</th><td>{n(v.events)}</td><td>{ago(v.last)}</td></tr>)}</tbody>
        </table></div>}
        {s.mesh.length > 0 && <p>{tr('meshNodes')}: {s.mesh.map((m) => `${m.net} ${n(m.nodes)}`).join(' · ')}</p>}
      </section>
    </div>
  );
}
