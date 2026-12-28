// The wheel zooms the map without steps, around the pointer. Leaflet itself only jumps from one level to the next.
import L from 'leaflet';

/** Pixels of the wheel for one level; a pinch on a touchpad arrives as a wheel with Ctrl and much smaller numbers. */
const LEVEL = 160, PINCH = 40;
/** How fast the picture follows, in milliseconds. */
const FOLLOW = 70;
/** What Leaflet has inside for its own pinching; there is no public way to move without reporting an end each time. */
type Inside = L.Map & { _animatingZoom?: boolean; _stop(): void; _moveStart(zoom: boolean, quiet: boolean): void; _move(c: L.LatLng, z: number, how: object): void; _moveEnd(zoom: boolean): void };

export function smoothWheel(map: L.Map): () => void {
  const m = map as Inside, box = m.getContainer(), still = matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0, target = 0, shown = 0, before = 0, point = L.point(0, 0);
  const between = () => { box.classList.toggle('between', m.getZoom() % 1 !== 0); };
  const end = () => { if (!frame) return; cancelAnimationFrame(frame); frame = 0; m._moveEnd(true); };
  const step = (now: number) => {
    // A button or a search moved the map meanwhile and reports its own end.
    if (m._animatingZoom || m.getZoom() !== shown) { frame = 0; return; }
    const left = target - shown, z = still.matches || Math.abs(left) < 0.004 ? target : shown + left * (1 - Math.exp(-Math.max(1, now - before) / FOLLOW));
    before = now;
    // What is under the pointer stays there.
    const at = m.containerPointToLatLng(point), center = m.unproject(m.project(at, z).subtract(point.subtract(m.getSize().divideBy(2))), z);
    // Like a pinch: the tiles that are there grow, new ones are fetched at the end.
    m._move(center, z, { pinch: true, round: false });
    shown = m.getZoom();
    if (z === target) end(); else frame = requestAnimationFrame(step);
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    if (m._animatingZoom) return;
    const d = Math.max(-200, Math.min(200, L.DomEvent.getWheelDelta(e))) / (e.ctrlKey ? PINCH : LEVEL);
    if (!d) return;
    const from = frame ? target : m.getZoom(), to = Math.max(m.getMinZoom(), Math.min(m.getMaxZoom(), from + d));
    point = m.mouseEventToContainerPoint(e);
    if (!frame) {
      if (to === from) return;
      m._stop();
      m._moveStart(true, false);
      shown = m.getZoom();
      before = performance.now();
      frame = requestAnimationFrame(step);
    }
    target = to;
  };
  box.addEventListener('wheel', wheel, { passive: false });
  m.on('zoom zoomend', between);
  between();
  // Taking hold of the map stops it.
  box.addEventListener('pointerdown', end, true);
  return () => { cancelAnimationFrame(frame); frame = 0; m.off('zoom zoomend', between); box.removeEventListener('wheel', wheel); box.removeEventListener('pointerdown', end, true); };
}
