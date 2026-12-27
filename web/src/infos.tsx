// What should be at hand without internet: saved web pages, screenshots and manuals.
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { lang, tr, type Key } from './i18n';
import { sizeText } from './format';
import { every } from './poll';
import { admin, api, say } from './state';

type Kind = 'page' | 'picture' | 'pdf';
interface Info { id: number; kind: Kind; title: string; note: string; url: string | null; time: number; bytes: number; working: boolean; error: string | null; missing: number }
const KINDS: [Kind, Key][] = [['page', 'inPages'], ['picture', 'inPictures'], ['pdf', 'inPdfs']];
const only = signal<Kind | ''>('');
const stamp = (ms: number) => new Date(ms).toLocaleString(lang.value, { dateStyle: 'medium', timeStyle: 'short' });

export function InfosPage() {
  const [list, set] = useState<Info[] | null>(null), [q, find] = useState(''), [change, edit] = useState<number | null>(null), [sending, send] = useState('');
  const load = () => api<Info[]>('GET', '/infos').then(set).catch((e) => { say(e.message); set((l) => l ?? []); });
  const working = !!list?.some((i) => i.working);
  useEffect(() => { void load(); return every(working ? 2000 : 60_000, load); }, [working]);
  const upload = async (files: File[]) => {
    for (const [n, f] of files.entries()) {
      send(`${n + 1}/${files.length} ${f.name}`);
      try {
        const r = await fetch(`/api/infos?name=${encodeURIComponent(f.name)}`, { method: 'PUT', body: f, headers: { 'content-type': 'application/octet-stream' } });
        if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? r.statusText);
      } catch (e) { say(`${f.name}: ${(e as Error).message}`); }
    }
    send('');
    await load();
  };
  const latest = useRef(upload);
  latest.current = upload;
  useEffect(() => {
    if (!admin.value) return;
    const paste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length || (e.target as HTMLElement).closest('input, textarea')) return;
      e.preventDefault();
      // The clipboard calls every picture the same.
      const at = new Date().toLocaleString(lang.value, { dateStyle: 'short', timeStyle: 'medium' });
      void latest.current(files.map((f) => (/^image\.\w+$/.test(f.name) ? new File([f], `Screenshot ${at}.${f.type.split('/')[1]}`, { type: f.type }) : f)));
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [admin.value]);
  if (!list) return <p class="muted">{tr('loading')}</p>;
  const act = (f: Promise<unknown>) => void f.then(load).catch((e) => say(e.message));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), found = list.filter((i) => words.every((w) => `${i.title} ${i.note} ${i.url ?? ''}`.toLowerCase().includes(w))), shown = found.filter((i) => !only.value || i.kind === only.value);
  return (
    <div class="infos" onDragOver={(e) => { if (admin.value && e.dataTransfer?.types.includes('Files')) e.preventDefault(); }} onDrop={(e) => { const f = [...(e.dataTransfer?.files ?? [])]; if (admin.value && f.length) { e.preventDefault(); void upload(f); } }}>
      <p class="muted">{tr('inHint')}</p>
      {admin.value && <div class="halves">
        <section class="panel"><h2>{tr('inPage')}</h2>
          <form class="inline" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget as HTMLFormElement, url = String(new FormData(f).get('url')); act(api('POST', '/infos', { url }).then(() => f.reset())); }}><input name="url" required inputMode="url" autocomplete="off" autocapitalize="off" placeholder="https://" aria-label={tr('inAddress')} /><button>{tr('inSave')}</button></form>
          <p class="muted"><small>{tr('inPageHint')}</small></p></section>
        <section class="panel"><h2>{tr('inUpload')}</h2>
          <input type="file" multiple accept=".pdf,.html,.htm,image/png,image/jpeg,image/webp,image/gif" aria-label={tr('inUpload')} disabled={!!sending} onChange={(e) => { const i = e.currentTarget, f = [...(i.files ?? [])]; void upload(f).then(() => (i.value = '')); }} />
          {sending && <p role="status">{tr('inUploading')}: {sending}</p>}
          <p class="muted"><small>{tr('inUploadHint')}</small></p></section>
      </div>}
      {list.length > 0 && <div class="chips groups"><button class="chip" aria-pressed={!only.value} onClick={() => (only.value = '')}>{tr('inAll')} <small>{found.length}</small></button>
        {KINDS.map(([k, name]) => <button key={k} class="chip" aria-pressed={only.value === k} onClick={() => (only.value = k)}>{tr(name)} <small>{found.filter((i) => i.kind === k).length}</small></button>)}
        <input type="search" value={q} placeholder={tr('inSearch')} aria-label={tr('inSearch')} onInput={(e) => find(e.currentTarget.value)} /></div>}
      {!list.length && <p class="muted">{tr('inNothing')}</p>}
      <div class="shelf">{shown.map((i) => {
        const there = i.bytes > 0, link = `/api/infos/${i.id}/file?t=${i.time}`;
        return <article key={i.id} class="panel">
          {i.kind === 'picture' && <a href={link} target="_blank" rel="noreferrer"><img src={link} alt="" loading="lazy" /></a>}
          <h3>{there ? <a href={link} target="_blank" rel="noreferrer">{i.title}</a> : i.title}</h3>
          <small class="muted">{i.kind === 'pdf' ? 'PDF' : tr(i.kind === 'page' ? 'inPages' : 'inPictures')}{there && ` · ${sizeText(i.bytes)} · ${tr('inAsOf')} ${stamp(i.time)}`}{i.missing > 0 && ` · ${i.missing} ${tr('inMissing')}`}</small>
          {i.working && <p role="status">{tr('inWorking')}</p>}
          {i.error && <p class="bad"><small>{tr(there ? 'inOldKept' : 'inFailed')}: {i.error}</small></p>}
          {change === i.id ? <form class="edit" onSubmit={(e) => { e.preventDefault(); act(api('PUT', `/infos/${i.id}`, Object.fromEntries(new FormData(e.currentTarget as HTMLFormElement))).then(() => edit(null))); }}>
            <label>{tr('inTitle')}<input name="title" required maxLength={200} defaultValue={i.title} /></label><label>{tr('inNote')}<textarea name="note" rows={3} maxLength={2000} defaultValue={i.note} /></label>
            <span class="chips"><button>{tr('save')}</button><button type="button" class="link" onClick={() => edit(null)}>{tr('cancel')}</button></span></form>
            : i.note && <p class="note">{i.note}</p>}
          <span class="chips">{i.url && <a class="link" href={i.url} target="_blank" rel="noreferrer">{tr('inOriginal')}</a>}
            {admin.value && change !== i.id && <><button class="link" onClick={() => edit(i.id)}>{tr('inEdit')}</button>{i.url && !i.working && <button class="link" onClick={() => act(api('POST', `/infos/${i.id}`))}>{tr('inRenew')}</button>}
            <button class="link" onClick={() => { if (confirm(`${tr('remove')}: ${i.title}?`)) act(api('DELETE', `/infos/${i.id}`)); }}>{tr('remove')}</button></>}</span>
        </article>;
      })}</div>
    </div>
  );
}
