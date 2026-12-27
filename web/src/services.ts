// Services that send at fixed times. All times are UTC.
// Sources: timetables of the German weather service (dwd.de/sendeplan) and, for NAVTEX, "Wetter- und Warnfunk" of BSH
// and the MSI leaflet of the British coastguard.
import type { Mode } from './bands';
import type { Lang } from './i18n';

export interface Tune { freq: number; /** What to set on the receiver. */ dial: number; mode: Mode }
export interface Service { name: Record<Lang, string>; note: Record<Lang, string>; group: 'weather'; at: string[]; minutes: number; tunes: Tune[] }

/** The dial of a weather chart is 1.9 kHz below the channel; text is easiest to hear with a tone of 1 kHz. */
const tunes = (khz: number[], below: number): Tune[] => khz.map((k) => ({ freq: k * 1000, dial: k * 1000 - below, mode: 'usb' }));
const FAX = tunes([3855, 7880, 13882.5], 1900), ONE = tunes([4583, 7646, 10100.8], 1000), TWO = tunes([147.3, 11039, 14467.3], 1000);
const fax = (minutes: number, en: string, de: string, ...at: string[]): Service => ({ name: { en, de }, note: { en: 'Weather chart (fax), German weather service', de: 'Wetterkarte (Fax), Deutscher Wetterdienst' }, group: 'weather', at, minutes, tunes: FAX });
const text = (minutes: number, t: Tune[], en: string, de: string, ...at: string[]): Service => ({ name: { en, de }, note: { en: 'Text (RTTY), German weather service', de: 'Text (RTTY), Deutscher Wetterdienst' }, group: 'weather', at, minutes, tunes: t });
/** Every station has ten minutes every four hours; its letter gives the place in the order. */
export const navtexTimes = (letter: string) => Array.from({ length: 6 }, (_, i) => { const m = i * 240 + (letter.charCodeAt(0) - 65) * 10; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; });
const navtex = (letter: string, khz: number, place: string): Service => ({ name: { en: `NAVTEX ${place} (${letter})`, de: `NAVTEX ${place} (${letter})` }, note: { en: 'Warnings and weather for ships', de: 'Warnungen und Wetter für die Schifffahrt' }, group: 'weather', at: navtexTimes(letter), minutes: 10, tunes: tunes([khz], 1000) });

export const SERVICES: Service[] = [
  // Edition 09/2023. Ice and storm charts are sent only when there is something to show.
  fax(19, 'Surface analysis, Atlantic and Europe', 'Bodenanalyse Nordatlantik und Europa', '04:30', '10:50', '12:36', '13:56', '16:36', '22:00'),
  fax(19, 'Surface analysis with movement, ice', 'Bodenanalyse mit Zugrichtung, Eis', '05:25', '18:00'),
  fax(11, 'Surface forecast 36 hours', 'Bodenvorhersage 36 Stunden', '05:12', '07:17', '12:56'),
  fax(11, 'Surface forecast 48 hours', 'Bodenvorhersage 48 Stunden', '07:30', '13:08', '18:34'),
  fax(11, 'Surface forecast 60 hours', 'Bodenvorhersage 60 Stunden', '07:43', '13:20', '18:47'),
  fax(11, 'Surface forecast 84 hours', 'Bodenvorhersage 84 Stunden', '08:04', '13:32', '19:00'),
  fax(11, 'Surface forecast 108 hours', 'Bodenvorhersage 108 Stunden', '08:17', '13:44'),
  fax(11, 'Tropical storms, north Atlantic (in season)', 'Tropische Wirbelstürme Nordatlantik (in der Saison)', '06:38', '18:21'),
  fax(11, 'Upper air 500 hPa, 12 and 24 hours', 'Höhenkarte 500 hPa, 12 und 24 Stunden', '06:51'),
  fax(11, 'Upper air 850 hPa, 12 and 24 hours', 'Höhenkarte 850 hPa, 12 und 24 Stunden', '07:04'),
  fax(11, 'Upper air 500 hPa, 36 and 48 hours', 'Höhenkarte 500 hPa, 36 und 48 Stunden', '09:30'),
  fax(11, 'Upper air 850 hPa, 36 and 48 hours', 'Höhenkarte 850 hPa, 36 und 48 Stunden', '11:11'),
  fax(11, 'Upper air 500 hPa, 60 and 72 hours', 'Höhenkarte 500 hPa, 60 und 72 Stunden', '11:23'),
  fax(11, 'Upper air 850 hPa, 60 and 72 hours', 'Höhenkarte 850 hPa, 60 und 72 Stunden', '11:35'),
  fax(11, 'Wind sea and swell, 24 hours', 'Windsee und Dünung, 24 Stunden', '08:30', '19:13'),
  fax(11, 'Wind sea and swell, 48 hours', 'Windsee und Dünung, 48 Stunden', '08:42', '19:26'),
  fax(11, 'Wind sea and swell, 72 hours', 'Windsee und Dünung, 72 Stunden', '08:54', '19:39'),
  fax(11, 'Wind sea and swell, 96 hours', 'Windsee und Dünung, 96 Stunden', '09:06'),
  fax(20, 'Water temperatures of the North Sea', 'Wassertemperaturen der Nordsee', '09:45'),
  fax(20, 'Ice chart western Baltic (when needed)', 'Eiskarte westliche Ostsee (bei Bedarf)', '10:07'),
  fax(19, 'Wave forecast north Atlantic, 48 hours', 'Seegangsvorhersage Nordatlantik, 48 Stunden', '10:29', '21:36'),
  fax(19, 'Timetable as a chart', 'Sendeplan als Karte', '14:25', '14:45'),
  fax(11, 'Ice chart north-west Atlantic', 'Eiskarte Nordwestatlantik', '15:08', '21:00'),
  fax(20, 'Ice chart Baltic (when needed)', 'Eiskarte Ostsee (bei Bedarf)', '15:20', '21:15'),
  fax(11, 'Ice chart Arctic', 'Eiskarte Arktis', '15:40'),
  text(5, ONE, 'Gale warnings, North Sea and Baltic', 'Sturmwarnungen Nord- und Ostsee', '00:00', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00'),
  text(25, ONE, 'Sea weather report, North Sea and Baltic', 'Seewetterbericht Nord- und Ostsee', '00:05', '03:05', '05:35', '08:35', '11:35', '14:35', '17:35', '20:35'),
  text(30, TWO, 'Gale warnings and sea weather report', 'Sturmwarnungen und Seewetterbericht', '05:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00'),
  // Second programme, edition 09/2023; the map takes wind and measurements from these.
  text(5, TWO, 'Station reports, North Sea and Baltic', 'Stationsmeldungen Nord- und Ostsee', '01:25', '04:25', '05:30', '07:25', '10:25', '13:25', '16:25', '19:25', '22:25'),
  text(25, TWO, 'Baltic, wind and waves for 5 days', 'Ostsee, Wind und Wellen für 5 Tage', '00:30', '10:35', '15:45', '21:55'),
  text(25, TWO, 'North Sea, wind and waves for 5 days', 'Nordsee, Wind und Wellen für 5 Tage', '00:55', '11:00', '16:35', '22:35'),
  text(25, ONE, 'Baltic, forecast for 5 days', 'Ostsee, Vorhersage für 5 Tage', '03:30', '15:05'),
  text(20, ONE, 'North Sea, forecast for 5 days', 'Nordsee, Vorhersage für 5 Tage', '03:55', '15:30'),
  navtex('S', 518, 'Pinneberg'), navtex('L', 490, 'Pinneberg'), navtex('P', 518, 'Den Helder'), navtex('T', 518, 'Oostende'),
  navtex('E', 518, 'Niton'), navtex('G', 518, 'Cullercoats'), navtex('I', 518, 'Grimeton'), navtex('J', 518, 'Gislövshammar'),
];

/** Runs of a daily service that are not over at `since` and begin before `until`. */
export function runs(s: Service, since: number, until: number): { from: number; to: number }[] {
  const out = [], day = Math.floor(since / 86400e3) - 1;
  for (let d = day; d * 86400e3 < until; d++) for (const t of s.at) {
    const from = d * 86400e3 + (Number(t.slice(0, 2)) * 60 + Number(t.slice(3))) * 60e3, to = from + s.minutes * 60e3;
    if (to > since && from < until) out.push({ from, to });
  }
  return out;
}

interface Sending { frequencies: number[]; hunt: { ranges: [number, number][] } | null; follow: string | null; parser: string; category: string }
/** What to do for a decoder without fixed frequencies. */
export function way(d: Sending) {
  if (d.hunt) return 'catHunt';
  if (d.parser === 'none' || d.category === 'satellite') return 'catPlan';
  if (d.follow) return 'catFollow';
  return d.frequencies.length ? null : 'catAnywhere';
}
/** One place per range is enough; the search looks at everything around it. The receiver is tuned a little lower than asked, so this lies in the upper part. */
export const places = (d: Pick<Sending, 'frequencies' | 'hunt'>) => [...new Set([...d.frequencies, ...(d.hunt?.ranges ?? []).map(([a, b]) => Math.round((a + (b - a) * 0.75) / 1e5) * 1e5)])];
