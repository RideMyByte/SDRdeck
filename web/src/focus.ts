import { signal } from '@preact/signals';
/** Position the map should show when it opens. */
export const focus = signal<[number, number] | null>(null);
/** The map shows what was heard in the last minutes. */
export const mapMinutes = signal(60);
