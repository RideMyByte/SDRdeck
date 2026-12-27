// Everything that can be decoded here, with the places where it is sent. One press tunes the receiver.
import { serverNow } from './clock';
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { dataMode, together } from './bands';
import { places, way } from './services';
import { Info } from './explain';
import { freqText } from './format';
import { category, decoderName, lang, tr } from './i18n';
import { decoders, freq, hear, loadDecoders, span } from './state';
import { Icon, symbolOf } from './symbols';

const open = signal<string | null>(null);
const ORDER = ['aircraft', 'sonde', 'satellite', 'ship', 'aprs', 'mesh', 'spot', 'voice', 'picture', 'weather', 'time', 'sensor', 'pager', 'beacon', 'other'];
const rank = (c: string) => { const i = ORDER.indexOf(c); return i < 0 ? ORDER.length : i; };

export function Catalogue() {
  useEffect(() => void loadDecoders(), []);
  const list = decoders.value.decoders.filter((d) => d.available && d.enabled && d.category !== 'radio'), active = decoders.value.active;
  const groups = [...new Set(list.map((d) => d.category))].sort((a, b) => rank(a) - rank(b));
  return (
    <div class="catalogue">
      {groups.map((c) => {
        const mine = list.filter((d) => d.category === c).sort((a, b) => decoderName(a).localeCompare(decoderName(b), lang.value)), on = open.value === c;
        return <div key={c}>
          <button class="head" aria-expanded={on} onClick={() => (open.value = on ? null : c)}><Icon of={symbolOf(c)} /><b>{category(c)}</b><small>{mine.length}</small></button>
          {on && <ul class="plain">{mine.map((d) => {
            const w = way(d);
            return <li key={d.id}><b>{active.some((a) => a.decoder === d.id && !a.paused) && <i class="lamp on inl" />}{decoderName(d)}</b><Info id={d.id} name={decoderName(d)} />
              {w && <small class="muted">{tr(w)} {w === 'catPlan' && <a href="#/results/ahead">{tr('upcoming')}</a>}</small>}
              {d.hours?.length > 0 && <small class="muted">{tr('catHours')}: {d.hours.map((h) => h.map(local).join('–')).join(', ')}</small>}
              <span class="chips">{together(places(d), span.value.usable).map((g) => <Places key={g[0]} list={g} id={d.id} />)}</span></li>;
          })}</ul>}
        </div>;
      })}
    </div>
  );
}
/** Neighbours share one button, because all of them are received at once. The single ones appear when it is chosen. */
function Places({ list, id }: { list: number[]; id: string }) {
  const here = list.includes(freq.value), first = freqText(list[0]), last = freqText(list[list.length - 1]);
  const go = (f: number) => hear(f, dataMode(f, id));
  if (list.length === 1) return <button class="chip" aria-pressed={here} onClick={() => go(list[0])}>{first}</button>;
  const same = first.split(' ')[1] === last.split(' ')[1];
  return <>
    <button class="chip" aria-pressed={here} onClick={() => !here && go(list[0])}>{same ? first.split(' ')[0] : first} – {last} <small>{list.length} {tr('catChannels')}</small></button>
    {here && <span class="singles">{tr('catListen')}: {list.map((f) => <button key={f} class="link" aria-pressed={freq.value === f} onClick={() => go(f)}>{freqText(f)}</button>)}</span>}
  </>;
}
/** "22:30" UTC as local time. */
function local(t: string) {
  const [h, m] = t.split(':').map(Number), d = new Date(serverNow());
  d.setUTCHours(h, m, 0, 0);
  return d.toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' });
}
