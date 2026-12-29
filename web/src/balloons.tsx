// The search for weather balloons over all antennas: what it is doing, what it heard, and how to start it.
import { useEffect, useState } from 'preact/hooks';
import { serverNow } from './clock';
import { ago, freqText } from './format';
import { tr } from './i18n';
import { every } from './poll';
import { antennaName } from './receiver';
import { api, edge, info, say } from './state';

interface Look { antenna: string; heard: { freq: number; count: number }[] }
interface Search { running: boolean; following: boolean; manual: boolean; antenna: string | null; since: number; steps: number; seconds: number; looks: Look[]; best: string | null; time: number; error: string | null }

const CODES = ['taken', 'stopped', 'recording', 'soon', 'busy', 'visit'] as const;
/** The hub sends a code for what may happen every day. */
const reason = (e: string) => { const c = CODES.find((k) => k === e); return c ? tr(`soErr_${c}`) : e; };

export function Balloons() {
  const [s, set] = useState<Search | null>(null);
  const load = () => api<Search>('GET', '/sondes/search').then(set).catch(() => {});
  const fast = !!s?.running;
  useEffect(() => { void load(); return every(fast ? 2000 : 15_000, load); }, [fast]);
  const admin = info.value?.user?.role === 'admin', active = fast || !!s?.following;
  const send = async (method: 'POST' | 'DELETE') => { try { await api(method, '/sondes/search'); } catch (e) { say(reason((e as Error).message)); } await load(); };
  if (!s) return null;
  // A part of an antenna's turn counts as well, so that the bar moves.
  const part = fast ? Math.min(0.95, Math.max(0, (serverNow() - s.since) / 1000 / Math.max(1, s.seconds))) : 0;
  return (
    <div class="compare balloons">
      {admin && <div class="chips">
        {!active && <button class="chip" disabled={!edge.value?.device.running} onClick={() => void send('POST')}>{tr('soSearch')}</button>}
        {active && s.manual && <button class="chip" onClick={() => void send('DELETE')}>{tr('soEnd')}</button>}
      </div>}
      {fast && <p role="status"><progress max={Math.max(1, s.steps)} value={s.looks.length + part} /> {s.antenna && <b>{tr('soTry').replace('{0}', antennaName(s.antenna))}</b>} <small class="muted">{tr('soTryHint').replace('{0}', String(s.seconds || 44))}</small></p>}
      {!fast && s.error && <p class="muted">{reason(s.error)}</p>}
      {!fast && !!s.looks.length && <p><b>{s.best ? tr('soFound').replace('{0}', antennaName(s.best)) : tr('soNoneNow')}</b> <small class="muted">{ago(s.time)}</small></p>}
      {!!s.looks.length && <ul class="plain">{s.looks.map((l) => <li key={l.antenna}><span>{antennaName(l.antenna)}</span><span class="muted">{l.heard.map((h) => freqText(h.freq)).join(', ') || tr('soNothing')}</span></li>)}</ul>}
      {!fast && s.following && <p class="muted">{tr('soFollow')}</p>}
    </div>
  );
}
