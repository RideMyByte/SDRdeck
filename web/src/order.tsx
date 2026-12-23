// The order of importance of everything that wants the receiver. Lines are dragged, or moved with the arrow keys.
import { useRef, useState } from 'preact/hooks';
import { tr } from './i18n';
import { moved } from './format';

export interface Rank { key: string; name: string }

export function Order({ list, save }: { list: Rank[]; save: (keys: string[]) => void }) {
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null), box = useRef<HTMLOListElement>(null);
  const shown = drag ? moved(list, drag.from, drag.to) : list;
  const people = shown.findIndex((r) => r.key === 'listeners');
  /** The place whose middle is closest to the pointer. */
  const at = (y: number) => {
    const m = [...(box.current?.children ?? [])].map((c) => { const r = c.getBoundingClientRect(); return Math.abs(r.top + r.height / 2 - y); });
    return m.indexOf(Math.min(...m));
  };
  const drop = (from: number, to: number) => { if (from !== to && to >= 0 && to < list.length) save(moved(list, from, to).map((r) => r.key)); };
  return (
    <ol class="order" ref={box}>{shown.map((r, i) => {
      const place = list.findIndex((x) => x.key === r.key), name = r.name || tr(r.key === 'listeners' ? 'orListeners' : 'orSatellites');
      return (
        <li key={r.key} class={`${drag && i === drag.to ? 'held' : ''} ${r.key === 'listeners' ? 'people' : ''}`}>
          <button class="grip" aria-label={`${name}: ${tr('orMove')}`} title={tr('orMove')}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDrag({ from: place, to: place }); }}
            onPointerMove={(e) => { if (drag) { const to = at(e.clientY); if (to !== drag.to) setDrag({ ...drag, to }); } }}
            onPointerUp={() => { if (drag) drop(drag.from, drag.to); setDrag(null); }}
            onPointerCancel={() => setDrag(null)}
            onKeyDown={(e) => { const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0; if (d) { e.preventDefault(); drop(place, place + d); } }}>≡</button>
          <span>{i + 1}. <b>{name}</b>{r.key !== 'listeners' && <small class="muted"> {tr(i > people ? 'orFree' : 'orAlways')}</small>}</span>
        </li>);
    })}</ol>
  );
}
