/** Centres lie beside the channels, because every simple receiver has a disturbance of its own in the middle. */
export const NETWORKS: { name: string; center: number; rate: number; decoders: string[] }[] = [
  { name: 'LoRa', center: 869.3e6, rate: 1_024_000, decoders: ['meshtastic', 'meshcore', 'reticulum'] },
  { name: 'APRS', center: 145.3e6, rate: 1_536_000, decoders: ['aprs'] },
];
export const inside = (d: { frequencies: number[]; input: { low: number; high: number } }, center: number, rate: number) => d.frequencies.some((f) => f + d.input.low >= center - rate / 2 && f + d.input.high <= center + rate / 2);
