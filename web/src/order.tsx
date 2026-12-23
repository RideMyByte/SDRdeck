// The order of importance of everything that wants the receiver. Lines are dragged, or moved with the arrow keys.
import { useRef, useState } from 'preact/hooks';
import { tr } from './i18n';
import { moved } from './format';

export interface Rank { key: string; name: string; /** "meteor", "small" or a catalogue number, and the lowest height in degrees. */ who?: string | null; from?: number | null }
const title = (r: Rank) => r.name || tr(r.key === 'listeners' ? 'orListeners' : r.who === 'meteor' ? 'orMeteor' : r.who === 'small' ? 'orSmall' : 'orSatellites');

export function Order({ list, save, rest, own }: { list: Rank[]; save: (keys: string[]) => void; /** Change the height of the line for all others. */ rest: (from: number) => void; /** Satellites that can have a line of their own. */ own: [number, string][] }) {
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null), box = useRef<HTMLOListElement>(null);
  const shown = drag ? moved(list, drag.from, drag.to) : list;
  const people = shown.findIndex((r) => r.key === 'listeners');
  /** The place whose middle is closest to the pointer. */
  const at = (y: number) => {
    const m = [...(box.current?.children ?? [])].map((c) => { const r = c.getBoundingClientRect(); return Math.abs(r.top + r.height / 2 - y); });
    return m.indexOf(Math.min(...m));
  };
  const drop = (from: number, to: number) => { if (from !== to && to >= 0 && to < list.length) save(moved(list, from, to).map((r) => r.key)); };
  const keys = list.map((r) => r.key), deg = (v: string) => Math.max(0, Math.min(90, Math.round(Number(v) || 0)));
  const height = (r: Rank, v: string) => (r.who ? save(keys.map((k) => (k === r.key ? `sat:${r.who}:${deg(v)}` : k))) : rest(deg(v)));
  const add = (e: SubmitEvent) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget as HTMLFormElement), key = `sat:${f.get('who')}:${deg(String(f.get('from')))}`, at = keys.indexOf('satellites');
    if (!keys.includes(key)) save([...keys.slice(0, at), key, ...keys.slice(at)]);
  };
  return (<>
    <ol class="order" ref={box}>{shown.map((r, i) => {
      const place = list.findIndex((x) => x.key === r.key), name = title(r);
      return (
        <li key={r.key} class={`${drag && i === drag.to ? 'held' : ''} ${r.key === 'listeners' ? 'people' : ''}`}>
          <button class="grip" aria-label={`${name}: ${tr('orMove')}`} title={tr('orMove')}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDrag({ from: place, to: place }); }}
            onPointerMove={(e) => { if (drag) { const to = at(e.clientY); if (to !== drag.to) setDrag({ ...drag, to }); } }}
            onPointerUp={() => { if (drag) drop(drag.from, drag.to); setDrag(null); }}
            onPointerCancel={() => setDrag(null)}
            onKeyDown={(e) => { const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0; if (d) { e.preventDefault(); drop(place, place + d); } }}>≡</button>
          <span>{i + 1}. <b>{name}</b>{r.key !== 'listeners' && <small class="muted"> {tr(i > people ? 'orFree' : 'orAlways')}</small>}</span>
          {r.from != null && <label class="from">{tr('orFrom')} <input key={r.from} type="number" min={0} max={90} defaultValue={String(r.from)} aria-label={`${name}: ${tr('orFrom')}`} onChange={(e) => height(r, e.currentTarget.value)} />°</label>}
          {r.who && <button class="link" aria-label={`${name}: ${tr('remove')}`} title={tr('remove')} onClick={() => save(keys.filter((k) => k !== r.key))}>✕</button>}
        </li>);
    })}</ol>
    <form class="order-add" onSubmit={add}>
      <select name="who" aria-label={tr('orWho')}><option value="meteor">{tr('orMeteor')}</option><option value="small">{tr('orSmall')}</option>{own.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
      <label class="from">{tr('orFrom')} <input name="from" type="number" min={0} max={90} defaultValue="50" required />°</label>
      <button>{tr('orAdd')}</button>
    </form>
  </>  );
}
