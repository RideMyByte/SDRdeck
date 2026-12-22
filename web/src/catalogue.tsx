// Everything that can be decoded here, with the places where it is sent. One press tunes the receiver.
import { serverNow } from './clock';
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { dataMode } from './bands';
import { places, way } from './services';
import { freqText } from './format';
import { category, decoderName, lang, tr } from './i18n';
import { decoders, freq, hear, loadDecoders } from './state';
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
            return <li key={d.id}><b>{active.some((a) => a.decoder === d.id && !a.paused) && <i class="lamp on inl" />}{decoderName(d)}</b>
              {w && <small class="muted">{tr(w)} {w === 'catPlan' && <a href="#/plan">{tr('plan')}</a>}</small>}
              {d.hours?.length > 0 && <small class="muted">{tr('catHours')}: {d.hours.map((h) => h.map(local).join('–')).join(', ')}</small>}
              <span class="chips">{places(d).map((f) => <button key={f} class="chip" aria-pressed={freq.value === f} onClick={() => hear(f, dataMode(f, d.id))}>{freqText(f)}</button>)}</span></li>;
          })}</ul>}
        </div>;
      })}
    </div>
  );
}
/** "22:30" UTC as local time. */
function local(t: string) {
  const [h, m] = t.split(':').map(Number), d = new Date(serverNow());
  d.setUTCHours(h, m, 0, 0);
  return d.toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' });
}
