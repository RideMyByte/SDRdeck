// What SDRdeck does and what is planned, next to the decoders, so that everybody sees what is there and what is coming.
import { lang } from './i18n';

type T = { en: string; de: string };
interface Feature { name: T; note?: T; state: 'works' | 'young' | 'planned' | 'idea' }
const f = (state: Feature['state'], en: string, de: string, noteEn?: string, noteDe?: string): Feature => ({ state, name: { en, de }, note: noteEn ? { en: noteEn, de: noteDe ?? noteEn } : undefined });

const FEATURES: Feature[] = [
  f('works', 'Listening in the browser with waterfall, for many listeners at once', 'Hören im Browser mit Wasserfall, für viele gleichzeitig'),
  f('works', 'Simple view with search for conversations', 'Einfache Ansicht mit Suche nach Gesprächen'),
  f('works', 'Decoders start by themselves where something is to be heard', 'Decoder starten von selbst, wo etwas zu hören ist'),
  f('works', 'Satellite passes planned and recorded', 'Satellitenüberflüge planen und aufnehmen'),
  f('works', 'Map, log, mesh chat', 'Karte, Protokoll, Mesh-Chat'),
  f('works', 'All bands from long wave to THz at a glance: who uses what, where the receivers are', 'Alle Bänder von Langwelle bis THz auf einen Blick: wer was nutzt, wo die Empfänger stehen'),
  f('works', 'Settings per band and per channel, comparing antennas on a signal', 'Einstellungen je Band und Kanal, Antennenvergleich am Signal'),
  f('young', 'Situation page: who was on the air, open bands', 'Lageseite: wer gefunkt hat, offene Bänder'),
  f('young', 'Setting the clock by DCF77 or GPS', 'Uhr stellen über DCF77 oder GPS'),
  f('young', 'Emergency information points on the map', 'Notfall-Anlaufstellen auf der Karte', 'map layer follows', 'Kartenebene folgt'),
  f('young', '406 MHz distress beacons', '406-MHz-Notfunkbaken', 'needs dec406', 'braucht dec406'),
  f('planned', 'Emergency mode: records everything new, with a storage limit', 'Notfallmodus: nimmt alles Neue auf, mit Speichergrenze'),
  f('planned', 'Detecting GNSS jamming', 'GNSS-Störungen erkennen', 'active GPS antenna', 'aktive GPS-Antenne'),
  f('planned', 'Several receivers at one hub', 'Mehrere Empfänger an einem Hub', 'e.g. an RTL-SDR next to the main receiver', 'z. B. ein RTL-SDR neben dem Hauptempfänger'),
  f('planned', 'Gliders through the Open Glider Network', 'Segelflieger über das Open Glider Network', 'second receiver', 'zweiter Empfänger'),
  f('planned', 'Iridium', 'Iridium', 'ring alerts and messages; the full band needs a Raspberry Pi 5', 'Ring-Alerts und Nachrichten; das ganze Band braucht einen Raspberry Pi 5'),
  f('planned', 'Sending into mesh networks through an ESP on USB', 'Senden in Mesh-Netze über einen ESP an USB'),
  f('idea', 'Hydrogen line: the Milky Way at 1420 MHz', 'Wasserstofflinie: die Milchstraße auf 1420 MHz', 'horn antenna and filtered LNA', 'Hornantenne und LNA mit Filter'),
  f('idea', 'Meteosat images through a fixed dish', 'Meteosat-Bilder über eine feste Schüssel', '1691 MHz, dish of about 1 m', '1691 MHz, Schüssel um 1 m'),
  f('idea', 'Weather satellites in full resolution (HRPT)', 'Wettersatelliten in voller Auflösung (HRPT)', 'dish that follows the satellite', 'nachgeführte Schüssel'),
];
const STATE = { works: { en: 'works', de: 'läuft' }, young: { en: 'new', de: 'neu' }, planned: { en: 'planned', de: 'geplant' }, idea: { en: 'idea', de: 'Idee' } };

export function Features() {
  const l = lang.value === 'de' ? 'de' : 'en';
  return (
    <section class="panel features">
      <h2>{l === 'de' ? 'Funktionen und Pläne' : 'Features and plans'}</h2>
      <ul class="plain">{FEATURES.map((x) => <li key={x.name.en}><span>{x.name[l]}{x.note && <small class="muted"> · {x.note[l]}</small>}</span><b class={`state ${x.state}`}>{STATE[x.state][l]}</b></li>)}</ul>
    </section>
  );
}
