// Where the receiver has to be for each kind of message, and buttons that bring it there while the page stays open.
import type { Mode } from './bands';
import { freqText } from './format';
import { tr } from './i18n';
import { info, moveTo, playing, recording, span } from './state';

export interface Place { name: string; freq: number; mode: Mode }
const at = (name: string, freq: number, mode: Mode = 'nfm'): Place => ({ name, freq, mode });
const LORA = at('Meshtastic, MeshCore', 869.525e6), COM = at('MeshCom, LoRa APRS', 433.175e6), APRS = at('APRS', 144.8e6);
/** By category, and for the networks by name. */
export const PLACES: Record<string, Place[]> = {
  mesh: [LORA, COM, at('FANET', 868.2e6)], aprs: [APRS, COM], meshtastic: [LORA], meshcore: [LORA], meshcom: [COM], fanet: [at('FANET', 868.2e6)], reticulum: [at('Reticulum', 869.462e6)],
  aircraft: [at('ADS-B', 1090e6), at('ACARS', 131.725e6, 'am'), at('VDL2', 136.8e6, 'am')], ship: [at('AIS', 162e6)],
  spot: [at('FT8 80 m', 3.573e6, 'usb'), at('FT8 40 m', 7.074e6, 'usb'), at('FT8 20 m', 14.074e6, 'usb')], sonde: [at('400–406 MHz', 404.5e6)],
  sensor: [at('433 MHz', 433.92e6), at('868 MHz', 868.3e6)], pager: [at('DAPNET', 439.9875e6)], satellite: [at('2 m', 145.9e6), at('70 cm', 436.5e6)],
  voice: [at('70 cm', 438.8e6), at('2 m', 145.5e6)], picture: [at('SSTV 20 m', 14.23e6, 'usb'), at('SSTV 2 m', 144.5e6)], weather: [at('NAVTEX', 518e3, 'usb')],
  beacon: [at('NCDXF 20 m', 14.1e6, 'cw'), at('406 MHz', 406.05e6)], time: [at('DCF77', 77.5e3, 'cw')],
};
export function Places({ of }: { of: string }) {
  const list = PLACES[of], s = span.value;
  if (!list || info.value?.user?.role === 'guest') return null;
  return (
    <div class="places" role="group" aria-label={tr('plMove')}><small class="muted">{tr('plMove')}</small>
      {list.map((p) => { const here = s.usable > 0 && Math.abs(p.freq - s.center) <= s.usable / 2; return (
        <button key={p.name} class="chip" aria-pressed={here} disabled={!!recording.value && !here} title={tr(here ? 'plHere' : playing.value ? 'plSilent' : 'plMove')} onClick={() => { if (!here) moveTo(p.freq, p.mode); }}>{here && '● '}{p.name} <small>{freqText(p.freq)}</small></button>); })}
    </div>
  );
}
