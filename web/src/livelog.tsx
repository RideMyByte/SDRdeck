// What just came in, short, in the corner of the map.
import { useRef, useState } from 'preact/hooks';
import { Details, distanceTo, hueOf } from './events';
import { brief, kmText } from './format';
import { category, lang, tr } from './i18n';
import { gather } from './recent';
import { events, stored, type Ev } from './state';
import { Icon, NETS, symbolOf } from './symbols';

const log = stored<{ open: boolean; aircraft: boolean }>('mapLog', { open: false, aircraft: true });
const MOST = 60;

export function LiveLog({ raised, hidden, show }: { raised: boolean; /** Kinds that are switched off on the map. */ hidden: Set<string>; /** Goes to a station on the map. */ show: (e: Ev) => void }) {
  const { open } = log.value;
  return (
    <section class={`livelog ${open ? 'open' : ''} ${raised ? 'raised' : ''}`} aria-label={tr('llTitle')}>
      <div class="bar">
        <button class="fold" aria-expanded={open} onClick={() => (log.value = { ...log.value, open: !open })}><Icon of="list" />{tr('llTitle')}<span aria-hidden="true">{open ? '▾' : '▴'}</span></button>
        {open && <button class="planes" aria-pressed={log.value.aircraft} title={category('aircraft')} aria-label={category('aircraft')} onClick={() => (log.value = { ...log.value, aircraft: !log.value.aircraft })}><Icon of="aircraft" /></button>}
      </div>
      {open && <Lines hidden={hidden} show={show} />}
    </section>
  );
}
function Lines({ hidden, show }: { hidden: Set<string>; show: (e: Ev) => void }) {
  const box = useRef<HTMLUListElement>(null), [held, hold] = useState<ReturnType<typeof gather<Ev>> | null>(null), [read, setRead] = useState<Ev | null>(null);
  const kind = (e: Ev) => (e.category === 'mesh' && e.data?.net ? `mesh:${e.data.net}` : e.category);
  const fresh = gather(events.value, (e) => !hidden.has(kind(e)) && (log.value.aircraft || e.category !== 'aircraft'), MOST);
  // Somebody who scrolled down is reading, so the lines stay where they are.
  const lines = held ?? fresh;
  return (<>
    <ul ref={box} onScroll={(x) => { const down = x.currentTarget.scrollTop > 8; if (down !== !!held) hold(down ? fresh : null); }}>
      {lines.map(({ e, count }) => {
        const d = distanceTo(e), name = e.name ?? e.source;
        return (
          <li key={`${e.category}|${e.decoder}|${e.source ?? e.id}|${e.data?.message ? e.id : ''}`} style={{ '--hue': hueOf(e.category, e.data?.net) }}>
            <button class={e.valid ? '' : 'unsure'} title={e.lat != null ? tr('showMap') : tr('details')} onClick={() => (e.lat != null && e.lon != null ? show(e) : setRead(e))}>
              <time>{new Date(e.time).toLocaleTimeString(lang.value)}</time>
              <span title={(e.category === 'mesh' && NETS[e.data?.net]?.name) || category(e.category)}><Icon of={symbolOf(e.category, e.data?.symbol, e.data?.net)} /></span>
              <span class="text">{name && <b>{name}</b>} {brief(name && e.text.startsWith(name) ? e.text.slice(name.length).replace(/^[\s:,>-]+/, '') : e.text, 90)}</span>
              <small>{count > 1 && `${count}×`} {d != null && kmText(d)}</small>
            </button>
          </li>);
      })}
      {!lines.length && <li class="muted none">{tr('llNone')}</li>}
    </ul>
    {held && <button class="chip newest" onClick={() => { box.current!.scrollTop = 0; hold(null); }}>↑ {tr('llNewest')}</button>}
    {read && <Details e={read} rest={[]} close={() => setRead(null)} />}
  </>);
}
