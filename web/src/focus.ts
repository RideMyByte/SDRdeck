import { signal } from '@preact/signals';
/** Position the map should show when it opens. */
export const focus = signal<[number, number] | null>(null);
/** The map shows what was heard in the last minutes. */
export const mapMinutes = signal(60);
/** End of that time; null follows the clock. */
export const mapUntil = signal<number | null>(null);
/** The place asked about: how to hear it from here. */
export const askAbout = signal<[number, number] | null>(null);
/** The timeline is open. */
export const timeline = signal(false);
/** Ways through a LoRa network are drawn. */
export const meshWays = signal(false);
/** The station whose ways stand out: pointed at, or held by its open window. */
export const meshPick = signal<{ id: string; held: boolean } | null>(null);
