// The range of a frequency on the map: ground wave, dead zone and sky wave around the station, which bands reach a
// place that was tapped, and the radio weather behind it. The model is in reach.ts.
import { signal } from '@preact/signals';
import L from 'leaflet';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { serverNow } from './clock';
import { askAbout, timeline } from './focus';
import { ago, freqText, kmText, parseFreq } from './format';
import { lang, tr, type Key } from './i18n';
import { open as layersOpen } from './layers';
import { every } from './poll';
import { airOf, far, fits, horizon, middle, reach, ring, sunAt, window_, type Fit, type Propagation } from './reach';
import { api, freq, info, stored } from './state';
import { Icon } from './symbols';

const shown = stored('mapReach', false), folded = stored('mapReachFolded', false);
/** A frequency to look at without tuning; null follows the receiver. */
const own = signal<number | null>(null);
const weather = signal<Propagation | null>(null);
const HAM: [string, number][] = [['160 m', 1.84], ['80 m', 3.65], ['60 m', 5.36], ['40 m', 7.1], ['30 m', 10.12], ['20 m', 14.2], ['17 m', 18.12], ['15 m', 21.2], ['12 m', 24.94], ['10 m', 28.5]];
const GROUND = '#ffb24a', DEAD = '#ff6f61', SKY = '#45d6bc', GREY = '#8a979b';
const HUES: Record<Fit, string> = { good: SKY, ground: GROUND, maybe: '#ffd27a', dead: DEAD, damped: GREY, closed: GREY };
const round = (km: number) => (km >= 1000 ? Math.round(km / 100) * 100 : km >= 100 ? Math.round(km / 10) * 10 : Math.round(km)), kms = (km: number) => kmText(round(km));
const mhzText = (v: number) => v.toLocaleString(lang.value, { maximumFractionDigits: 1 });

export const ReachChip = () => (info.value?.position?.lat == null ? null : <button class="chip rcchip" aria-pressed={shown.value} style={{ '--hue': SKY }} onClick={() => { shown.value = !shown.value; if (shown.value) { folded.value = false; layersOpen.value = false; } }}><Icon of="beacon" />{tr('rcTitle')}</button>);

export function Reach({ map, live }: { map: { current: L.Map | null }; live: boolean }) {
  const p = info.value?.position, lat = p?.lat ?? null, lon = p?.lon ?? null, on = shown.value && lat !== null && lon !== null;
  const [minute, tick] = useState(0), [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    const load = () => { tick((n) => n + 1); void api<Propagation | null>('GET', '/propagation').then((v) => (weather.value = v)).catch(() => {}); };
    load();
    return every(300_000, load);
  }, [on]);
  const hz = own.value ?? freq.value, mhz = hz / 1e6, now = serverNow(), sun = on ? sunAt(now, lat, lon) : 0;
  const air = useMemo(() => airOf(weather.value, now, sun), [weather.value, minute, on]), short = mhz <= 30, r = short ? reach(air, mhz, sun) : null;
  /** Rings from the inside out: from, to, colour. */
  const zones: [number, number, string, Key][] = !on ? [] : r ? [[0, r.ground, GROUND, 'rcGround'], ...(r.skip !== null && r.skip > r.ground ? [[r.ground, r.skip, DEAD, 'rcDead'] as [number, number, string, Key]] : []), ...(r.far !== null ? [[Math.max(r.ground, r.skip ?? 0), r.far, SKY, 'rcSky'] as [number, number, string, Key]] : [])]
    : [[0, horizon(15, 2), GROUND, 'rcHand'], [horizon(15, 2), horizon(15, 300), SKY, 'rcMast'], [horizon(15, 300), horizon(15, 10_000), '#8fc7ff', 'rcPlane']];
  const drawn = live ? zones.map(([a, b, c]) => `${round(a)} ${round(b)} ${c}`).join('|') : '';
  useEffect(() => {
    const m = map.current;
    if (!m || !drawn || lat === null || lon === null) return;
    // Below everything that was heard, and never in the way of a click.
    if (!m.getPane('reach')) { const q = m.createPane('reach'); q.style.zIndex = '300'; q.style.pointerEvents = 'none'; }
    const pen = L.svg({ pane: 'reach' }), g = L.layerGroup().addTo(m);
    for (const z of drawn.split('|')) {
      const [a, b, color] = z.split(' '), outer = ring(lat, lon, Number(b)), hole = Number(a) ? [ring(lat, lon, Number(a))] : [];
      L.polygon([outer, ...hole], { pane: 'reach', renderer: pen, interactive: false, className: 'rczone', color, weight: 1.2, opacity: 0.6, fillColor: color, fillOpacity: color === DEAD ? 0.1 : 0.15 }).addTo(g);
    }
    return () => { if (m.getPane('reach')) { g.remove(); pen.remove(); } };
  }, [drawn, lat, lon]);

  // A tap on the map asks how to hear that place.
  const asking = on && !folded.value && live;
  useEffect(() => {
    const m = map.current;
    if (!m || !asking) return;
    const tap = (e: L.LeafletMouseEvent) => { const q = e.latlng.wrap(); askAbout.value = [q.lat, q.lng]; };
    m.on('click', tap);
    return () => { m.off('click', tap); };
  }, [asking]);
  const place = askAbout.value, target = on && place ? { at: place, km: far([lat, lon], place), sun: sunAt(now, ...middle([lat, lon], place)) } : null;
  useEffect(() => {
    const m = map.current;
    if (!m || !asking || !place) return;
    const c = L.marker(place, { interactive: false, keyboard: false, icon: L.divIcon({ className: 'rctarget', html: '', iconSize: [18, 18] }) }).addTo(m), l = L.polyline([[lat!, lon!], place], { color: '#fff', weight: 1.5, opacity: 0.7, dashArray: '4 6', interactive: false }).addTo(m);
    return () => { if (map.current) { c.remove(); l.remove(); } };
  }, [asking, place]);
  if (!on || layersOpen.value) return null;

  const brief = !r ? `${tr('rcTo')} ${kms(horizon(15, 300))}` : r.skip === null || r.far === null ? `${tr(r.state === 'maybe' ? 'rf_maybe' : r.state === 'near' ? 'rcGround' : r.state === 'damped' ? 'rf_damped' : 'rf_closed')}, ${tr('rcTo')} ${kms(r.ground)}` : r.skip <= r.ground ? `${tr('rcAll')} ${kms(r.far)}` : `${kms(r.skip)} – ${kms(r.far)}`;
  if (folded.value) return <div class="mapreach folded"><div class="title"><span><b>{freqText(hz)}</b> {live ? brief : ''}</span><button class="link" aria-label={tr('showMore')} onClick={() => { folded.value = false; }}>▾</button></div></div>;
  const say = !r ? tr('rcHorizon') : r.state === 'near' ? tr('rcLong') : r.state === 'damped' ? tr('rcDamped') : r.skip === null ? tr(r.state === 'maybe' ? 'rcEdge' : 'rcClosed') : [r.skip <= r.ground && `${tr('rcNoGap')} ${kms(r.far!)}.`, r.state === 'maybe' && tr('rcMaybe'), r.on && tr('rcOn')].filter(Boolean).join(' ');
  const best = target && window_(air, target.km, target.sun), flare = /^[MX]/i.test(air.xray) && sun > 0;
  const set = (v: string) => { const f = parseFreq(v); if (f && f >= 10e3 && f < 300e9) own.value = f; setText(null); };
  return (
    <section class={`mapreach ${timeline.value ? 'above' : ''}`} aria-label={tr('rcTitle')}>
      <div class="title"><h2>{tr('rcTitle')}</h2><span><button class="link" aria-label={tr('rcFold')} onClick={() => (folded.value = true)}>▴</button><button class="link" aria-label={tr('close')} onClick={() => { shown.value = false; askAbout.value = null; }}>✕</button></span></div>
      <form class="rcdial" onSubmit={(e) => { e.preventDefault(); if (text !== null) set(text); }}>
        <input inputMode="decimal" aria-label={tr('rcFreq')} value={text ?? freqText(hz)} onFocus={(e) => e.currentTarget.select()} onInput={(e) => setText(e.currentTarget.value)} onBlur={() => text !== null && set(text)} />
        <button type="button" class="chip" aria-pressed={own.value === null} title={tr('rcFollowHint')} onClick={() => { own.value = null; setText(null); }}>{tr('rcFollow')}</button>
      </form>
      {live ? <><ul class="zones">{zones.map(([a, b, c, name]) => <li key={name} style={{ '--hue': c }}><i />{tr(name)}<b>{a && r ? `${round(a).toLocaleString(lang.value)} – ${kms(b)}` : `${tr('rcTo')} ${kms(b)}`}</b></li>)}</ul>
      <p>{say}{r?.es && ` ${tr('rcEs')}`}{!r && air.foes * 5 >= mhz && ` ${tr('rcEs')}`}</p></> : <p>{tr('rcOnlyNow')}</p>}
      {live && <button class="rcall" onClick={() => { map.current?.fitBounds(L.latLngBounds(ring(lat!, lon!, zones[zones.length - 1][1])).pad(0.03)); if (map.current!.getSize().x < 600) folded.value = true; }}>{tr('rcShow')}</button>}
      {live && <><h3>{target ? `${tr('rcFrom')}: ${kms(target.km)}` : tr('rcBands')}{target && <button class="link" aria-label={tr('reset')} onClick={() => (askAbout.value = null)}>✕</button>}</h3>
      {target ? <p>{best ? <>{tr('rcTry')} <b>{mhzText(best.best)} MHz</b>, {tr('rcUse')} {mhzText(best.low)}–{mhzText(best.high)} MHz</> : tr('rcNothing')}</p> : <p class="muted">{tr('rcAsk')}</p>}
      <div class="rcbands">{HAM.map(([name, f]) => {
        const x = reach(air, f, sun), fit: Fit = target ? fits(air, f, target.km, target.sun) : x.state === 'open' ? 'good' : x.state === 'near' ? 'ground' : x.state;
        return <button key={name} aria-pressed={hz === f * 1e6} style={{ '--hue': HUES[fit] }} onClick={() => { own.value = f * 1e6; setText(null); }}><b>{name}</b><small>{!target && x.far !== null ? `${x.skip! <= x.ground ? 0 : round(x.skip!)}–${kms(x.far)}` : tr(`rf_${fit}`)}</small></button>;
      })}</div></>}
      <h3>{tr('rcWeather')}</h3>
      {weather.value && <p><b class={air.k >= 5 ? 'bad' : ''}>{tr(air.k >= 5 ? 'rcStorm' : air.k >= 4 ? 'rcRestless' : 'rcCalm')}</b> · K {Math.round(air.k)} · {tr('flux')} {Math.round(air.flux)}</p>}
      {flare && <p class="bad">{tr('rcFlare')}</p>}
      <p>MUF {tr('rcWide')} <b>{mhzText(air.muf)} MHz</b> · foF2 {tr('rcSteep')} <b>{mhzText(air.fof2)} MHz</b></p>
      <p class="muted"><small>{air.at !== null ? `${tr('rcMeasured')}: ${air.names.join(', ')} (${ago(air.at)}). KC2G, N0NBH. ` : `${tr('rcGuess')} `}{tr('rcRough')}</small></p>
    </section>
  );
}
