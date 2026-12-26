// What disturbs the reception, recognised by its pattern while the receiver was used, and what to do about it.
import { useEffect, useState } from 'preact/hooks';
import { ago, freqText } from './format';
import { lang, tr } from './i18n';
import { antennaName } from './receiver';
import { api, say } from './state';
import { every } from './poll';

interface Source { kind: 'switching' | 'ethernet' | 'humps'; antenna: string | null; every: number | null; wanders: boolean; first: number; last: number; places: { from: number; to: number; db: number; last: number }[] }
const TITLE = { switching: 'ifSwitching', ethernet: 'ifEthernet', humps: 'ifHumps' } as const;
const HINT = { switching: 'ifSwitchingHint', ethernet: 'ifEthernetHint', humps: 'ifHumpsHint' } as const;
const num = (v: number, d = 0) => v.toLocaleString(lang.value, { maximumFractionDigits: d });

export function Interference() {
  const [list, setList] = useState<Source[] | null>(null);
  const load = () => void api<Source[]>('GET', '/interference').then(setList).catch(() => {});
  useEffect(() => { load(); const t = every(30_000, load); return () => t(); }, []);
  if (!list) return null;
  return (
    <section class="panel">
      <div class="title"><h2>{tr('ifTitle')}</h2>{list.length > 0 && <button class="link" onClick={() => void api('DELETE', '/interference').then(load).catch((e) => say(e.message))}>{tr('ifForget')}</button>}</div>
      {!list.length && <p class="muted">{tr('ifNone')}</p>}
      {list.map((s) => (
        <div key={`${s.kind}${s.antenna}${s.every}`} class="ripple">
          <b>{tr(TITLE[s.kind])}</b>
          {s.every !== null && <> · {tr('ifEvery')} {num(s.every / 1000, 1)} kHz</>}{s.antenna && <> · {antennaName(s.antenna)}</>}
          <p>{tr(HINT[s.kind])}{s.kind === 'switching' && s.wanders && ` ${tr('ifWanders')}`}</p>
          <small class="muted">{s.places.map((p) => `${freqText(Math.round(p.from / 1e4) * 1e4)} – ${freqText(Math.round(p.to / 1e4) * 1e4)}: ${s.kind === 'ethernet' ? `${num(p.db)} ${tr('ifLines')}` : `${num(p.db)} dB`} (${ago(p.last)})`).join(' · ')}</small>
        </div>
      ))}
      {list.length > 0 && <p class="muted">{tr('ifTest')}</p>}
    </section>
  );
}
