// Band plan and presets. Values follow IARU Region 1 and common European usage.
import type { Lang } from './i18n';

export type Mode = 'am' | 'sam' | 'nfm' | 'wfm' | 'usb' | 'lsb' | 'cw' | 'dab' | 'drm' | 'rade';
export type Group = 'broadcast' | 'amateur' | 'citizen' | 'utility' | 'space';
type Text = Record<Lang, string>;
export interface Band { from: number; to: number; name: Text; mode: Mode; step: number; base?: number; group: Group }

const t = (en: string, de = en): Text => ({ en, de });
const k = 1e3, M = 1e6;

export const BANDS: Band[] = [
  { from: 135.7 * k, to: 137.8 * k, name: t('2200 m amateur', '2200 m Amateurfunk'), mode: 'cw', step: 10, group: 'amateur' },
  { from: 148.5 * k, to: 283.5 * k, name: t('Long wave', 'Langwelle'), mode: 'am', step: 9 * k, base: 153 * k, group: 'broadcast' },
  { from: 472 * k, to: 479 * k, name: t('630 m amateur', '630 m Amateurfunk'), mode: 'cw', step: 10, group: 'amateur' },
  { from: 526.5 * k, to: 1606.5 * k, name: t('Medium wave', 'Mittelwelle'), mode: 'am', step: 9 * k, base: 531 * k, group: 'broadcast' },
  { from: 1.81 * M, to: 2 * M, name: t('160 m amateur', '160 m Amateurfunk'), mode: 'lsb', step: 100, group: 'amateur' },
  { from: 3.5 * M, to: 3.8 * M, name: t('80 m amateur', '80 m Amateurfunk'), mode: 'lsb', step: 100, group: 'amateur' },
  { from: 3.95 * M, to: 4 * M, name: t('75 m broadcast', '75 m Rundfunk'), mode: 'am', step: 5 * k, group: 'broadcast' },
  { from: 5.3515 * M, to: 5.3665 * M, name: t('60 m amateur', '60 m Amateurfunk'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 5.9 * M, to: 6.2 * M, name: t('49 m broadcast', '49 m Rundfunk'), mode: 'am', step: 5 * k, group: 'broadcast' },
  { from: 7 * M, to: 7.2 * M, name: t('40 m amateur', '40 m Amateurfunk'), mode: 'lsb', step: 100, group: 'amateur' },
  { from: 7.2 * M, to: 7.45 * M, name: t('41 m broadcast', '41 m Rundfunk'), mode: 'am', step: 5 * k, group: 'broadcast' },
  { from: 9.4 * M, to: 9.9 * M, name: t('31 m broadcast', '31 m Rundfunk'), mode: 'am', step: 5 * k, group: 'broadcast' },
  { from: 10.1 * M, to: 10.15 * M, name: t('30 m amateur', '30 m Amateurfunk'), mode: 'cw', step: 10, group: 'amateur' },
  { from: 11.6 * M, to: 12.1 * M, name: t('25 m broadcast', '25 m Rundfunk'), mode: 'am', step: 5 * k, group: 'broadcast' },
  { from: 13.57 * M, to: 13.87 * M, name: t('22 m broadcast', '22 m Rundfunk'), mode: 'am', step: 5 * k, group: 'broadcast' },
  { from: 14 * M, to: 14.35 * M, name: t('20 m amateur', '20 m Amateurfunk'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 15.1 * M, to: 15.83 * M, name: t('19 m broadcast', '19 m Rundfunk'), mode: 'am', step: 5 * k, group: 'broadcast' },
  { from: 17.48 * M, to: 17.9 * M, name: t('16 m broadcast', '16 m Rundfunk'), mode: 'am', step: 5 * k, group: 'broadcast' },
  { from: 18.068 * M, to: 18.168 * M, name: t('17 m amateur', '17 m Amateurfunk'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 21 * M, to: 21.45 * M, name: t('15 m amateur', '15 m Amateurfunk'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 24.89 * M, to: 24.99 * M, name: t('12 m amateur', '12 m Amateurfunk'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 26.56 * M, to: 27.41 * M, name: t('CB radio', 'CB-Funk'), mode: 'nfm', step: 10 * k, base: 26.965 * M, group: 'citizen' },
  { from: 28 * M, to: 29.7 * M, name: t('10 m amateur', '10 m Amateurfunk'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 50 * M, to: 52 * M, name: t('6 m amateur', '6 m Amateurfunk'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 70.15 * M, to: 70.2 * M, name: t('4 m amateur', '4 m Amateurfunk'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 87.5 * M, to: 108 * M, name: t('FM radio', 'UKW-Radio'), mode: 'wfm', step: 100 * k, group: 'broadcast' },
  { from: 137 * M, to: 138 * M, name: t('Weather satellites', 'Wettersatelliten'), mode: 'nfm', step: 5 * k, group: 'space' },
  { from: 144 * M, to: 144.491 * M, name: t('2 m amateur (SSB)', '2 m Amateurfunk (SSB)'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 144.491 * M, to: 145.8 * M, name: t('2 m amateur', '2 m Amateurfunk'), mode: 'nfm', step: 12.5 * k, group: 'amateur' },
  { from: 145.8 * M, to: 146 * M, name: t('2 m satellites', '2 m Satelliten'), mode: 'nfm', step: 5 * k, group: 'space' },
  { from: 149.01875 * M, to: 149.11875 * M, name: t('Freenet (Germany)', 'Freenet'), mode: 'nfm', step: 12.5 * k, base: 149.025 * M, group: 'citizen' },
  { from: 174 * M, to: 240 * M, name: t('Digital radio (DAB+)', 'Digitalradio (DAB+)'), mode: 'dab', step: 1712 * k, group: 'broadcast' },
  { from: 430 * M, to: 432 * M, name: t('70 cm amateur', '70 cm Amateurfunk'), mode: 'nfm', step: 12.5 * k, group: 'amateur' },
  { from: 432 * M, to: 432.5 * M, name: t('70 cm amateur (SSB)', '70 cm Amateurfunk (SSB)'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 432.5 * M, to: 435 * M, name: t('70 cm amateur', '70 cm Amateurfunk'), mode: 'nfm', step: 12.5 * k, group: 'amateur' },
  { from: 435 * M, to: 438 * M, name: t('70 cm satellites', '70 cm Satelliten'), mode: 'nfm', step: 5 * k, group: 'space' },
  { from: 438 * M, to: 440 * M, name: t('70 cm repeaters', '70 cm Relais'), mode: 'nfm', step: 12.5 * k, group: 'amateur' },
  { from: 446 * M, to: 446.2 * M, name: t('PMR446'), mode: 'nfm', step: 12.5 * k, base: 446.00625 * M, group: 'citizen' },
  { from: 1240 * M, to: 1296 * M, name: t('23 cm amateur', '23 cm Amateurfunk'), mode: 'nfm', step: 25 * k, group: 'amateur' },
  { from: 1296 * M, to: 1296.8 * M, name: t('23 cm amateur (SSB)', '23 cm Amateurfunk (SSB)'), mode: 'usb', step: 100, group: 'amateur' },
  { from: 1296.8 * M, to: 1300 * M, name: t('23 cm amateur', '23 cm Amateurfunk'), mode: 'nfm', step: 25 * k, group: 'amateur' },
];

export interface Preset { freq: number; mode: Mode; name: Text }
export interface PresetGroup { id: string; title: Text; hint: Text; presets: Preset[] }
const p = (freq: number, mode: Mode, en: string, de = en): Preset => ({ freq, mode, name: t(en, de) });

/** DAB channels, called blocks, with their centre frequencies (EN 50248). */
export const BLOCKS: { name: string; freq: number }[] = [
  ...[5, 6, 7, 8, 9, 10, 11, 12].flatMap((c) => ['A', 'B', 'C', 'D'].map((l, i) => ({ name: `${c}${l}`, freq: Math.round((174.928 + 7 * (c - 5) + (c % 2 ? 0 : 0.008) + 1.712 * i) * 1000) * k }))),
  ...[230.784, 232.496, 234.208, 235.776, 237.488, 239.2].map((f, i) => ({ name: `13${'ABCDEF'[i]}`, freq: Math.round(f * 1000) * k })),
];
export const blockAt = (f: number) => BLOCKS.find((b) => Math.abs(b.freq - f) < 800e3);

export const PRESETS: PresetGroup[] = [
  { id: 'dab', title: t('Digital radio (DAB+)', 'Digitalradio (DAB+)'), hint: t('Choose stations by name, with song titles', 'Sender nach Namen wählen, mit Titelanzeige'), presets: [] },
  { id: 'fm', title: t('FM radio', 'UKW-Radio'), hint: t('Local stations in stereo', 'Sender aus der Region in Stereo'), presets: [p(90 * M, 'wfm', '90 MHz'), p(95 * M, 'wfm', '95 MHz'), p(100 * M, 'wfm', '100 MHz'), p(105 * M, 'wfm', '105 MHz')] },
  { id: 'world', title: t('World radio', 'Radio aus aller Welt'), hint: t('Short wave; 49 m and 41 m work best after dark', 'Kurzwelle; 49 m und 41 m gehen am besten abends und nachts'), presets: [p(6.07 * M, 'am', '49 m band', '49-m-Band'), p(7.3 * M, 'am', '41 m band', '41-m-Band'), p(9.6 * M, 'am', '31 m band', '31-m-Band'), p(11.8 * M, 'am', '25 m band', '25-m-Band'), p(15.4 * M, 'am', '19 m band (daytime)', '19-m-Band (tagsüber)')] },
  { id: 'ham', title: t('Amateur radio', 'Amateurfunk'), hint: t('Talks between operators, near and far: every band from 2200 m up', 'Gespräche zwischen Funkamateuren, nah und fern: alle Bänder ab 2200 m'), presets: [
    p(136 * k, 'cw', '2200 m (Morse)', '2200 m (Morsen)'), p(473 * k, 'cw', '630 m (Morse)', '630 m (Morsen)'), p(1.86 * M, 'lsb', '160 m (night)', '160 m (nachts)'), p(3.7 * M, 'lsb', '80 m (evening)', '80 m (abends)'), p(5.36 * M, 'usb', '60 m'), p(7.1 * M, 'lsb', '40 m'),
    p(10.12 * M, 'cw', '30 m (Morse)', '30 m (Morsen)'), p(14.2 * M, 'usb', '20 m (daytime)', '20 m (tagsüber)'), p(18.14 * M, 'usb', '17 m (daytime)', '17 m (tagsüber)'), p(21.3 * M, 'usb', '15 m (daytime)', '15 m (tagsüber)'), p(24.95 * M, 'usb', '12 m (daytime)', '12 m (tagsüber)'), p(28.5 * M, 'usb', '10 m (daytime)', '10 m (tagsüber)'), p(29.6 * M, 'nfm', '10 m FM calling', '10-m-FM-Anruf'),
    p(50.15 * M, 'usb', '6 m'), p(70.2 * M, 'usb', '4 m'), p(144.3 * M, 'usb', '2 m SSB calling', '2-m-SSB-Anruf'), p(145.5 * M, 'nfm', '2 m calling', '2-m-Anruf'), p(145.7 * M, 'nfm', '2 m repeaters', '2-m-Relais'), p(145.9 * M, 'nfm', '2 m satellites', '2-m-Satelliten'),
    p(432.2 * M, 'usb', '70 cm SSB calling', '70-cm-SSB-Anruf'), p(433.5 * M, 'nfm', '70 cm calling', '70-cm-Anruf'), p(436.5 * M, 'nfm', '70 cm satellites', '70-cm-Satelliten'), p(438.8 * M, 'nfm', '70 cm repeaters', '70-cm-Relais'),
    p(1296.2 * M, 'usb', '23 cm SSB calling', '23-cm-SSB-Anruf'), p(1297.5 * M, 'nfm', '23 cm calling', '23-cm-Anruf'),
    // Only offered by receivers that reach them.
    p(2320.2 * M, 'usb', '13 cm'), p(3400.1 * M, 'usb', '9 cm'), p(5760.2 * M, 'usb', '6 cm'),
  ] },
  { id: 'citizen', title: t('CB, PMR and Freenet', 'CB, PMR und Freenet'), hint: t('Licence-free voice radio nearby', 'Anmeldefreier Sprechfunk in der Nähe'), presets: [p(27.065 * M, 'nfm', 'CB channel 9', 'CB-Kanal 9'), p(27.085 * M, 'nfm', 'CB channel 11', 'CB-Kanal 11'), p(27.005 * M, 'nfm', 'CB channel 4', 'CB-Kanal 4'), p(446.00625 * M, 'nfm', 'PMR channel 1', 'PMR-Kanal 1'), p(446.03125 * M, 'nfm', 'PMR channel 3', 'PMR-Kanal 3'), p(149.025 * M, 'nfm', 'Freenet channel 1', 'Freenet-Kanal 1')] },
  { id: 'data', title: t('Digital and space', 'Digital und Weltraum'), hint: t('Aircraft, balloons, satellites and more: choose a service, results appear in the log and on the map', 'Flugzeuge, Wetterballons, Satelliten und mehr: Dienst wählen, Ergebnisse stehen im Protokoll und auf der Karte'), presets: [p(869.525 * M, 'nfm', 'Meshtastic, MeshCore'), p(433.175 * M, 'nfm', 'MeshCom, LoRa APRS'), p(14.074 * M, 'usb', 'FT8 on 20 m', 'FT8 auf 20 m'), p(7.074 * M, 'usb', 'FT8 on 40 m', 'FT8 auf 40 m'), p(3.573 * M, 'usb', 'FT8 on 80 m', 'FT8 auf 80 m'), p(144.8 * M, 'nfm', 'APRS positions', 'APRS-Positionen'), p(402.7 * M, 'nfm', 'Weather balloons', 'Wetterballons'), p(145.8 * M, 'nfm', 'Space station ISS', 'Raumstation ISS')] },
  { id: 'emergency', title: t('In an emergency', 'Für den Notfall'), hint: t('What can still be heard when power and internet are down', 'Was noch zu hören ist, wenn Strom und Internet ausfallen'), presets: [p(98 * M, 'wfm', 'Public radio on FM', 'Öffentlich-rechtliches UKW-Radio'), p(27.005 * M, 'nfm', 'CB channel 4', 'CB-Kanal 4'), p(26.985 * M, 'nfm', 'CB channel 3 (3-3-3 rule)', 'CB-Kanal 3 (3-3-3-Regel)'), p(446.03125 * M, 'nfm', 'PMR channel 3 (3-3-3 rule)', 'PMR-Kanal 3 (3-3-3-Regel)'), p(145.5 * M, 'nfm', '2 m calling channel', '2-m-Anrufkanal'), p(3.76 * M, 'lsb', '80 m emergency centre', '80-m-Notfunkfrequenz'), p(7.11 * M, 'lsb', '40 m emergency centre', '40-m-Notfunkfrequenz'), p(14.3 * M, 'usb', '20 m emergency centre', '20-m-Notfunkfrequenz')] },
  { id: 'all', title: t('Everything', 'Alles'), hint: t('The whole range of the receiver, from one end to the other', 'Der ganze Bereich des Empfängers, von einem Ende zum anderen'), presets: [] },
];

/** Digital modes of amateurs. Those that send on fixed frequencies have them in their decoder; for the others these are the usual parts of the bands. */
export const DIGITAL: { id: string; name: string; from: string[]; usual?: number[] }[] = [
  { id: 'ft8', name: 'FT8', from: ['ft8'] }, { id: 'ft4', name: 'FT4', from: ['ft4'] }, { id: 'wspr', name: 'WSPR', from: ['wspr'] }, { id: 'js8', name: 'JS8', from: ['js8'] },
  { id: 'psk31', name: 'PSK31', from: ['psk31'], usual: [1838, 3580, 7040, 10142, 14070, 18100, 21080, 24920, 28120].map((f) => f * k) },
  { id: 'rtty', name: 'RTTY', from: ['rtty'], usual: [3580, 7040, 14080, 21080, 28080].map((f) => f * k) },
  { id: 'sstv', name: 'SSTV', from: ['sstv', 'sstv-fm'] },
];
/** "40 m" for a frequency in an amateur band. */
export const metres = (f: number) => BANDS.find((b) => f >= b.from && f <= b.to && /^\d+ c?m /.test(b.name.en))?.name.en.match(/^\d+ c?m/)?.[0] ?? '';

/**
 * The whole range without gaps, to look around in. A name tells what is mainly found there. Not part of
 * the band plan, because these parts have no common mode or channels.
 */
export interface Part { from: number; to: number; name: Text }
const ends: [number, string, string?][] = [
  [0.001, 'Very long wave, time signals', 'Längstwelle, Zeitzeichen'], [0.1485, 'Long wave', 'Langwelle'], [0.2835, 'Beacons, Navtex', 'Funkfeuer, Navtex'], [0.5265, 'Medium wave', 'Mittelwelle'], [1.6065, '160 m amateur, marine', '160 m Amateurfunk, Seefunk'],
  [3.5, '80 m amateur', '80 m Amateurfunk'], [3.8, '75 m broadcast', '75 m Rundfunk'], [5.06, '60 m amateur', '60 m Amateurfunk'], [5.9, '49 m broadcast', '49 m Rundfunk'], [7, '40 m amateur', '40 m Amateurfunk'], [7.2, '41 m broadcast', '41 m Rundfunk'], [9.4, '31 m broadcast', '31 m Rundfunk'],
  [10.1, '30 m amateur', '30 m Amateurfunk'], [11.6, '25 m broadcast', '25 m Rundfunk'], [13.57, '22 m broadcast', '22 m Rundfunk'], [14, '20 m amateur', '20 m Amateurfunk'], [15.1, '19 m broadcast', '19 m Rundfunk'], [17.48, '16 m broadcast', '16 m Rundfunk'], [18.068, '17 m amateur', '17 m Amateurfunk'],
  [21, '15 m amateur', '15 m Amateurfunk'], [24.89, '12 m amateur', '12 m Amateurfunk'], [26.5, 'CB radio', 'CB-Funk'], [28, '10 m amateur', '10 m Amateurfunk'],
  [30, 'Other services', 'Weitere Dienste'], [50, '6 m amateur', '6 m Amateurfunk'], [52, 'Other services', 'Weitere Dienste'], [70, '4 m amateur', '4 m Amateurfunk'], [70.5, 'Other services', 'Weitere Dienste'], [87.5, 'FM radio', 'UKW-Radio'], [108, 'Air navigation', 'Flugnavigation'], [118, 'Aviation', 'Luftfahrt'],
  [137, 'Weather satellites', 'Wettersatelliten'], [138, 'Other services', 'Weitere Dienste'], [144, '2 m amateur', '2 m Amateurfunk'], [146, 'Freenet, other services', 'Freenet, weitere Dienste'], [156, 'Marine, AIS', 'Seefunk, AIS'], [163, 'Other services', 'Weitere Dienste'], [174, 'Digital radio (DAB+)', 'Digitalradio (DAB+)'], [240, 'Other services', 'Weitere Dienste'],
  [400, 'Weather balloons', 'Wetterballons'], [406, 'Other services', 'Weitere Dienste'], [430, '70 cm amateur', '70 cm Amateurfunk'], [440, 'PMR446, other services', 'PMR446, weitere Dienste'], [470, 'Television', 'Fernsehen'], [694, 'Mobile networks', 'Mobilfunk'], [863, 'LoRa, sensors', 'LoRa, Sensoren'], [870, 'Mobile networks', 'Mobilfunk'],
  [960, 'Aircraft (ADS-B)', 'Flugzeuge (ADS-B)'], [1164, 'Navigation satellites', 'Navigationssatelliten'], [1240, '23 cm amateur', '23 cm Amateurfunk'], [1300, 'Radar, other services', 'Radar, weitere Dienste'], [1525, 'Satellites, GPS', 'Satelliten, GPS'], [1670, 'Weather satellites', 'Wettersatelliten'], [1710, 'Mobile networks', 'Mobilfunk'], [2000, 'Above 2 GHz', 'Über 2 GHz'],
];
export const PARTS: Part[] = ends.map(([from, en, de], i) => ({ from: Math.round(from * M), to: Math.round((ends[i + 1]?.[0] ?? 6000) * M), name: t(en, de) }));
/** Where the receiver has to stand to show a part from its beginning; a narrow one stays clear of the line in the middle. */
export const lookAt = (x: Part, usable: number) => x.from + Math.min(usable / 2, (x.to - x.from) / 2 + usable * 0.2);

/** Ranges for the scanner: voice channels only, without beacons, data and satellites. */
export interface ScanRange { id: string; name: Text; from: number; to: number; step: number; base: number; mode: Mode }
const r = (id: string, name: Text, from: number, to: number, step: number): ScanRange => ({ id, name, from: from * M, to: to * M, step: step * k, base: from * M, mode: 'nfm' });
export const SCANS: ScanRange[] = [
  r('cb', t('CB radio', 'CB-Funk'), 26.565, 27.405, 10),
  r('10m', t('10 m FM', '10 m FM'), 29.52, 29.69, 10),
  r('2m', t('2 m amateur', '2 m Amateurfunk'), 145.2, 145.7875, 12.5),
  r('freenet', t('Freenet (Germany)', 'Freenet'), 149.025, 149.1125, 12.5),
  r('70cm', t('70 cm direct', '70 cm direkt'), 433.4, 433.6, 12.5),
  r('70cmr', t('70 cm repeaters', '70 cm Relais'), 438.65, 439.425, 12.5),
  r('pmr', t('PMR446'), 446.00625, 446.19375, 12.5),
  r('lpd', t('LPD433'), 433.075, 434.775, 25),
  r('23cm', t('23 cm FM', '23 cm FM'), 1297.0, 1297.975, 25),
];

export const bandAt = (f: number) => BANDS.find((b) => f >= b.from && f <= b.to);

/** What is usual on a frequency, also outside the band plan. Aircraft use AM. */
export const usualMode = (f: number): Mode => bandAt(f)?.mode ?? (f < 30e6 ? 'am' : f >= 108e6 && f < 137e6 ? 'am' : 'nfm');
/** How to listen to the signals of a decoder: data on short wave is always USB, also where people speak in LSB. */
export const dataMode = (f: number, decoder = ''): Mode => (/^(cw|morse|beacons)$/.test(decoder) ? 'cw' : f < 30e6 && decoder !== 'dcf77' ? 'usb' : usualMode(f));

/** Broadcasts that EiBi calls digital use DRM; services are not speech in AM. */
export const programMode = (station: string, language = ''): Mode => (/\bDRM\b|DIGITAL\b/.test(station) ? 'drm' : language.startsWith('-') ? 'usb' : 'am');

/** Nearest channel of the band plan. */
export function snap(f: number, fallback = 100) {
  const b = bandAt(f);
  if (b?.mode === 'dab') return BLOCKS.reduce((a, x) => (Math.abs(x.freq - f) < Math.abs(a.freq - f) ? x : a)).freq;
  const step = b?.step ?? fallback, base = b?.base ?? 0;
  return Math.round(base + Math.round((f - base) / step) * step);
}
/** Distance of the channels around a frequency. */
export const snapStep = (f: number) => bandAt(f)?.step ?? 100;
/** Modes in which another program makes the sound, so that filter and squelch do nothing. */
/** Where the server recognises digital voice (DMR, D-Star, C4FM and others): amateur bands, PMR, 149 MHz. Same as `digital::expected` in the hub. */
export const voiceBand = (f: number) => ([[28e6, 29.7e6], [50e6, 54e6], [144e6, 148e6], [420e6, 450e6], [1240e6, 1300e6], [446e6, 446.2e6], [149e6, 149.12e6]] as const).some(([a, b]) => f >= a && f <= b);
export const isDigital = (m: Mode) => m === 'dab' || m === 'drm' || m === 'rade';
export interface Found { id: number; active: boolean; low: number; high: number; peak: number; center: number; snr: number; since: number; last: number; /** Only a line of interference. */ noise?: boolean }
/** Parts of the amateur short wave bands by usage (IARU Region 1), in kHz: start, end of Morse, end of digital modes. */
const SEGMENTS: [number, number, number][] = [[1810, 1838, 1843], [3500, 3570, 3600], [5351.5, 5354, 5354], [7000, 7040, 7060], [10100, 10130, 10150], [14000, 14070, 14112], [18068, 18095, 18111], [21000, 21070, 21151], [24890, 24915, 24931], [28000, 28070, 28225]];
export type Kind = 'broadcast' | 'fm' | 'ssb' | 'cw' | 'digital' | 'carrier' | 'unknown';
export interface Guess { freq: number; mode: Mode; kind: Kind; width: number; band?: Band }

/**
 * Frequencies that one position of the receiver covers, so that they need only one button. The receiver
 * puts the chosen one off the centre and keeps 30 % of its span above it.
 */
export function together(list: number[], usable: number): number[][] {
  const room = Math.min(usable || 1.5e6, 1.5e6) * 0.28, out: number[][] = [];
  for (const f of [...new Set(list)].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && f - last[0] <= room) last.push(f); else out.push([f]);
  }
  return out;
}

/** Thin lines in FM bands are interference from nearby electronics rather than stations. */
export const isSpur = (s: Found) => { const m = bandAt(s.center)?.mode, w = s.high - s.low; return !!s.noise || (m === 'wfm' && w < 30e3) || (m === 'nfm' && w < 1500); };

/**
 * What a detected signal probably is and how to listen to it. The spectrum only tells position and
 * width, so anything that does not clearly fit is called unknown instead of guessing.
 */
export function identify(s: Found): Guess {
  const band = bandAt(s.center), width = s.high - s.low, round = (f: number) => Math.round(f / 100) * 100;
  if (band?.group === 'amateur' && s.center < 30e6) {
    const seg = SEGMENTS.find((x) => s.center >= x[0] * k - 500 && s.center <= band.to && x[0] * k >= band.from - 500);
    const voice: Mode = s.center < 10e6 && band.from !== 5.3515 * M ? 'lsb' : 'usb';
    if (seg && s.center < seg[1] * k) return width < 700 ? { freq: Math.round(s.peak / 10) * 10, mode: 'cw', kind: 'cw', width, band } : { freq: round(s.low - 300), mode: 'usb', kind: 'unknown', width, band };
    if (seg && s.center < seg[2] * k) return { freq: round(s.low - 1000), mode: 'usb', kind: 'digital', width, band };
    if (width >= 1200 && width <= 4500) return { freq: voice === 'usb' ? round(s.low - 200) : round(s.high + 200), mode: voice, kind: 'ssb', width, band };
    // CW mode makes a tone of it while the display shows the true frequency.
    return { freq: Math.round(s.peak / 10) * 10, mode: 'cw', kind: width < 600 ? 'carrier' : 'unknown', width, band };
  }
  if (band?.mode === 'usb' || band?.mode === 'cw' || band?.mode === 'lsb') {
    if (width >= 1200 && width <= 4500) return { freq: round(s.low - 200), mode: 'usb', kind: 'ssb', width, band };
    return { freq: Math.round(s.peak / 10) * 10, mode: 'cw', kind: width < 600 ? 'carrier' : 'unknown', width, band };
  }
  const mode: Mode = band ? band.mode : width > 60e3 ? 'wfm' : s.center > 30e6 ? 'nfm' : 'am';
  const raw = mode === 'am' ? s.peak : s.center, grid = snap(raw);
  const near = Math.abs(grid - raw) < (mode === 'dab' ? (width > 1e6 ? 200e3 : 0) : mode === 'wfm' ? 40e3 : mode === 'nfm' ? 3e3 : 600);
  const kind: Kind = !band ? (width > 120e3 && s.center > 30e6 ? 'unknown' : width < 400 ? 'carrier' : 'unknown') : band.group === 'broadcast' ? (near ? 'broadcast' : 'unknown') : 'fm';
  return { freq: near ? grid : round(raw), mode, kind, width, band };
}

/** Maidenhead square as [south, west], [north, east]. */
export function square(s: string): [[number, number], [number, number]] | null {
  const m = /^([A-R])([A-R])(\d)(\d)(?:([A-X])([A-X]))?$/.exec(s.toUpperCase());
  if (!m) return null;
  const n = (i: number) => m[i].charCodeAt(0) - 65;
  let west = n(1) * 20 + Number(m[3]) * 2 - 180, south = n(2) * 10 + Number(m[4]) - 90, w = 2, h = 1;
  if (m[5]) { west += n(5) / 12; south += n(6) / 24; w = 1 / 12; h = 1 / 24; }
  return [[south, west], [south + h, west + w]];
}

export const PASSBAND: Record<Mode, [number, number]> = {
  am: [-4500, 4500], sam: [-4500, 4500], nfm: [-6250, 6250], wfm: [-100e3, 100e3], usb: [150, 2800], lsb: [-2800, -150], cw: [-250, 250], dab: [-768e3, 768e3], drm: [-5000, 5000], rade: [0, 2700],
};

/** Address that opens this frequency. */
export const linkTo = (f: number, m: Mode) => `#/listen?f=${Math.round(f)}&m=${m}`;
/** Frequency and mode of such a link. */
export function fromLink(hash: string): { f: number; m: Mode | undefined } | null {
  const q = new URLSearchParams(hash.split('?')[1] ?? ''), f = Number(q.get('f')), m = q.get('m') ?? '';
  return q.has('f') && Number.isFinite(f) && f > 0 && f < 1e11 ? { f: Math.round(f), m: m in PASSBAND ? (m as Mode) : undefined } : null;
}
