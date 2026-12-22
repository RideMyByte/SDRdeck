import { useState } from 'preact/hooks';
import { lang, setLang, tr } from './i18n';
import { api, refresh } from './state';

export function Login({ setup, name }: { setup: boolean; name: string }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget as HTMLFormElement));
    setBusy(true);
    setError('');
    try {
      await api('POST', setup ? '/setup' : '/login', f);
      await refresh();
    } catch (x) {
      setError((x as Error).message);
    }
    setBusy(false);
  };
  return (
    <form class="login" onSubmit={submit}>
      <img src="/icon.svg" alt="" width="56" height="56" />
      <h1>{setup ? tr('setupTitle') : name}</h1>
      {setup && <p>{tr('setupText')}</p>}
      {setup && <label>{tr('setupCode')}<input name="code" inputMode="numeric" autocomplete="off" required /></label>}
      <label>{tr('name')}<input name="name" autocomplete="username" autocapitalize="none" required /></label>
      <label>{tr('password')}<input name="password" type="password" autocomplete={setup ? 'new-password' : 'current-password'} minLength={setup ? 8 : undefined} required /></label>
      {error && <p class="bad" role="alert">{error}</p>}
      <button class="primary" disabled={busy}>{setup ? tr('create') : tr('signIn')}</button>
      <button type="button" class="link" onClick={() => setLang(lang.value === 'de' ? 'en' : 'de')}>{lang.value === 'de' ? 'English' : 'Deutsch'}</button>
    </form>
  );
}
