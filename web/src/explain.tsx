// The small "i" beside a service. The explanations themselves are loaded only when somebody asks for one.
import { signal } from '@preact/signals';
import { tr } from './i18n';

/** Id of a decoder or of an entry in knowledge.ts. */
export const explained = signal<string | null>(null);
export function Info({ id, name }: { id: string; name: string }) {
  const label = `${tr('whatIs')} ${name}?`;
  return <button type="button" class="why" aria-label={label} title={label} onClick={(e) => { e.preventDefault(); e.stopPropagation(); explained.value = id; }}>i</button>;
}
/** Explanations for the uses of the amateur bands in the band view. */
export const USE_ENTRY: Record<string, string> = { cw: 'cw', digi: 'ft8', voice: 'ssb', fm: 'fm', beacon: 'propagation', sat: 'satellite', rptin: 'repeater', rptout: 'repeater', mixed: 'modulation' };
