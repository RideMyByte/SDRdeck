// Which picture of the rain radar belongs to a moment. The weather service has one every five minutes.
const FIVE = 300e3;
/** Bounds in metres of the web map projection. */
export const BOX = [162894, 5729950, 2085194, 7602217] as const;
/** Kept by the weather service, with some room at the edge. */
export const KEPT = 72 * 3600e3;
/** The last measured picture before `until`, or the newest one; null if it is no longer kept. A new one takes some minutes. */
export function measured(now: number, until: number | null): number | null {
  const t = Math.floor(Math.min(now - 1.2 * FIVE, until ?? now) / FIVE) * FIVE;
  return now - t > KEPT ? null : t;
}
export const rainUrl = (t: number) => `https://maps.dwd.de/geoserver/dwd/wms?${new URLSearchParams({ service: 'WMS', version: '1.3.0', request: 'GetMap', layers: 'dwd:Niederschlagsradar', styles: '', format: 'image/png', transparent: 'true', crs: 'EPSG:3857', bbox: BOX.join(), width: '1200', height: '1169', time: new Date(t).toISOString() })}`;
