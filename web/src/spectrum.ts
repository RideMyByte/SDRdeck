// Who uses which part of the spectrum in Germany, from 0 to 3000 GHz, in short own words.
// Ranges: frequency plan of the Bundesnetzagentur, August 2026. Blocks of the mobile networks: its overview
// "Drahtloser Netzzugang" of 2026-01-29. Use inside the amateur bands: IARU Region 1, HF plan of 2020-10-16 and
// VHF handbook 10.03; their edges follow the German plan. Well-known single frequencies are examples.
import { signal } from '@preact/signals';
import type { Lang } from './i18n';
import type { Mode } from './bands';

type Text = Record<Lang, string>;
export type Lane = 'broadcast' | 'amateur' | 'mobile' | 'authority' | 'traffic' | 'space' | 'business' | 'everyone' | 'science';
/** What amateurs do in a part of their band. */
export type Use = 'cw' | 'digi' | 'voice' | 'fm' | 'beacon' | 'sat' | 'rptin' | 'rptout' | 'atv' | 'mixed';
export interface Piece { from: number; to: number; name: Text; use?: Use }
export interface Spot { freq: number; name: Text; mode?: Mode }
export interface Block {
  lane: Lane; from: number; to: number; name: Text; note?: Text; pieces: Piece[]; spots: Spot[];
  /** How to listen to it. Without it the block is for information only. */
  mode?: Mode;
}
export const LANES: Lane[] = ['broadcast', 'amateur', 'mobile', 'authority', 'traffic', 'space', 'business', 'everyone', 'science'];
/** A logarithmic scale has no zero; below 8.3 kHz nothing is allocated. */
export const LOWEST = 1e3, HIGHEST = 3e12;

const t = (en: string, de = en): Text => ({ en, de });
const M = 1e6, hz = (mhz: number) => Math.round(mhz * M);
const USES: Record<Use, Text> = {
  cw: t('Morse (CW)', 'Morsen (CW)'), digi: t('Digital modes', 'Digitale Betriebsarten'), voice: t('Voice (SSB)', 'Sprechfunk (SSB)'), fm: t('FM voice', 'FM-Sprechfunk'), beacon: t('Beacons', 'Baken'),
  sat: t('Satellites', 'Satelliten'), rptin: t('Repeater inputs', 'Relais-Eingaben'), rptout: t('Repeater outputs', 'Relais-Ausgaben'), atv: t('Television', 'Fernsehen (ATV)'), mixed: t('All modes', 'Alle Betriebsarten'),
};
export const SHORT: Record<Use, Text> = {
  cw: t('CW'), digi: t('Digi'), voice: t('SSB'), fm: t('FM'), beacon: t('Beacons', 'Baken'), sat: t('Sat'), rptin: t('Rpt in', 'Relais ein'), rptout: t('Rpt out', 'Relais aus'), atv: t('ATV'), mixed: t('Mixed', 'Alles'),
};
/** "7 cw 7.04 digi 7.2": edges in MHz with the use between them. */
const uses = (s: string): Piece[] => {
  const w = s.split(' ').filter(Boolean);
  return Array.from({ length: (w.length - 1) / 2 }, (_, i) => { const use = w[2 * i + 1] as Use; return { from: hz(Number(w[2 * i])), to: hz(Number(w[2 * i + 2])), use, name: USES[use] }; });
};
const spot = (mhz: number, en: string, de = en, mode?: Mode): Spot => ({ freq: hz(mhz), name: t(en, de), mode });
const block = (lane: Lane, from: number, to: number, name: Text, note?: Text, more: Partial<Block> = {}): Block => ({ lane, from: hz(from), to: hz(to), name, note, pieces: [], spots: [], ...more });

const ham = (name: string, from: number, to: number, mode: Mode, parts: string, spots: Spot[] = [], note?: Text) =>
  block('amateur', from, to, t(name, name.replace('.', ',')), note, { mode, pieces: parts ? uses(parts) : [], spots });
const AMATEUR: Block[] = [
  ham('2200 m', 0.1357, 0.1378, 'cw', '0.1357 cw 0.1378', [], t('Very slow Morse and narrow digital modes', 'Sehr langsames Morsen und schmale digitale Betriebsarten')),
  ham('630 m', 0.472, 0.479, 'cw', '0.472 cw 0.475 digi 0.479', [spot(0.4742, 'WSPR', 'WSPR', 'usb')]),
  ham('160 m', 1.81, 2, 'lsb', '1.81 cw 1.838 digi 1.843 voice 2', [spot(1.836, 'Morse, low power', 'Morsen, kleine Leistung', 'cw'), spot(1.84, 'FT8', 'FT8', 'usb')], t('Mostly at night', 'Vor allem nachts')),
  ham('80 m', 3.5, 3.8, 'lsb', '3.5 cw 3.57 digi 3.6 voice 3.8', [spot(3.555, 'Slow Morse', 'Langsames Morsen', 'cw'), spot(3.573, 'FT8', 'FT8', 'usb'), spot(3.735, 'Pictures (SSTV)', 'Bilder (SSTV)', 'lsb'), spot(3.76, 'Emergency', 'Notfunk', 'lsb')], t('Evening and night, a few hundred kilometres', 'Abends und nachts, einige hundert Kilometer')),
  ham('60 m', 5.3515, 5.3665, 'usb', '5.3515 cw 5.354 voice 5.366 digi 5.3665', [spot(5.357, 'FT8', 'FT8', 'usb')], t('Voice in USB here', 'Sprechfunk hier in USB')),
  ham('40 m', 7, 7.2, 'lsb', '7 cw 7.04 digi 7.06 voice 7.2', [spot(7.03, 'Morse, low power', 'Morsen, kleine Leistung', 'cw'), spot(7.074, 'FT8', 'FT8', 'usb'), spot(7.11, 'Emergency', 'Notfunk', 'lsb'), spot(7.165, 'Pictures (SSTV)', 'Bilder (SSTV)', 'lsb')], t('Europe by day, far away at night', 'Tagsüber Europa, nachts weit')),
  ham('30 m', 10.1, 10.15, 'cw', '10.1 cw 10.13 digi 10.15', [spot(10.116, 'Morse, low power', 'Morsen, kleine Leistung', 'cw'), spot(10.136, 'FT8', 'FT8', 'usb')], t('No voice, no contests', 'Kein Sprechfunk, keine Wettbewerbe')),
  ham('20 m', 14, 14.35, 'usb', '14 cw 14.07 digi 14.099 beacon 14.101 digi 14.112 voice 14.35', [spot(14.06, 'Morse, low power', 'Morsen, kleine Leistung', 'cw'), spot(14.074, 'FT8', 'FT8', 'usb'), spot(14.1, 'World-wide beacons', 'Weltweite Baken', 'cw'), spot(14.195, 'Expeditions', 'Expeditionen', 'usb'), spot(14.23, 'Pictures (SSTV)', 'Bilder (SSTV)', 'usb'), spot(14.3, 'Emergency, world-wide', 'Notfunk weltweit', 'usb')], t('The band for the whole world, by day', 'Das Band für die ganze Welt, tagsüber')),
  ham('17 m', 18.068, 18.168, 'usb', '18.068 cw 18.095 digi 18.109 beacon 18.111 digi 18.12 voice 18.168', [spot(18.1, 'FT8', 'FT8', 'usb'), spot(18.11, 'World-wide beacons', 'Weltweite Baken', 'cw'), spot(18.16, 'Emergency', 'Notfunk', 'usb')]),
  ham('15 m', 21, 21.45, 'usb', '21 cw 21.07 digi 21.149 beacon 21.151 voice 21.45', [spot(21.074, 'FT8', 'FT8', 'usb'), spot(21.15, 'World-wide beacons', 'Weltweite Baken', 'cw'), spot(21.34, 'Pictures (SSTV)', 'Bilder (SSTV)', 'usb'), spot(21.36, 'Emergency', 'Notfunk', 'usb')]),
  ham('12 m', 24.89, 24.99, 'usb', '24.89 cw 24.915 digi 24.929 beacon 24.931 digi 24.94 voice 24.99', [spot(24.915, 'FT8', 'FT8', 'usb'), spot(24.93, 'World-wide beacons', 'Weltweite Baken', 'cw')]),
  ham('10 m', 28, 29.7, 'usb', '28 cw 28.07 digi 28.19 beacon 28.3 digi 28.32 voice 29.1 fm 29.2 digi 29.3 sat 29.51 fm 29.7', [spot(28.074, 'FT8', 'FT8', 'usb'), spot(28.2, 'World-wide beacons', 'Weltweite Baken', 'cw'), spot(28.68, 'Pictures (SSTV)', 'Bilder (SSTV)', 'usb'), spot(29.6, 'FM calling', 'FM-Anruf', 'nfm')], t('World-wide when the sun is active', 'Weltweit bei aktiver Sonne')),
  ham('6 m', 50, 52, 'usb', '50 cw 50.1 voice 50.3 digi 50.4 beacon 50.5 mixed 50.7 fm 50.9 mixed 51.2 fm 51.6 mixed 52', [spot(50.15, 'Calling', 'Anruf', 'usb'), spot(50.313, 'FT8', 'FT8', 'usb'), spot(51.51, 'FM calling', 'FM-Anruf', 'nfm')], t('Suddenly far in summer', 'Im Sommer plötzlich weit')),
  ham('4 m', 70.15, 70.2, 'usb', '', [spot(70.2, 'Calling', 'Anruf', 'usb')], t('Not in the German plan; only by temporary permission. Common in other countries.', 'Steht nicht im deutschen Plan, nur mit befristeter Sondererlaubnis. In anderen Ländern üblich.')),
  ham('2 m', 144, 146, 'nfm', '144 sat 144.025 cw 144.15 voice 144.4 beacon 144.491 mixed 144.794 digi 144.975 rptin 145.194 fm 145.575 rptout 145.794 sat 146', [spot(144.05, 'Morse calling', 'Morse-Anruf', 'cw'), spot(144.174, 'FT8', 'FT8', 'usb'), spot(144.3, 'SSB calling', 'SSB-Anruf', 'usb'), spot(144.8, 'APRS', 'APRS', 'nfm'), spot(145.375, 'Digital voice', 'Digitale Sprache', 'nfm'), spot(145.5, 'FM calling', 'FM-Anruf', 'nfm'), spot(145.8, 'Space station ISS', 'Raumstation ISS', 'nfm')], t('Local, with repeaters 50 km and more', 'Örtlich, über Relais 50 km und mehr')),
  ham('70 cm', 430, 440, 'nfm', '430 mixed 431.05 rptin 432 voice 432.4 beacon 432.5 mixed 433 rptin 433.4 fm 433.6 mixed 434.6 rptout 435 sat 438 digi 438.65 rptout 439.6 digi 440', [spot(432.05, 'Morse calling', 'Morse-Anruf', 'cw'), spot(432.2, 'SSB calling', 'SSB-Anruf', 'usb'), spot(433.45, 'Digital voice', 'Digitale Sprache', 'nfm'), spot(433.5, 'FM calling', 'FM-Anruf', 'nfm')], t('Repeaters, digital voice, satellites. Radio remote controls share 433–434.8 MHz.', 'Relais, digitale Sprache, Satelliten. 433–434,8 MHz teilen sich Funkfernbedienungen.')),
  ham('23 cm', 1240, 1300, 'nfm', '1240 mixed 1243.25 atv 1260 sat 1270 rptin 1272 atv 1290.994 rptin 1291.494 mixed 1296 cw 1296.15 voice 1296.8 beacon 1296.994 rptout 1297.494 fm 1298 mixed 1300', [spot(1296.2, 'SSB calling', 'SSB-Anruf', 'usb'), spot(1297.5, 'FM calling', 'FM-Anruf', 'nfm')], t('Galileo sends here too', 'Auch Galileo sendet hier')),
  ham('13 cm', 2320, 2450, 'usb', '2320 voice 2320.8 beacon 2321 fm 2322 mixed 2400 sat 2450', [spot(2320.2, 'SSB calling', 'SSB-Anruf', 'usb'), spot(2400.1, 'Uplink of QO-100', 'Aufwärts zu QO-100')]),
  ham('9 cm', 3400, 3475, 'usb', '', [spot(3400.1, 'Centre of activity', 'Aktivitätszentrum', 'usb')], t('Shared with the mobile networks', 'Gemeinsam mit dem Mobilfunk')),
  ham('6 cm', 5650, 5850, 'usb', '', [spot(5668.2, 'Centre of activity', 'Aktivitätszentrum', 'usb'), spot(5760.2, 'Centre of activity', 'Aktivitätszentrum', 'usb')], t('Also the data network HAMNET', 'Auch das Datennetz HAMNET')),
  ham('3 cm', 10000, 10500, 'usb', '', [spot(10368.2, 'Centre of activity', 'Aktivitätszentrum', 'usb'), spot(10489.75, 'Satellite QO-100', 'Satellit QO-100', 'usb')], t('A small dish is enough to hear the satellite QO-100', 'Für den Satelliten QO-100 genügt eine kleine Schüssel')),
  ham('1.2 cm', 24000, 24250, 'usb', '', [spot(24048.2, 'Centre of activity', 'Aktivitätszentrum', 'usb')]),
  ham('6 mm', 47000, 47200, 'usb', '', [spot(47088.2, 'Centre of activity', 'Aktivitätszentrum', 'usb')]),
  ham('4 mm', 76000, 81500, 'usb', '', [spot(76032.2, 'Centre of activity', 'Aktivitätszentrum', 'usb')]),
  ham('2.5 mm', 122250, 123000, 'usb', ''), ham('2 mm', 134000, 141000, 'usb', '', [spot(134930, 'Centre of activity', 'Aktivitätszentrum', 'usb')]), ham('1 mm', 241000, 250000, 'usb', ''),
  ...([[444, 453], [510, 546], [711, 730], [909, 926], [945, 951], [956, 3000]] as const).map(([a, b]) => ham(b === 3000 ? `> ${a} GHz` : `${a} GHz`, a * 1e3, b * 1e3, 'usb', '', [], t('Free for experiments of amateurs, without protection from interference', 'Für Versuche von Funkamateuren frei, ohne Schutz vor Störungen'))),
];

const D = 'Telekom', V = 'Vodafone', O = 'O2', U = '1&1';
/** Edges in MHz with the network between them. */
const nets = (s: (number | string)[]): Piece[] => Array.from({ length: (s.length - 1) / 2 }, (_, i) => ({ from: hz(s[2 * i] as number), to: hz(s[2 * i + 2] as number), name: t(s[2 * i + 1] as string) }));
const up = t('From the phones to the masts', 'Von den Handys zu den Masten'), down = t('From the masts to the phones', 'Von den Masten zu den Handys'), both = t('Both directions in turn', 'Beide Richtungen im Wechsel');
const net = (s: (number | string)[], name: string, note: Text) => { const pieces = nets(s); return block('mobile', pieces[0].from / M, pieces[pieces.length - 1].to / M, t(name), note, { pieces }); };
/** The pair of a band has the same order of networks. */
const pair = (first: (number | string)[], shift: number, name: string, upFirst = true) => [
  net(first, `${name} ${upFirst ? '↑' : '↓'}`, upFirst ? up : down),
  net(first.map((x) => (typeof x === 'number' ? x + shift : x)), `${name} ${upFirst ? '↓' : '↑'}`, upFirst ? down : up),
];
const MOBILE: Block[] = [
  block('mobile', 450, 455.74, t('450 MHz ↑'), t('450connect: network for electricity, gas and water', '450connect: Netz für Strom, Gas und Wasser')),
  block('mobile', 460, 465.74, t('450 MHz ↓'), t('450connect: network for electricity, gas and water', '450connect: Netz für Strom, Gas und Wasser')),
  ...pair([703, O, 713, D, 723, V, 733], 55, '700 MHz'),
  // Here the masts have the lower half.
  ...pair([791, O, 801, V, 811, D, 821], 41, '800 MHz', false),
  ...pair([880, O, 890, V, 900, D, 915], 45, '900 MHz'),
  net([1452, D, 1472, V, 1492], '1500 MHz ↓', t('Only from the masts to the phones', 'Nur von den Masten zu den Handys')),
  ...pair([1710, D, 1740, O, 1760, V, 1785], 95, '1800 MHz'),
  ...pair([1920, V, 1940, O, 1950, U, 1960, D, 1980], 190, '2100 MHz'),
  ...pair([2500, V, 2520, D, 2540, `${U} (${O})`, 2550, O, 2570], 120, '2600 MHz'),
  net([3400, V, 3490, U, 3540, O, 3610, D, 3700], '3600 MHz', both),
  block('mobile', 3700, 3800, t('Campus networks', 'Campusnetze'), t('Local 5G networks of companies and universities', 'Örtliche 5G-Netze von Firmen und Hochschulen')),
  block('mobile', 3800, 4200, t('Local broadband', 'Lokales Breitband'), t('Broadband systems with low and medium power', 'Breitbandsysteme mit geringer und mittlerer Leistung')),
  block('mobile', 24250, 27500, t('26 GHz (5G)'), t('Local 5G networks on request', 'Örtliche 5G-Netze auf Antrag')),
];

const bos = t('Police, fire brigade, ambulances. Not meant for the public: information only.', 'Polizei, Feuerwehr, Rettungsdienst. Nicht für die Allgemeinheit bestimmt, daher nur zur Information.');
const mil = t('Armed forces. Information only.', 'Streitkräfte. Nur zur Information.');
const AUTHORITY: Block[] = [
  block('authority', 30.01, 38.45, t('Military', 'Militär'), mil), block('authority', 38.45, 39.85, t('BOS, single channels', 'BOS, einzelne Kanäle'), bos), block('authority', 39.85, 50, t('Military', 'Militär'), mil),
  block('authority', 70, 74.2, t('Military', 'Militär'), mil), block('authority', 78.7, 84, t('Military', 'Militär'), mil),
  block('authority', 74.205, 74.785, t('BOS 4 m, lower half', 'BOS 4 m Unterband'), bos), block('authority', 75.205, 77.485, t('BOS 4 m, lower half', 'BOS 4 m Unterband'), t(`${bos.en} The analogue radio ends once everybody has moved to the digital network.`, `${bos.de} Der Analogfunk endet, sobald alle im digitalen Netz sind.`)),
  block('authority', 84.005, 87.265, t('BOS 4 m, upper half', 'BOS 4 m Oberband'), bos),
  block('authority', 138, 144, t('Military', 'Militär'), mil),
  block('authority', 165.2, 169.39, t('BOS 2 m, lower half', 'BOS 2 m Unterband'), bos), block('authority', 169.8, 173.99, t('BOS 2 m, upper half', 'BOS 2 m Oberband'), bos),
  block('authority', 230, 328.6, t('Military aircraft', 'Militärflugfunk'), mil), block('authority', 335.4, 380, t('Military', 'Militär'), mil),
  block('authority', 380, 385, t('BOS digital ↑'), t(`TETRA, encrypted. ${bos.en}`, `TETRA, verschlüsselt. ${bos.de}`)), block('authority', 390, 395, t('BOS digital ↓'), t(`TETRA, encrypted. ${bos.en}`, `TETRA, verschlüsselt. ${bos.de}`)),
  block('authority', 406.1, 410, t('BOS digital, direct', 'BOS digital, direkt'), t(`From radio to radio without the network. ${bos.en}`, `Von Gerät zu Gerät ohne Netz. ${bos.de}`)),
  block('authority', 443.594, 444.97, t('BOS 70 cm'), bos), block('authority', 448.594, 449.969, t('BOS 70 cm'), bos),
  ...([[698, 703], [733, 736], [753, 758], [788, 791]] as const).map(([a, b]) => block('authority', a, b, t('BOS, military', 'BOS, Militär'), bos)),
  block('authority', 1427, 1452, t('Military', 'Militär'), mil), block('authority', 4400, 4990, t('Military', 'Militär'), mil), block('authority', 7250, 7375, t('Military, satellites', 'Militär, Satelliten'), mil), block('authority', 7550, 8400, t('Military, satellites', 'Militär, Satelliten'), mil),
];

const plane = t('Aircraft on long routes, in USB', 'Flugzeuge auf langen Strecken, in USB'), ship = t('Ships far from the coast, weather for shipping', 'Schiffe fern der Küste, Seewetter');
const TRAFFIC: Block[] = [
  block('traffic', 0.014, 0.0722, t('Submarines, ships', 'U-Boote, Schiffe'), t('Very long waves reach below the water', 'Längstwellen reichen bis unter Wasser'), { spots: [spot(0.0234, 'Station DHO38', 'Sender DHO38')] }),
  block('traffic', 0.13, 0.1485, t('Ships, weather', 'Seefunk, Wetter'), undefined, { spots: [spot(0.1473, 'Sea weather of the DWD (teletype)', 'Seewetter des DWD (Fernschreiben)', 'usb')] }),
  block('traffic', 0.2835, 0.435, t('Radio beacons', 'Funkfeuer'), t('Direction beacons for aircraft and ships, with Morse identification', 'Peilsender für Flugzeuge und Schiffe mit Morsekennung')),
  block('traffic', 0.4355, 0.5265, t('Ships, Navtex', 'Seefunk, Navtex'), undefined, { spots: [spot(0.49, 'Navtex, national language', 'Navtex, Landessprache', 'usb'), spot(0.518, 'Navtex, English', 'Navtex, Englisch', 'usb')] }),
  block('traffic', 1.6065, 2.85, t('Coastal radio', 'Grenzwelle'), ship, { spots: [spot(2.182, 'Distress', 'Notruf', 'usb')] }),
  ...([[2.85, 3.025], [3.4, 3.5], [4.65, 4.7], [5.48, 5.68], [6.525, 6.685], [8.815, 8.965], [10.005, 10.1], [11.275, 11.4], [13.26, 13.36], [17.9, 17.97], [21.924, 22]] as const).map(([a, b]) => block('traffic', a, b, t('Aircraft', 'Flugfunk'), plane)),
  ...([[4.063, 4.438], [6.2, 6.525], [8.195, 8.815], [12.23, 13.2], [16.36, 17.41], [22, 22.855]] as const).map(([a, b]) => block('traffic', a, b, t('Ships', 'Seefunk'), ship)),
  block('traffic', 108, 117.975, t('Air navigation', 'Flugnavigation'), t('VOR beacons and landing aids', 'Drehfunkfeuer (VOR) und Landehilfen')),
  block('traffic', 117.975, 137, t('Air traffic', 'Flugfunk'), t('Pilots and controllers, in AM. Not meant for the public.', 'Piloten und Lotsen, in AM. Nicht für die Allgemeinheit bestimmt.'), { spots: [spot(121.5, 'Distress', 'Notruf')] }),
  block('traffic', 74.8, 75.2, t('Marker beacons', 'Einflugzeichen'), t('Mark the way to the runway', 'Zeigen den Weg zur Landebahn')),
  block('traffic', 156, 157.4375, t('Ships', 'Seefunk'), t('Coast, harbours and inland waterways', 'Küste, Häfen und Binnenschifffahrt'), { spots: [spot(156.8, 'Channel 16, distress', 'Kanal 16, Notruf')] }),
  block('traffic', 160.6, 160.975, t('Coast stations', 'Küstenfunkstellen')), block('traffic', 161.475, 162.0375, t('Coast stations, AIS', 'Küstenfunkstellen, AIS'), t('Positions of ships', 'Positionen der Schiffe'), { spots: [spot(161.975, 'AIS 1'), spot(162.025, 'AIS 2')] }),
  block('traffic', 328.6, 335.4, t('Glide path', 'Gleitweg'), t('Landing aid of airports', 'Landehilfe der Flughäfen')),
  block('traffic', 406, 406.1, t('Distress beacons', 'Notfunkbaken'), t('Emergency beacons to satellites (COSPAS-SARSAT)', 'Notsender zu Satelliten (COSPAS-SARSAT)')),
  block('traffic', 960, 1164, t('Aircraft: DME, ADS-B', 'Luftfahrt: DME, ADS-B'), t('Distance measurement and positions of aircraft', 'Entfernungsmessung und Positionen der Flugzeuge'), { spots: [spot(1030, 'Radar asks', 'Radar fragt'), spot(1090, 'Aircraft answer (ADS-B)', 'Flugzeuge antworten (ADS-B)')] }),
  block('traffic', 2700, 3100, t('Air and ship radar', 'Flug- und Schiffsradar')), block('traffic', 4200, 4400, t('Radar altimeters', 'Höhenmesser'), t('Height of aircraft above ground', 'Höhe der Flugzeuge über Grund')),
  block('traffic', 5030, 5150, t('Landing aids', 'Landehilfen')), block('traffic', 5855, 5925, t('Cars and roads', 'Vernetzte Autos'), t('Warnings between vehicles, toll', 'Warnungen zwischen Fahrzeugen, Maut')),
  block('traffic', 9000, 9500, t('Ship and airport radar', 'Schiffs- und Flughafenradar')), block('traffic', 76000, 81000, t('Car radar', 'Abstandsradar'), t('Distance control of cars', 'Abstandsregelung im Auto')),
];

const SPACE: Block[] = [
  block('space', 137, 138, t('Weather satellites', 'Wettersatelliten'), t('Pictures from Meteor-M, data of Orbcomm', 'Bilder von Meteor-M, Daten von Orbcomm'), { mode: 'nfm', spots: [spot(137.1, 'Meteor-M'), spot(137.9, 'Meteor-M')] }),
  block('space', 149.9, 150.05, t('Small satellites', 'Kleinsatelliten')), block('space', 399.9, 403, t('Small satellites, weather', 'Kleinsatelliten, Wetter')),
  block('space', 1164, 1300, t('GPS, Galileo (L5, L2, E6)'), t('Second and third frequency of navigation satellites', 'Zweite und dritte Frequenz der Navigationssatelliten'), { spots: [spot(1176.45, 'GPS L5, Galileo E5a'), spot(1227.6, 'GPS L2')] }),
  block('space', 1525, 1559, t('Inmarsat ↓'), t('Ships, aircraft, distress messages from geostationary satellites', 'Schiffe, Flugzeuge, Notmeldungen von geostationären Satelliten')),
  block('space', 1559, 1610, t('GPS, Galileo (L1)'), undefined, { spots: [spot(1575.42, 'GPS L1, Galileo E1')] }), block('space', 1610, 1660.5, t('Satellite telephones', 'Satellitentelefone'), undefined, { spots: [spot(1626.27, 'Iridium')] }),
  block('space', 1670, 1710, t('Weather satellites, HRPT', 'Wettersatelliten, HRPT'), t('Pictures in full detail, needs a dish', 'Bilder in voller Schärfe, braucht eine Schüssel')),
  block('space', 1980, 2010, t('Satellites ↑', 'Satelliten ↑')), block('space', 2170, 2200, t('Satellites ↓', 'Satelliten ↓')), block('space', 2200, 2290, t('Telemetry of satellites', 'Satelliten-Telemetrie')),
  block('space', 5850, 7075, t('Satellites ↑ (C)', 'Satelliten ↑ (C)')), block('space', 8025, 8400, t('Earth observation ↓', 'Erdbeobachtung ↓'), t('Large weather and radar satellites', 'Große Wetter- und Radarsatelliten')),
  block('space', 10700, 12750, t('Satellite TV, internet ↓', 'Sat-TV, Internet ↓'), t('Astra, Eutelsat, Starlink', 'Astra, Eutelsat, Starlink')), block('space', 13750, 14500, t('Satellites ↑ (Ku)', 'Satelliten ↑ (Ku)')),
  block('space', 17300, 21200, t('Satellites ↓ (Ka)', 'Satelliten ↓ (Ka)')), block('space', 27500, 31000, t('Satellites ↑ (Ka)', 'Satelliten ↑ (Ka)')), block('space', 37500, 42500, t('Satellites ↓ (Q/V)', 'Satelliten ↓ (Q/V)')),
];

const firm = t('Companies, taxis, transport services', 'Firmen, Taxis, Verkehrsbetriebe'), links = t('Dishes on masts connect mobile networks and companies', 'Schüsseln an Masten verbinden Mobilfunknetze und Firmen');
const BUSINESS: Block[] = [
  block('business', 0.129, 0.1395, t('Ripple control', 'Rundsteuerung'), t('Switches street lamps and heating (EFR)', 'Schaltet Straßenlampen und Heizungen (EFR)'), { spots: [spot(0.1291, 'EFR, Mainflingen'), spot(0.139, 'EFR, Burg')] }),
  block('business', 68, 70, t('Business radio 4 m', 'Betriebsfunk 4 m'), firm), block('business', 146, 156, t('Business radio 2 m', 'Betriebsfunk 2 m'), firm), block('business', 157.44, 160.56, t('Business radio 2 m', 'Betriebsfunk 2 m'), firm), block('business', 162.04, 165.2, t('Business radio', 'Betriebsfunk'), firm),
  block('business', 410, 430, t('Trunked radio', 'Bündelfunk'), t('Digital networks of airports, transport services, industry', 'Digitale Netze von Flughäfen, Verkehrsbetrieben, Industrie')), block('business', 440, 443.594, t('Business radio', 'Betriebsfunk'), firm), block('business', 444.97, 448.594, t('Business radio, paging', 'Betriebsfunk, Funkruf'), firm),
  block('business', 455.74, 457.4, t('Business radio', 'Betriebsfunk'), firm), block('business', 457.4, 458.32, t('Train radio ↑', 'Zugfunk ↑')), block('business', 467.4, 468.32, t('Train radio ↓', 'Zugfunk ↓')),
  block('business', 465.96, 466.24, t('Paging', 'Funkruf'), t('Messages to pagers. Not meant for the public.', 'Nachrichten an Pager. Nicht für die Allgemeinheit bestimmt.')),
  block('business', 873, 880, t('Railway ↑', 'Bahn ↑'), t('GSM-R, later FRMCS: trains to the control centre', 'GSM-R, später FRMCS: Züge zur Leitstelle')), block('business', 918, 925, t('Railway ↓', 'Bahn ↓'), t('GSM-R, later FRMCS', 'GSM-R, später FRMCS')), block('business', 1900, 1910, t('Railway (FRMCS)', 'Bahn (FRMCS)'), t('Future radio of the railway', 'Künftiger Bahnfunk')),
  ...([[5925, 7250], [12750, 13250], [14500, 14620], [15230, 15350], [17700, 19700], [22000, 23600], [24250, 26500], [27828.5, 28444.5], [28948.5, 29452.5], [31800, 33400], [37000, 39500], [40500, 43500], [71000, 76000], [81000, 86000], [92000, 95000]] as const).map(([a, b]) => block('business', a, b, t('Microwave links', 'Richtfunk'), links)),
];

const EVERYONE: Block[] = [
  block('everyone', 6.765, 6.795, t('ISM'), t('Low power devices', 'Geräte kleiner Leistung')), block('everyone', 13.553, 13.567, t('NFC'), t('Contactless cards', 'Kontaktlose Karten')),
  block('everyone', 26.56, 27.41, t('CB radio', 'CB-Funk'), t('80 channels, no registration', '80 Kanäle, ohne Anmeldung'), { mode: 'nfm', spots: [spot(27.065, 'Channel 9', 'Kanal 9', 'nfm'), spot(27.185, 'Channel 19', 'Kanal 19', 'nfm')] }),
  block('everyone', 40.66, 40.7, t('Models, sensors', 'Modellbau, Sensoren')),
  block('everyone', 149.019, 149.119, t('Freenet'), t('Six channels, no registration, Germany only', 'Sechs Kanäle, ohne Anmeldung, nur in Deutschland'), { mode: 'nfm' }),
  block('everyone', 433.05, 434.79, t('LPD, sensors', 'LPD, Sensoren'), t('Weather stations, garage doors, car keys', 'Wetterstationen, Garagentore, Autoschlüssel'), { mode: 'nfm', spots: [spot(433.92, 'Sensors', 'Sensoren', 'nfm')] }),
  block('everyone', 446, 446.2, t('PMR446'), t('Walkie-talkies, 16 channels', 'Handfunkgeräte, 16 Kanäle'), { mode: 'nfm' }),
  block('everyone', 863, 870, t('Smart home, LoRa', 'Smart Home, LoRa'), t('Heating, alarm systems, water meters, Meshtastic', 'Heizung, Alarmanlagen, Wasserzähler, Meshtastic'), { spots: [spot(868.3, 'LoRaWAN, sensors', 'LoRaWAN, Sensoren'), spot(869.525, 'Meshtastic')] }),
  block('everyone', 1880, 1900, t('DECT'), t('Cordless telephones', 'Schnurlose Telefone')),
  block('everyone', 2400, 2483.5, t('Wi-Fi, Bluetooth', 'WLAN, Bluetooth'), t('Microwave ovens and drones too', 'Auch Mikrowellenherde und Drohnen')), block('everyone', 5150, 5350, t('Wi-Fi 5 GHz', 'WLAN 5 GHz'), t('Channels 36–64', 'Kanäle 36–64')), block('everyone', 5470, 5725, t('Wi-Fi 5 GHz', 'WLAN 5 GHz'), t('Channels 100–140, gives way to weather radar', 'Kanäle 100–140, weicht dem Wetterradar aus')),
  block('everyone', 5945, 6425, t('Wi-Fi 6 GHz', 'WLAN 6 GHz'), t('From Wi-Fi 6E on', 'Ab Wi-Fi 6E')), block('everyone', 24000, 24250, t('Motion sensors', 'Bewegungsmelder')), block('everyone', 57000, 71000, t('Wi-Fi 60 GHz', 'WLAN 60 GHz'), t('Very fast, inside one room', 'Sehr schnell, innerhalb eines Raumes')),
  block('everyone', 122000, 123000, t('Radar sensors', 'Radarsensoren')), block('everyone', 244000, 246000, t('Radar sensors', 'Radarsensoren')),
];

const sky = t('Radio telescopes listen here; nobody or hardly anybody sends', 'Radioteleskope hören hier, es sendet niemand oder kaum jemand');
const SCIENCE: Block[] = [
  block('science', 0.0083, 0.014, t('Lightning detection', 'Blitzortung'), t('Weather services locate lightning', 'Wetterdienste orten Blitze')),
  block('science', 0.072, 0.084, t('Time signal', 'Zeitzeichen'), t('Sets radio clocks', 'Stellt Funkuhren'), { mode: 'cw', spots: [spot(0.0775, 'DCF77, Mainflingen', 'DCF77, Mainflingen', 'cw')] }),
  ...([[2.498, 2.502, 2.5], [4.995, 5.005, 5], [9.995, 10.005, 10], [14.99, 15.01, 15], [19.99, 20.01, 20], [24.99, 25.01, 25]] as const).map(([a, b, f]) => block('science', a, b, t('Time signals', 'Zeitzeichen'), t('Standard frequency and time from several countries', 'Normalfrequenz und Uhrzeit aus mehreren Ländern'), { mode: 'am', spots: [spot(f, 'Time signal', 'Zeitzeichen', 'am')] })),
  block('science', 13.36, 13.41, t('Radio astronomy', 'Radioastronomie'), sky), block('science', 25.55, 25.67, t('Radio astronomy', 'Radioastronomie'), sky), block('science', 37.75, 38.25, t('Radio astronomy', 'Radioastronomie'), sky),
  block('science', 150.05, 153, t('Radio astronomy', 'Radioastronomie'), sky), block('science', 322, 328.6, t('Radio astronomy', 'Radioastronomie'), sky),
  block('science', 402.2, 406, t('Weather balloons', 'Wetterballons'), t('Radiosondes send temperature, humidity and position', 'Radiosonden senden Temperatur, Feuchte und Position'), { mode: 'nfm' }),
  block('science', 608, 614, t('Radio astronomy', 'Radioastronomie'), sky),
  block('science', 1400, 1427, t('Hydrogen line', 'Wasserstofflinie'), t('The Milky Way sends on 1420.4 MHz; sending is forbidden', 'Hier strahlt die Milchstraße auf 1420,4 MHz, Senden ist verboten'), { spots: [spot(1420.406, 'Hydrogen', 'Wasserstoff')] }),
  block('science', 1660, 1670, t('Radio astronomy', 'Radioastronomie'), sky), block('science', 4990, 5000, t('Radio astronomy', 'Radioastronomie'), sky),
  block('science', 5600, 5650, t('Weather radar', 'Wetterradar'), t('Rain radar', 'Regenradar')), block('science', 10600, 10700, t('Radio astronomy', 'Radioastronomie'), sky), block('science', 15350, 15400, t('Radio astronomy', 'Radioastronomie'), sky),
  block('science', 22210, 22500, t('Water vapour', 'Wasserdampf'), t('Humidity of the air, measured by satellites', 'Luftfeuchte, von Satelliten gemessen')), block('science', 23600, 24000, t('Radio astronomy', 'Radioastronomie'), sky), block('science', 31300, 31800, t('Radio astronomy', 'Radioastronomie'), sky),
  block('science', 42500, 43500, t('Radio astronomy', 'Radioastronomie'), sky), block('science', 76000, 116000, t('Radio astronomy', 'Radioastronomie'), sky), block('science', 130000, 158500, t('Radio astronomy', 'Radioastronomie'), sky), block('science', 200000, 226000, t('Radio astronomy', 'Radioastronomie'), sky),
  block('science', 275000, 1000000, t('Astronomy, Earth observation', 'Astronomie, Erdbeobachtung'), t('Lines of molecules in space and in the air', 'Linien von Molekülen im All und in der Luft')),
  block('science', 1000000, 3000000, t('Experiments', 'Versuche'), t('Open for experiments and infrared devices. Above 3000 GHz no licence is needed: heat, then light.', 'Frei für Versuche und Infrarotgeräte. Ab 3000 GHz braucht es keine Zuteilung mehr: Dort beginnen Wärmestrahlung und Licht.')),
];

const metre = (name: string, from: number, to: number) => block('broadcast', from, to, t(`${name} short wave`, `${name} Kurzwelle`), t('Programmes for other countries', 'Programme für das Ausland'), { mode: 'am' });
const BROADCAST: Block[] = [
  block('broadcast', 0.1485, 0.2835, t('Long wave', 'Langwelle'), t('A few strong stations from other countries', 'Wenige starke Sender aus dem Ausland'), { mode: 'am' }), block('broadcast', 0.5265, 1.6065, t('Medium wave', 'Mittelwelle'), t('Far away at night', 'Nachts von weit her'), { mode: 'am' }),
  metre('75 m', 3.95, 4), metre('49 m', 5.9, 6.2), metre('41 m', 7.2, 7.45), metre('31 m', 9.4, 9.9), metre('25 m', 11.6, 12.1), metre('22 m', 13.57, 13.87), metre('19 m', 15.1, 15.8), metre('16 m', 17.48, 17.9), metre('15 m', 18.9, 19.02), metre('13 m', 21.45, 21.85), metre('11 m', 25.67, 26.1),
  block('broadcast', 87.5, 108, t('FM radio', 'UKW-Radio'), undefined, { mode: 'wfm' }), block('broadcast', 174, 230, t('Digital radio (DAB+)', 'Digitalradio (DAB+)'), undefined, { mode: 'dab' }),
  block('broadcast', 470, 694, t('Television (DVB-T2)', 'Fernsehen (DVB-T2)'), t('Wireless microphones use the gaps', 'In den Lücken arbeiten Funkmikrofone')),
];

export const BLOCKS: Block[] = [...BROADCAST, ...AMATEUR, ...MOBILE, ...AUTHORITY, ...TRAFFIC, ...SPACE, ...BUSINESS, ...EVERYONE, ...SCIENCE].sort((a, b) => a.from - b.from || a.to - b.to);
/** What is in a range, or at one frequency. */
export const within = (from: number, to = from) => BLOCKS.filter((b) => b.from <= to && b.to >= from);
/** What is looked for in the band view. */
export const words = signal('');
/** Blocks whose texts contain the words. */
export function named(typed: string, lang: Lang): Block[] {
  const w = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (!w.length) return [];
  // "40 m" and "70cm" are bands, not frequencies or words of a sentence.
  const plain = (x: string) => x.toLowerCase().replace(/\s+/g, ''), exact = BLOCKS.filter((b) => plain(b.name[lang]) === plain(typed));
  if (exact.length) return exact;
  return BLOCKS.filter((b) => { const all = [b.name, b.note, ...b.pieces.map((p) => p.name), ...b.spots.map((s) => s.name)].map((x) => x?.[lang] ?? '').join(' ').toLowerCase(); return w.every((x) => all.includes(x)); });
}
/** Length of the wave in metres. */
export const wave = (f: number) => 299_792_458 / f;

/** Positions on the logarithmic scale from 0 to 1. */
export interface Zoom { from: number; to: number }
export const ALL: Zoom = { from: LOWEST, to: HIGHEST };
export const place = (z: Zoom, f: number) => Math.log(f / z.from) / Math.log(z.to / z.from);
export const freqIn = (z: Zoom, x: number) => z.from * (z.to / z.from) ** x;
/** Narrowest view: one part in a thousand, so that channels can be told apart. */
const NARROW = Math.log(1.0005);
/** Zoom by `k` around the position `x` and move by `d` widths; never leaves the scale. */
export function zoomed(z: Zoom, k: number, x = 0.5, d = 0): Zoom {
  const lo = Math.log(LOWEST), hi = Math.log(HIGHEST), a = Math.log(z.from), w = Math.log(z.to) - a;
  const n = Math.min(hi - lo, Math.max(NARROW, w * k));
  const from = Math.min(hi - n, Math.max(lo, a + w * x - n * x - d * n));
  return { from: Math.exp(from), to: Math.exp(from + n) };
}
/** A view with some room on both sides. */
export function around(from: number, to: number, room = 0.15): Zoom {
  const a = Math.log(Math.max(from, LOWEST)), b = Math.log(Math.min(to, HIGHEST)), w = Math.max(b - a, NARROW), m = (a + b) / 2;
  return zoomed({ from: Math.exp(m - w * (0.5 + room)), to: Math.exp(m + w * (0.5 + room)) }, 1);
}
/** Lines of the scale: whole decades, and between them as many round values as fit. */
export function ticks(z: Zoom, width: number): number[] {
  const decades = Math.log10(z.to / z.from), room = Math.max(2, width / 74);
  if (decades > 1.2) {
    const marks = decades * 3 <= room ? [1, 2, 5] : [1], step = Math.max(1, Math.ceil(decades / room)), v: number[] = [];
    for (let e = Math.floor(Math.log10(z.from)); e <= Math.ceil(Math.log10(z.to)); e++) if (e % step === 0) for (const m of marks) v.push(m * 10 ** e);
    return v.filter((f) => f >= z.from * 0.999 && f <= z.to * 1.001);
  }
  const raw = (z.to - z.from) / room, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
  const v: number[] = [];
  for (let f = Math.ceil(z.from / step) * step; f <= z.to; f += step) v.push(Math.round(f));
  return v;
}
