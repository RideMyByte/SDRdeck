// Does everything still work? What each decoder received and when, and what the receiver itself reports.
import { serverNow } from './clock';
import { useEffect, useState } from 'preact/hooks';
import { freqText } from './format';
import { lang, tr, type Key } from './i18n';
import { decoderName } from './i18n';
import { admin, api, say } from './state';

type State = 'error' | 'garbled' | 'silent' | 'never' | 'unused' | 'works' | 'off' | 'missing';
interface Row { id: string; name: string; class: string; state: State; first: number | null; last: number | null; count: number; freq: number | null; minutes: number; quiet: number; note: string | null }
interface Data { decoders: Row[]; hot: { from: number; to: number; center: number; antenna: string | null }[]; messages: { time: number; error: boolean; text: string; count: number }[]; error: string | null; overruns: number; peak: number; running: boolean; rounds: { from: number; to: number; center: number; decoders: { id: string; freq: number; count: number }[] }[] }
const GROUPS: [State[], Key, Key | null][] = [[['error', 'garbled', 'silent'], 'ckLook', null], [['works'], 'ckWorks', null], [['never'], 'ckNever', 'ckNeverHint'], [['unused'], 'ckUnused', 'ckUnusedHint'], [['missing', 'off'], 'ckOff', null]];
const when = (ms: number) => new Date(ms).toLocaleString(lang.value, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const ago = (ms: number) => { const m = Math.max(0, Math.round((serverNow() - ms) / 60_000)), f = new Intl.RelativeTimeFormat(lang.value, { numeric: 'auto', style: 'short' }); return m < 60 ? f.format(-m, 'minute') : m < 2880 ? f.format(-Math.round(m / 60), 'hour') : f.format(-Math.round(m / 1440), 'day'); };
const span = (m: number) => (m < 120 ? `${m} min` : `${Math.round(m / 60).toLocaleString(lang.value)} h`);

interface Hours { rounds: boolean; rounds_from: number; rounds_to: number }
/** Visits at night, and what they brought. */
function Rounds({ d }: { d: Data }) {
  const [s, set] = useState<Hours | null>(null);
  useEffect(() => { if (admin.value) void api<Hours>('GET', '/settings').then(set).catch(() => {}); }, []);
  const save = async (v: Partial<Hours>) => { try { const now = await api<Hours>('GET', '/settings'); await api('PUT', '/settings', { ...now, ...v }); set({ ...now, ...v }); } catch (e) { say((e as Error).message); } };
  const name = (id: string) => decoderName(d.decoders.find((r) => r.id === id) ?? { id, name: id });
  const hour = (k: 'rounds_from' | 'rounds_to') => <select aria-label={tr(k === 'rounds_from' ? 'ckFrom' : 'ckTo')} value={s![k]} onChange={(e) => void save({ [k]: Number(e.currentTarget.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{h}:00</option>)}</select>;
  if (!s && !d.rounds.length) return null;
  return <section class="panel"><h2>{tr('ckRounds')}</h2><p class="muted">{tr('ckRoundsHint')}</p>
    {s && <label class="check"><input type="checkbox" checked={s.rounds} onChange={(e) => void save({ rounds: e.currentTarget.checked })} />{tr('ckRoundsOn')}</label>}
    {s?.rounds && <p class="inline">{tr('ckFrom')} {hour('rounds_from')} {tr('ckTo')} {hour('rounds_to')}</p>}
    {d.rounds.length > 0 && <ul class="plain">{d.rounds.slice(0, 20).map((r) => { const got = r.decoders.filter((f) => f.count > 0), ids = [...new Set(r.decoders.map((f) => f.id))];
      return <li key={r.from}><span>{got.length ? <b>{got.map((f) => `${name(f.id)}: ${f.count}`).join(', ')}</b> : tr('ckNothing')}<br /><small class="muted">{tr('ckTried')}: {ids.map(name).join(', ')}</small></span><small class="muted right">{when(r.from)}<br />{freqText(r.center)}</small></li>; })}</ul>}
  </section>;
}

export function Check() {
  const [d, set] = useState<Data | null>(null);
  useEffect(() => {
    const load = () => api<Data>('GET', '/check').then(set).catch((e) => say(e.message));
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 20_000);
    return () => clearInterval(t);
  }, []);
  if (!d) return <p class="muted">{tr('loading')}</p>;
  const note = (r: Row) => r.state === 'error' ? r.note : r.state === 'missing' ? `${tr('ckMissing')}: ${r.note?.split('/').pop() ?? ''}` : r.state === 'off' ? tr('ckSwitchedOff') : r.state === 'garbled' ? tr('ckGarbled')
    : r.state === 'silent' ? `${tr('ckSilent')} ${span(r.quiet)}` : r.state === 'never' ? `${tr('ckListened')} ${span(r.minutes)}` : '';
  const row = (r: Row) => <li key={r.id}><span><b>{decoderName(r)}</b>{note(r) && <><br /><small class={r.state === 'error' || r.state === 'garbled' ? 'bad' : 'muted'}>{note(r)}</small></>}</span>
    {r.last != null && <span class="right"><span title={when(r.last)}>{ago(r.last)}</span><br /><small class="muted">{r.count.toLocaleString(lang.value)} {tr('messages')}{r.freq != null && ` · ${freqText(r.freq)}`}</small></span>}</li>;
  const hot = d.hot.filter((h) => serverNow() - h.to < 86_400_000), fine = d.running && !d.error && !hot.length && !d.messages.length;
  return (
    <div class="check-page">
      <section class="panel"><h2>{tr('device')}</h2>
        {d.error ? <p class="bad">{d.error}</p> : !d.running ? <p class="bad">{tr('ckNotRunning')}</p> : fine && <p>{tr('ckFine')}</p>}
        {d.overruns > 0 && <p>{tr('ckLost')}: {d.overruns.toLocaleString(lang.value)}</p>}
        {hot.length > 0 && <><h3>{tr('ckHot')}</h3><p class="muted">{tr('ckHotHint')}</p><ul class="plain">{hot.slice(0, 8).map((h) => <li key={h.from}><span>{freqText(h.center)}{h.antenna && ` · ${h.antenna}`}</span><small class="muted">{when(h.from)} · {Math.max(5, Math.round((h.to - h.from) / 1000))} s</small></li>)}</ul></>}
        {d.messages.length > 0 && <><h3>{tr('ckDriver')}</h3><ul class="plain">{d.messages.map((m) => <li key={m.text}><span class={m.error ? 'bad' : ''}>{m.text}</span><small class="muted">{when(m.time)}{m.count > 1 && ` · ${m.count}×`}</small></li>)}</ul></>}
      </section>
      <Rounds d={d} />
      {GROUPS.map(([states, title, hint]) => {
        const v = d.decoders.filter((r) => states.includes(r.state));
        if (!v.length) return null;
        const body = <>{hint && <p class="muted">{tr(hint)}</p>}<ul class="plain">{v.map(row)}</ul></>;
        return states.includes('missing') || states.includes('unused')
          ? <details key={title} class="panel"><summary>{tr(title)} <small class="muted">{v.length}</small></summary>{body}</details>
          : <section key={title} class="panel"><h2>{tr(title)} <small class="muted">{v.length}</small></h2>{body}</section>;
      })}
    </div>
  );
}
