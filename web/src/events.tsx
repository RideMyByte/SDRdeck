import { dataMode } from './bands';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Info } from './explain';
import { ago, brief, freqText, km, kmText } from './format';
import { Icon, NETS, symbolOf } from './symbols';
import { category, lang, tr } from './i18n';
import { hear, hearDab, info, type Ev } from './state';
import { focus } from './focus';

export const HUE: Record<string, string> = {
  aircraft: '#5aa9e6', ship: '#3fc1b0', aprs: '#f0883e', spot: '#ffb24a', sonde: '#d78bff', sensor: '#8fc95a', mesh: '#ff7a90', pager: '#b9a36b', satellite: '#9c8cff', voice: '#f2d04e', picture: '#e58fd0', beacon: '#c5d86d', radio: '#8fb3c9', weather: '#67c7e8', time: '#a7b0b2', other: '#a7b0b2',
};
export const hueOf = (category: string, net?: string | null) => (category === 'mesh' && net && NETS[net]?.hue) || HUE[category] || HUE.other;
export function distanceTo(e: { lat: number | null; lon: number | null }) {
  const p = info.value?.position;
  return p?.lat != null && p.lon != null && e.lat != null && e.lon != null ? km([p.lat, p.lon], [e.lat, e.lon]) : null;
}
/** Signs of WSJT and the like are cryptic, so the sender gets a name if one is known. */
export function EventRow({ e, full, rest = [] }: { e: Ev; full?: boolean; /** Older ones of the same sender, directly before. */ rest?: Ev[] }) {
  const [open, setOpen] = useState(false), time = new Date(e.time);
  return (
    <li class={`event ${full ? 'full' : ''}`} style={{ '--hue': hueOf(e.category, e.data?.net) }}>
      <span class="sign" title={(e.category === 'mesh' && NETS[e.data?.net]?.name) || category(e.category)}><Icon of={symbolOf(e.category, e.data?.symbol, e.data?.net)} /></span>
      <div class="what"><button class="brief" title={tr('details')} onClick={() => setOpen(true)}>{brief(e.text)}{e.data?.image && <> <Icon of="picture" /></>}{rest.length > 0 && <span class="times">{rest.length + 1}×</span>}</button>
        <Meta e={e} /></div>
      <time title={time.toLocaleString(lang.value)}>{full ? time.toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' }) : ago(e.time)}</time>
      {open && <Details e={e} rest={rest} close={() => setOpen(false)} />}
    </li>
  );
}
function Meta({ e }: { e: Ev }) {
  const d = distanceTo(e);
  return (
    <div class="meta">
      {e.freq != null && <button class="link" title={tr('tune')} onClick={() => { if (e.decoder === 'dab') hearDab(e.freq!, null); else hear(e.freq!, e.category === 'radio' ? 'wfm' : dataMode(e.freq!, e.decoder)); location.hash = '#/listen'; }}>{freqText(e.freq)}</button>}
      {e.lat != null && e.lon != null && <button class="link" title={tr('showMap')} aria-label={tr('showMap')} onClick={() => { focus.value = [e.lat!, e.lon!]; location.hash = '#/map'; }}><Icon of="pin" />{d != null ? kmText(d) : tr('map')}</button>}
      {e.snr != null && <span>{e.snr.toFixed(0)} dB</span>}
      {!e.valid && <span title={tr('unverified')}>? {tr('unverified')}</span>}
    </div>
  );
}
/** The whole message in a window, so that the list stays where it is. */
export function Details({ e, rest, close }: { e: Ev; rest: Ev[]; close: () => void }) {
  const box = useRef<HTMLDialogElement>(null), name = e.name && e.name !== e.source ? `${e.name}${e.source ? ` (${e.source})` : ''}` : e.source;
  useEffect(() => { box.current?.showModal(); }, []);
  return (
    <dialog ref={box} class="viewer detail" aria-label={name ?? category(e.category)} onClose={close} onClick={(x) => x.target === box.current && box.current?.close()}>
      <header><span class="sign"><Icon of={symbolOf(e.category, e.data?.symbol, e.data?.net)} /></span>
        <span><b>{name ?? category(e.category)}</b><br /><small class="muted">{[new Date(e.time).toLocaleString(lang.value), (e.category === 'mesh' && NETS[e.data?.net]?.name) || category(e.category), e.decoder, e.alt != null && `${Math.round(e.alt)} m`].filter(Boolean).join(' · ')}</small></span>
        <button aria-label={tr('close')} title={tr('close')} onClick={() => box.current?.close()}>✕</button></header>
      <div class="body"><p class="whole">{e.text}</p>
        {e.data?.image && <a href={`/api/pictures/${e.data.image}`} target="_blank" rel="noreferrer"><img src={`/api/pictures/${e.data.image}`} alt={e.text} /></a>}
        {rest.length > 0 && <><h4>{tr('before')}</h4><ul class="earlier">{rest.map((r) => <li key={r.id}><time>{new Date(r.time).toLocaleTimeString(lang.value)}</time><span>{r.text}</span></li>)}</ul></>}</div>
      <footer><Meta e={e} /><Info id={e.decoder} name={e.decoder.toUpperCase()} /></footer>
    </dialog>
  );
}
