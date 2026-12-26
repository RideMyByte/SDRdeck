// Aircraft messages for the feeder program of Flightradar24 and others.
import { useEffect, useState } from 'preact/hooks';
import { ago } from './format';
import { lang, tr } from './i18n';
import { api, say } from './state';
import { every } from './poll';

export interface Fr24 { on: boolean; email: string; key: string; radar: string }
interface Sharing { share_aircraft: boolean; fr24: Fr24 }
interface State { address: string; error: string | null; clients: number; messages: number; last: number | null; installed: boolean; sending: boolean; said: string | null }
export function Feed({ s, save, reload }: { s: Sharing; save: (n: Sharing) => Promise<void>; reload: () => void }) {
  const [st, setSt] = useState<State | null>(null), [busy, setBusy] = useState(false), f = s.fr24;
  useEffect(() => { const load = () => void api<State>('GET', '/feed').then(setSt).catch(() => {}); load(); const t = every(5000, load); return () => t(); }, [s]);
  const store = (e: SubmitEvent) => {
    e.preventDefault();
    const d = new FormData(e.currentTarget as HTMLFormElement), v = (k: string) => String(d.get(k) ?? '').trim();
    void save({ ...s, fr24: { ...f, email: v('email'), key: v('key'), radar: v('key') === f.key ? f.radar : '' } });
  };
  const signup = async () => {
    setBusy(true);
    try { say(`Flightradar24: ${(await api('POST', '/feed/signup')).radar}`); reload(); } catch (e) { say((e as Error).message); }
    setBusy(false);
  };
  return (
    <section class="panel">
      <h2>{tr('fdTitle')}</h2>
      <p class="muted">{tr('fdHint')}</p>
      <label class="check"><input type="checkbox" checked={s.share_aircraft} onChange={(e) => void save({ ...s, share_aircraft: e.currentTarget.checked })} />{tr('fdOn')}</label>
      {s.share_aircraft && st && <p role="status" class={st.error ? 'bad' : ''}>{st.error ? `${st.address}: ${st.error}` : `${st.address} · ${tr('fdConnected')}: ${st.clients} · ${st.messages.toLocaleString(lang.value)} ${tr('fdMessages')}${st.last ? ` · ${tr('fdLast')} ${ago(st.last)}` : ''}`}</p>}
      <h3>Flightradar24 {f.radar && <small class="muted">{f.radar}</small>}</h3>
      {st && !st.installed && <p class="bad">{tr('fdMissing')}</p>}
      <form class="grid" key={`${f.email}${f.key}`} onSubmit={store}>
        <label>{tr('fdMail')}<input name="email" type="email" autocomplete="off" defaultValue={f.email} /></label>
        <label>{tr('fdKey')}<input name="key" autocomplete="off" pattern="[0-9A-Za-z]{8,64}" defaultValue={f.key} type="password" /></label>
        <button>{tr('save')}</button>
        {f.email && !f.key && <button type="button" disabled={busy || !st?.installed} onClick={() => void signup()}>{tr(busy ? 'loading' : 'fdSignup')}</button>}
      </form>
      <p class="muted">{tr('fdPrivacy')}</p>
      {f.key && <label class="check"><input type="checkbox" checked={f.on} onChange={(e) => void save({ ...s, share_aircraft: s.share_aircraft || e.currentTarget.checked, fr24: { ...f, on: e.currentTarget.checked } })} />{tr('fdSend')}</label>}
      {f.on && st && <p role="status">{tr(st.sending ? 'fdRuns' : 'fdStopped')}{st.said && <><br /><small class="muted">{st.said}</small></>}</p>}
    </section>
  );
}
