// What fits to some typed words. Nothing here asks the server, so every letter may search again.
import { DIGITAL, metres } from './bands';
import { places } from './services';

/** Other names of a service, as people type them. Only names of decoders that somebody may see are ever searched. */
export const ALIASES: Record<string, string[]> = {
  js8: ['JS8Call'], ft8: ['WSJT-X'], ft4: ['WSJT-X'], wspr: ['WSJT-X', 'Weak Signal Propagation Reporter'], msk144: ['Meteorscatter', 'Sternschnuppen'],
  cw: ['Morse', 'Morsen', 'Telegrafie'], morse: ['CW', 'Telegrafie'], rtty: ['Funkfernschreiben', 'Teletype', 'Baudot'], 'rtty-hunt': ['Funkfernschreiben', 'Teletype'],
  pager: ['Funkruf', 'POCSAG', 'FLEX'], dapnet: ['Funkruf', 'POCSAG'], dv: ['Digitalfunk', 'DMR', 'D-Star', 'C4FM', 'YSF', 'Fusion', 'NXDN', 'dPMR'], rade: ['FreeDV'],
  adsb: ['Flugzeuge', 'Aircraft', 'Planes', 'Flugradar', 'Mode S', '1090 MHz'], acars: ['Flugzeuge', 'Aircraft'], vdl2: ['Flugzeuge', 'Aircraft'], hfdl: ['Flugzeuge', 'Aircraft'], vor: ['Flugnavigation', 'Drehfunkfeuer'], beacons: ['Funkfeuer', 'NDB'],
  ais: ['Schiffe', 'Ships', 'Vessels'], dsc: ['Schiffe', 'Ships', 'Seenot', 'GMDSS'], navtex: ['Seewetter', 'Seefunk', 'Marine weather'], sitorb: ['Navtex', 'Seefunk'], beacon406: ['Notfunkbake', 'EPIRB', 'ELT', 'PLB', 'COSPAS-SARSAT'],
  sonde: ['Wetterballon', 'Wettersonde', 'Radiosonde', 'Balloon'], rs41: ['Wetterballon', 'Balloon', 'Vaisala'], dfm: ['Wetterballon', 'Balloon', 'Graw'], 'dfm-i': ['Wetterballon', 'Balloon', 'Graw'], m10: ['Wetterballon', 'Balloon', 'Meteomodem'], m20: ['Wetterballon', 'Balloon', 'Meteomodem'],
  sensors: ['Thermometer', 'Temperatur', 'Wetterstation', 'rtl_433', 'ISM'], wmbus: ['Wasserzähler', 'Stromzähler', 'Meter'], efr: ['Rundsteuerung', 'Straßenlaternen'], dcf77: ['Uhrzeit', 'Funkuhr', 'Zeitzeichen', 'Time signal'],
  'dwd-lf': ['Deutscher Wetterdienst', 'Seewetter', 'Fernschreiben', 'Wetterbericht'], 'dwd-hf': ['Deutscher Wetterdienst', 'Seewetter', 'Fernschreiben', 'Wetterbericht'], fax: ['Wetterfax', 'WEFAX', 'DWD', 'Wetterkarte'],
  sstv: ['Slow Scan Television', 'Bilder', 'Pictures'], 'sstv-fm': ['Slow Scan Television', 'Bilder', 'Pictures', 'ISS'], 'meteor-lrpt': ['Wettersatellit', 'Weather satellite', 'Meteor M2', 'LRPT'], satellite: ['CubeSat'], 'satellite-sstv': ['ISS'],
  aprs: ['Positionen', 'Packet Radio', 'AX.25'], 'lora-aprs': ['LoRa', 'Positionen'], 'packet-hf': ['AX.25', 'APRS'], meshtastic: ['LoRa', 'Mesh'], meshcore: ['LoRa', 'Mesh'], meshcom: ['LoRa', 'Mesh', 'ICSSW'], reticulum: ['LoRa', 'Mesh', 'RNode', 'Sideband'], fanet: ['Gleitschirme', 'Paragliders'],
  dab: ['Digitalradio', 'Digital radio'], drm: ['Digitalradio', 'Digital Radio Mondiale'], rds: ['Sendername', 'Radiotext'], tones: ['CTCSS', 'DTMF', 'ZVEI', 'Selektivruf'],
};

const plain = (s: string) => s.toLowerCase().replace(/ß/g, 'ss').normalize('NFKD').replace(/\p{M}/gu, '');
/** Without spaces and signs: "D-Star", "d star" and "DSTAR" are the same. */
export const fold = (s: string) => plain(s).replace(/[^\p{L}\p{N}]/gu, '');
export const wordsOf = (s: string) => plain(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** How well names and a description fit: 0 the same, 1 begins like it, 2 a word begins like it, 3 within a name, 4 only in the description. */
export function score(q: string, names: string[], text = ''): number | null {
  const c = fold(q), w = wordsOf(q);
  if (!c) return null;
  const f = names.map(fold);
  if (f.includes(c)) return 0;
  if (f.some((n) => n.startsWith(c))) return 1;
  const all = names.flatMap(wordsOf);
  if (w.every((x) => all.some((n) => n.startsWith(x)))) return 2;
  // One or two letters are found inside of nearly everything.
  if (c.length < 3) return null;
  if (f.some((n) => n.includes(c))) return 3;
  const t = plain(text);
  return t && w.every((x) => t.includes(x)) ? 4 : null;
}
export function ranked<T>(q: string, list: T[], names: (x: T) => string[], text: (x: T) => string = () => '', most = 6): { item: T; rank: number }[] {
  return list.map((item) => ({ item, rank: score(q, names(item), text(item)) })).filter((x): x is { item: T; rank: number } => x.rank !== null).sort((a, b) => a.rank - b.rank).slice(0, most);
}

/** "FT8 40m" means a service in a band, "40 m" the band itself. */
export function inBand(q: string): { rest: string; band: string } {
  const m = /(?:^|\s)(\d{1,4})\s?(c?m)(?=\s|$)/i.exec(q);
  const band = m ? `${m[1]} ${m[2].toLowerCase()}` : '';
  return metresKnown.has(band) ? { rest: q.replace(m![0], ' ').trim(), band } : { rest: q.trim(), band: '' };
}
const metresKnown = new Set([2200, 630, 160, 80, 60, 40, 30, 20, 17, 15, 12, 10, 6, 4, 2].map((m) => `${m} m`).concat('70 cm', '23 cm'));

export interface Service { id: string; name: string; category: string; class: string; frequencies: number[]; hunt: { ranges: [number, number][] } | null }
/** Where a service is heard: its own places, the usual ones of a mode without, or one in the range that it searches. */
export const heardAt = (d: Service) => (d.frequencies.length ? d.frequencies : DIGITAL.find((x) => x.from.includes(d.id) && x.usual)?.usual ?? places(d));
export function services<T extends Service>(q: string, list: T[], name: (d: T) => string, what: (d: T) => string): { item: T; rank: number; at: number[]; /** The other name that fits. */ also: string }[] {
  const { rest, band } = inBand(q);
  const here = (d: T) => { const at = heardAt(d); return band ? at.filter((f) => metres(f) === band) : at; };
  if (!rest) return band ? list.filter((d) => d.class === 'amateur' && here(d).length).map((item) => ({ item, rank: 2, at: here(item), also: '' })) : [];
  return ranked(rest, list, (d) => [name(d), d.name, d.id, ...(ALIASES[d.id] ?? [])], what, 8).map(({ item, rank }) => {
    const also = ALIASES[item.id]?.find((a) => score(rest, [a]) !== null && !fold(name(item)).includes(fold(a))) ?? '';
    return { item, rank, at: here(item), also };
  }).filter((x) => !band || x.at.length);
}

/** Whether the receiver gets there; one that does not tell its range gets everywhere. */
export const tunable = (f: number, i?: { freq_min: number; freq_max: number } | null) => !i || i.freq_max <= i.freq_min || (f >= i.freq_min && f <= i.freq_max);

/** Where the results of a service are. */
export type Target = 'chat' | 'sondes' | 'media' | 'weather' | 'map' | 'ahead' | 'messages';
export const NET: Record<string, string> = { meshtastic: 'meshtastic', meshcore: 'meshcore', meshcom: 'meshcom', aprs: 'aprs', 'lora-aprs': 'aprs', 'packet-hf': 'aprs' };
export function targets(d: Pick<Service, 'id' | 'category'>): Target[] {
  if (NET[d.id]) return ['chat', 'messages', 'map'];
  switch (d.category) {
    case 'sonde': return ['sondes', 'map', 'messages'];
    case 'picture': return ['media', 'messages'];
    case 'satellite': return ['ahead', 'media', 'messages'];
    case 'weather': return ['weather', 'messages'];
    case 'aircraft': case 'ship': return ['map', 'messages'];
    case 'spot': case 'sensor': case 'mesh': return ['messages', 'map'];
    case 'radio': return [];
    default: return ['messages'];
  }
}
