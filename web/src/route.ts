// Where everything is. The pages follow what somebody wants to do: listen, find something, look at the map or at the
// results, or run the station. A page may have parts: `#/results/messages`.
import { signal } from '@preact/signals';
import type { Key } from './i18n';

export const EXPLORE = ['listen', 'find', 'map', 'results', 'learn', 'infos'] as const;
/** Running the station, for administrators. */
export const OPERATE = ['plans', 'device', 'decoders', 'station', 'system'] as const;
export type Page = (typeof EXPLORE)[number] | (typeof OPERATE)[number] | 'settings';
export interface Part { id: string; name: Key; /** Not for guests; for people with an account who are not administrators. */ only?: 'account' | 'listener' }
export const PARTS: Partial<Record<Page, Part[]>> = {
  find: [{ id: 'stations', name: 'stations' }, { id: 'bands', name: 'bands' }],
  learn: [{ id: 'path', name: 'lnPath' }, { id: 'lookup', name: 'learn' }, { id: 'aids', name: 'lnAids' }],
  results: [
    { id: 'overview', name: 'overview' }, { id: 'messages', name: 'messages' }, { id: 'media', name: 'mediaAll' }, { id: 'weather', name: 'c_weather' }, { id: 'sondes', name: 'c_sonde' },
    { id: 'chat', name: 'chat' }, { id: 'nodes', name: 'nodes', only: 'account' }, { id: 'mesh', name: 'meTitle', only: 'account' }, { id: 'calls', name: 'calls', only: 'account' }, { id: 'ahead', name: 'upcoming' }, { id: 'check', name: 'check', only: 'listener' },
  ],
  decoders: [{ id: 'setup', name: 'dcSetup' }, { id: 'check', name: 'check' }],
  system: [{ id: 'alerts', name: 's_alerts' }, { id: 'storage', name: 's_storage' }, { id: 'accounts', name: 's_account' }],
};
/** Addresses of earlier versions, for bookmarks and links that people have. */
const OLD: Record<string, string> = { stations: 'find/stations', bands: 'find/bands', plan: 'results/ahead', media: 'results/media', log: 'results/overview', situation: 'results/overview', 'find/learn': 'learn/lookup' };

export interface Route { page: Page; part: string }
export function parse(hash: string): Route {
  let [page, part = ''] = hash.replace(/^#?\/?/, '').split('?')[0].split('/');
  if (Object.hasOwn(OLD, `${page}/${part}`)) page = `${page}/${part}`;
  if (Object.hasOwn(OLD, page)) [page, part] = OLD[page].split('/');
  const known = [...EXPLORE, ...OPERATE, 'settings'].includes(page as Page) ? (page as Page) : 'listen';
  const parts = PARTS[known];
  return { page: known, part: parts ? (parts.find((p) => p.id === part) ?? parts[0]).id : '' };
}
export type Role = 'guest' | 'listener' | 'admin';
/** The parts somebody may see. */
export const partsFor = (page: Page, role: Role) => (PARTS[page] ?? []).filter((p) => !p.only || (p.only === 'account' ? role !== 'guest' : role === 'listener'));
/** What somebody gets to see for an address. Where they may not go, they get the nearest thing that is theirs. */
export function allowed(r: Route, role: Role): Route {
  if (role !== 'admin' && (OPERATE as readonly string[]).includes(r.page)) return parse('#/listen');
  if (role === 'guest' && r.page === 'infos') return parse('#/listen');
  const parts = partsFor(r.page, role);
  return !parts.length || parts.some((p) => p.id === r.part) ? r : { ...r, part: parts[0].id };
}
export const route = signal<Route>(parse(globalThis.location?.hash ?? ''));
export const follow = () => { const r = parse(location.hash); if (r.page !== route.value.page || r.part !== route.value.part) route.value = r; };
export const href = (page: Page, part = '') => `#/${page}${part ? `/${part}` : ''}`;
export const go = (page: Page, part = '') => { location.hash = href(page, part); };
