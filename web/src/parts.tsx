// The row of parts below the header, the same on every page that has some.
import { useEffect, useRef } from 'preact/hooks';
import { tr } from './i18n';
import { href, partsFor, type Page, type Role } from './route';

export function Parts({ page, part, role }: { page: Page; part: string; role: Role }) {
  const row = useRef<HTMLDivElement>(null), parts = partsFor(page, role);
  // On a phone the row is wider than the screen; the chosen part must not be hidden.
  useEffect(() => {
    const r = row.current, on = r?.querySelector<HTMLElement>('[aria-current]');
    if (r && on) r.scrollLeft = on.offsetLeft - (r.clientWidth - on.offsetWidth) / 2;
  }, [page, part]);
  if (parts.length < 2) return null;
  return <div class="parts" role="navigation" ref={row} aria-label={tr(`p_${page}` as never)}>{parts.map((p) => <a key={p.id} href={href(page, p.id)} aria-current={p.id === part ? 'page' : undefined}>{tr(p.name)}</a>)}</div>;
}
