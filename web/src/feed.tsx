// Aircraft messages for the feeder program of Flightradar24 and others.
import { useEffect, useState } from 'preact/hooks';
import { ago } from './format';
import { lang, tr } from './i18n';
import { api } from './state';

interface State { address: string; error: string | null; clients: number; messages: number; last: number | null }
export function Feed({ on, set }: { on: boolean; set: (on: boolean) => void }) {
  const [s, setS] = useState<State | null>(null);
  useEffect(() => { const load = () => void api<State>('GET', '/feed').then(setS).catch(() => {}); load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [on]);
  return (
    <section class="panel">
      <h2>{tr('fdTitle')}</h2>
      <p class="muted">{tr('fdHint')}</p>
      <label class="check"><input type="checkbox" checked={on} onChange={(e) => set(e.currentTarget.checked)} />{tr('fdOn')}</label>
      {on && s && <>
        {s.error ? <p class="bad">{s.address}: {s.error}</p>
          : <p role="status">{s.clients ? `${tr('fdConnected')}: ${s.clients}` : tr('fdNobody')} · {s.messages.toLocaleString(lang.value)} {tr('fdMessages')}{s.last ? ` · ${tr('fdLast')} ${ago(s.last)}` : ''}</p>}
        <details><summary>{tr('fdSetup')}</summary>
          <ol><li>{tr('fdStep1')}<br /><code>wget -qO- https://fr24.com/install.sh | sudo bash -s</code></li><li>{tr('fdStep2')}<pre>{`receiver="beast-tcp"\nhost="${s.address}"\nmlat="no"\nmlat-without-gps="no"\nbs="no"\nraw="no"`}</pre></li><li>{tr('fdStep3')}</li></ol>
          <p class="muted">{tr('fdKey')}</p></details>
      </>}
    </section>
  );
}
