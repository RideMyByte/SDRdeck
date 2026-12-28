// Symbols for what is received, drawn for this project on a 24 x 24 grid. Aircraft and ships point up, so that they can be turned.
export type Symbol = 'aircraft' | 'ship' | 'balloon' | 'car' | 'truck' | 'bike' | 'house' | 'cloud' | 'person' | 'tower' | 'antenna' | 'beacon' | 'sensor' | 'satellite' | 'mesh' | 'meshtastic' | 'meshcore' | 'meshcom' | 'fanet' | 'pager' | 'voice' | 'picture' | 'radio' | 'clock' | 'gate' | 'pin' | 'disc' | 'globe' | 'alarm' | 'layers' | 'list';

export const PATHS: Record<Symbol, string> = {
  aircraft: 'M12 1.5c1 0 1.6 1.2 1.6 2.6V9l8.4 5.2v2l-8.4-2.4v5l2.7 2v1.5L12 21l-4.3 1.3v-1.5l2.7-2v-5L2 16.2v-2L10.400 9V4.100c0-1.400.6-2.600 1.600-2.600z',
  ship: 'M12 1.500c3 3.300 4.700 7 4.700 11V21c0 .8-.6 1.500-1.500 1.500H8.800c-.9 0-1.500-.7-1.500-1.500v-8.500c0-4 1.700-7.700 4.700-11z',
  balloon: 'M12 2a6.500 6.500 0 0 1 3.200 12.200L13.200 16.500V18h1.600v4H9.200v-4h1.600v-1.500L8.800 14.200A6.500 6.500 0 0 1 12 2z',
  car: 'M6.800 5h10.400l2 5.200L21 12v6h-2.200v2h-2.600v-2H7.800v2H5.200v-2H3v-6l1.800-1.800zM8.300 7 7.200 10h9.600l-1.100-3zM6.500 13a1.200 1.200 0 1 0 0 2.400 1.200 1.200 0 0 0 0-2.400zM17.500 13a1.200 1.200 0 1 0 0 2.400 1.200 1.200 0 0 0 0-2.400z',
  truck: 'M2 6h12v10H9.600a2.600 2.600 0 0 1-5.200 0H2zM15.500 9H19l3 3.500V16h-1.400a2.600 2.600 0 0 1-5.100 0zM7 14.600a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3zM18 14.600a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3z',
  bike: 'M14 3h3.500l2.200 8.100a4.500 4.500 0 1 1-2 .6L17 9.400l-4.300 6.100H9.900a4.500 4.500 0 1 1-1.500-3.700L10 9 8.500 7H12l1.400 2h2.900L16 5h-2zM5.500 13a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM19 13a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z',
  house: 'M12 3l10 9h-3v9h-5v-6h-4v6H5v-9H2z',
  cloud: 'M7 19.500a5 5 0 0 1-.600-10A6 6 0 0 1 18 11a4.300 4.300 0 0 1-.500 8.500z',
  person: 'M12 2.500a3.700 3.700 0 1 1 0 7.400 3.700 3.700 0 0 1 0-7.400zM5 21v-4a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v4z',
  tower: 'M12 2a3 3 0 0 1 1.300 5.700L18 22h-2.400l-1-3H9.400l-1 3H6L10.700 7.700A3 3 0 0 1 12 2zM12 10.800 10.100 17h3.800z',
  antenna: 'M11 22v-9.500L4.500 3H7l5 7.300L17 3h2.500L13 12.500V22z',
  beacon: 'M12 2.500a9.500 9.500 0 1 0 0 19 9.500 9.500 0 0 0 0-19zm0 2.600a6.900 6.900 0 1 1 0 13.800 6.900 6.900 0 0 1 0-13.800zm0 3.900a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  sensor: 'M12 2a3 3 0 0 1 3 3v8.500a5 5 0 1 1-6 0V5a3 3 0 0 1 3-3zm-1 5v7.700a3 3 0 1 0 2 0V7z',
  satellite: 'M9.500 8.100l3.400-3.400 6.400 6.400-3.400 3.400zM2 6l4-4 5 5-4 4zM13 17l4-4 5 5-4 4zM8.500 13a4 4 0 0 0 2.500 2.500l-.600 2A6 6 0 0 1 6.500 13.600z',
  mesh: 'M5 3a3 3 0 0 1 2.800 4l3 3.200a3 3 0 0 1 2.400 0l3-3.200A3 3 0 1 1 18 8.800l-3 3.200a3 3 0 0 1-2 3.800V17a3 3 0 1 1-2 0v-1.200a3 3 0 0 1-2-3.800L6 8.800A3 3 0 1 1 5 3z',
  meshtastic: 'M1 19 7.2 5H10L3.800 19zM8.800 19l6-14h2.400l6 14h-2.800L16 8.700 11.600 19z',
  meshcore: 'M12 1.500l9.500 5.300v10.400L12 22.500l-9.500-5.300V6.800zM12 4.400 5 8.300v7.400l7 3.900 7-3.900V8.300zM12 8.300a3.700 3.700 0 1 1 0 7.400 3.700 3.700 0 0 1 0-7.400z',
  meshcom: 'M3 3.500h18a1.500 1.500 0 0 1 1.500 1.500v11a1.500 1.500 0 0 1-1.500 1.500h-9L6.500 22v-4.500H3A1.500 1.500 0 0 1 1.500 16V5A1.500 1.500 0 0 1 3 3.500zM6 7.500v2h12v-2zM6 11.500v2h8v-2z',
  fanet: 'M1.500 10.500a10.500 8.500 0 0 1 21 0L13.500 18.500V22h-3v-3.500zM5.800 10.800 12 16.300l6.200-5.500a14 14 0 0 0-12.400 0z',
  pager: 'M3 6h18v12H3zM5.500 8.500v4h13v-4zM6 14.500V16h3v-1.500z',
  voice: 'M12 2a3.500 3.500 0 0 1 3.500 3.500v6a3.500 3.500 0 0 1-7 0v-6A3.500 3.500 0 0 1 12 2zM5 11h2a5 5 0 0 0 10 0h2a7 7 0 0 1-6 6.900V22h-2v-4.100A7 7 0 0 1 5 11z',
  picture: 'M3 4h18v16H3zM5 6v9l4-4 4 4 3-3 3 3V6zM15.500 7.500a1.500 1.500 0 1 1 0 3 1.500 1.500 0 0 1 0-3z',
  radio: 'M17.500 2l.8 1.800L10 7h11v14H3V7.300zM8 10.500a3.800 3.800 0 1 0 0 7.600 3.800 3.800 0 0 0 0-7.600zM14 11v2h5v-2zM14 15v2h5v-2z',
  clock: 'M12 2.500a9.500 9.500 0 1 1 0 19 9.500 9.500 0 0 1 0-19zm0 2.500a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm-1 2h2v4.600l3 1.800-1 1.700-4-2.400z',
  gate: 'M12 2l10 10-10 10L2 12zM11 7v4H7v2h4v4h2v-4h4v-2h-4V7z',
  pin: 'M12 2a7 7 0 0 1 7 7c0 5-7 13-7 13S5 14 5 9a7 7 0 0 1 7-7zm0 4.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z',
  disc: 'M12 2.500a9.500 9.500 0 1 1 0 19 9.500 9.500 0 0 1 0-19zm0 5.500a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm0 2.700a1.300 1.300 0 1 1 0 2.600 1.300 1.300 0 0 1 0-2.600z',
  globe: 'M12 2.500a9.500 9.500 0 1 1 0 19 9.500 9.500 0 0 1 0-19zm-1.200 2.800A7 7 0 0 0 5.200 10.800h2.500a13 13 0 0 1 3.100-5.500zm2.400 0a13 13 0 0 1 3.100 5.500h2.500a7 7 0 0 0-5.600-5.500zM12 6.700a11 11 0 0 0-2 4.100h4a11 11 0 0 0-2-4.100zm-6.800 6.500a7 7 0 0 0 5.600 5.500 13 13 0 0 1-3.100-5.500zm4.800 0a11 11 0 0 0 2 4.100 11 11 0 0 0 2-4.100zm6.300 0a13 13 0 0 1-3.100 5.500 7 7 0 0 0 5.600-5.500z',
  layers: 'M12 2.5 22.5 8 12 13.5 1.5 8zM4.3 11 12 15l7.7-4 2.8 1.5L12 18 1.500 12.500zM4.300 15.500 12 19.500l7.700-4L22.500 17 12 22.500 1.500 17z',
  list: 'M3 4h4v3H3zM9 4h12v3H9zM3 10.500h4v3H3zM9 10.500h12v3H9zM3 17h4v3H3zM9 17h12v3H9z',
  alarm: 'M12 2.500 23 21.500H1zM11 9v6h2V9zM11 16.800V19h2v-2.200z',
};
const CATEGORY: Record<string, Symbol> = { aircraft: 'aircraft', ship: 'ship', aprs: 'pin', spot: 'antenna', sonde: 'balloon', sensor: 'sensor', mesh: 'mesh', pager: 'pager', satellite: 'satellite', voice: 'voice', picture: 'picture', beacon: 'beacon', radio: 'radio', weather: 'cloud', time: 'clock' };
/** APRS stations name a symbol themselves; the second character says what it is. Only the common ones are told apart. */
const APRS: Record<string, Symbol> = { '>': 'car', 'P': 'car', 'j': 'car', 'v': 'car', 'R': 'truck', 'k': 'truck', 'u': 'truck', 'U': 'truck', 'f': 'truck', 'a': 'truck', 'b': 'bike', '<': 'bike', '[': 'person', '-': 'house', 'y': 'house', 'h': 'house', '_': 'cloud', 'W': 'cloud', '#': 'tower', 'r': 'tower', 'n': 'tower', '&': 'gate', 'I': 'gate', 'O': 'balloon', "'": 'aircraft', '^': 'aircraft', 'X': 'aircraft', 'g': 'aircraft', 's': 'ship', 'Y': 'ship', 'C': 'ship', 'S': 'satellite', '`': 'antenna' };
/** LoRa networks, and APRS as far as it carries messages. */
export const NETS: Record<string, { name: string; hue: string; symbol: Symbol }> = {
  meshtastic: { name: 'Meshtastic', hue: '#67c98a', symbol: 'meshtastic' }, meshcore: { name: 'MeshCore', hue: '#ff7a90', symbol: 'meshcore' }, meshcom: { name: 'MeshCom', hue: '#f2b34e', symbol: 'meshcom' }, fanet: { name: 'FANET', hue: '#d78bff', symbol: 'fanet' }, reticulum: { name: 'Reticulum', hue: '#5fb4e8', symbol: 'mesh' }, aprs: { name: 'APRS', hue: '#f0883e', symbol: 'pin' },
};
export function symbolOf(category: string, symbol?: string | null, net?: string | null): Symbol {
  return (category === 'mesh' && net && NETS[net]?.symbol) || (category === 'aprs' && symbol && APRS[symbol[1]]) || CATEGORY[category] || 'pin';
}
export function Icon({ of, class: c }: { of: Symbol; class?: string }) {
  return <svg class={`icon ${c ?? ''}`} viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d={PATHS[of]} /></svg>;
}
