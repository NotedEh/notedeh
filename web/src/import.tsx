import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from './api.ts';
import { mayI } from './pages.ts';
import { linkTo } from './router.ts';
import { notifyError } from './ui.tsx';
import { pagesOf, listOf, rich, reasonOf, t, tn, type Said } from './i18n.ts';

type Job = {
  step: 'reading' | 'files' | 'saving' | 'done' | 'failed'; progress: number; error?: Said;
  result?: { from: string; pageId: string; pages: number; databases: number; rows: number; files: number; notes: number };
};

const STEPS = { reading: t('Reading the pages'), files: t('Copying files'), saving: t('Saving') };


/** Unlike fetch, this tells how much of a large file has been sent. */
function send(url: string, file: File, onProgress: (part: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', url);
    request.setRequestHeader('content-type', 'application/octet-stream');
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); };
    request.onload = () => {
      if (request.status === 200) { resolve(); return; }
      let message = t('The server answered with an error ({status}).', { status: request.status });
      try { message = reasonOf(JSON.parse(request.responseText)) ?? message; } catch { /* a proxy in front of NotedEh answered */ }
      if (request.status === 413 && !request.responseText.startsWith('{')) message = t('The file is too large for the proxy in front of NotedEh.');
      reject(new Error(message));
    };
    request.onerror = () => reject(new Error(t('The file could not be sent. It may be too large, or the connection was lost.')));
    request.send(file);
  });
}

/** Where an import can go. Personal is not among them: what a team shared must not end up where only one person can get at it. */
const PLACES = [
  { space: 'workspace', name: t('Workspace'), hint: t('Everyone here can open the pages. A private collection from Outline can only be opened by admins, until you share it.') },
  { space: 'work', name: t('My work'), hint: t('Only you can open the pages, until you move them to the workspace.') },
];

export function Import() {
  const [job, setJob] = useState<Job | null>(null);
  const [sending, setSending] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [maxMb, setMaxMb] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const running = job !== null && job.step !== 'done' && job.step !== 'failed';

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let seen = running;
    const look = async () => {
      try {
        const answer = await api<{ job: Job | null; maxMb: number }>('GET', '/api/import');
        if (stopped) return;
        setMaxMb(answer.maxMb);
        // The server forgets an import only when it restarts.
        if (!answer.job && seen) setError(t('NotedEh restarted during the import. Nothing was imported, so you can try again.'));
        setJob(answer.job);
        seen = Boolean(answer.job && answer.job.step !== 'done' && answer.job.step !== 'failed');
        if (!seen) return;
      } catch (problem) {
        if (stopped) return;
        if (!seen) { notifyError(problem); return; }
      }
      timer = window.setTimeout(look, 1000);
    };
    void look();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [running]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const file = values.get('file') as File;
    setError('');
    setJob(null);
    if (maxMb && file.size > maxMb * 1024 * 1024) { setError(t('An import can be at most {maxMb} MB. Export fewer pages at a time, or ask an admin to raise the limit.', { maxMb })); return; }
    setSending(0);
    send(`/api/import?space=${values.get('space')}&name=${encodeURIComponent(file.name)}`, file, setSending)
      .then(() => { form.current?.reset(); setJob({ step: 'reading', progress: 0 }); }, (problem: Error) => setError(problem.message))
      .finally(() => setSending(null));
  };

  const busy = sending !== null || running;
  const part = sending ?? job?.progress ?? 0;
  const { result } = job ?? {};
  return (
    <main className="panel">
      <h1>{t('Import')}</h1>
      <p className="hint">{rich('<b>Notion:</b> open Settings, General, Export all workspace content, or Export in the menu of one page. Choose <b2>HTML</b2> and include subpages.', { b: (text) => <b>{text}</b>, b2: (text) => <b>{text}</b> })}</p>
      <p className="hint">{rich('<b>Outline:</b> open Settings, Export, or Export in the menu of one collection. Choose <b2>JSON</b2> and include attachments.', { b: (text) => <b>{text}</b>, b2: (text) => <b>{text}</b> })}</p>
      <p className="hint">{rich('<b>Markdown and CSV:</b> one <b2>.md</b2> or <b3>.csv</b3> file, or a ZIP with a folder of them. Folders become pages with pages inside them, and each CSV file becomes a database. An export from NotedEh works too, but not everything on a page is in it.', { b: (text) => <b>{text}</b>, b2: (text) => <b>{text}</b>, b3: (text) => <b>{text}</b> })}</p>
      <form className="import" ref={form} onSubmit={submit}>
        {mayI('import') ? (
          <fieldset disabled={busy}>
            <legend>{t('Where should the pages go?')}</legend>
            {PLACES.map(({ space, name, hint }, at) => (
              <label key={space}><input type="radio" name="space" value={space} defaultChecked={at === 0} /><span>{name}<small>{hint}</small></span></label>
            ))}
          </fieldset>
        ) : (
          <>
            <input type="hidden" name="space" value="work" />
            <p>{t('The pages arrive in My work, where only you see them. You can move them to the workspace from there. You do not have permission to import into the workspace directly.')}</p>
          </>
        )}
        <label><span>{t('File to import (ZIP, Markdown or CSV)')}</span><input type="file" name="file" accept=".zip,.md,.markdown,.csv,application/zip,text/markdown,text/csv" required disabled={busy} /></label>
        <button className="button primary" disabled={busy}>{t('Import')}</button>
      </form>
      {busy && (
        <div role="status">
          <p>{sending !== null ? (sending < 1 ? t('Sending the file') : t('Finishing the upload')) : STEPS[job!.step as keyof typeof STEPS]}{part > 0 && part < 1 && ` (${Math.floor(part * 100)}%)`}</p>
          <progress value={part || undefined} max={1} />
          <p className="hint">{sending !== null ? t('Keep this page open until the file has arrived.') : t('You can leave this page. The import goes on without it.')}</p>
        </div>
      )}
      {(error || job?.error) && <p className="error" role="alert">{error || t(job!.error!.text, job!.error!.values)}</p>}
      {result && (
        <p role="status">
          {rich('Imported {parts}.{notes} <a>See the import and what is different</a>', { parts: listOf([result.pages > 0 && pagesOf(result.pages), result.databases > 0 && t('{databases} with {rows}', { databases: tn(result.databases, '1 database', '{count} databases'), rows: tn(result.rows, '1 row', '{count} rows') }), result.files > 0 && tn(result.files, '1 file', '{count} files')].filter((part) => part !== false)), notes: result.notes > 0 && ` ${/^(Notion|Outline)$/.test(result.from) ? t('Some things are different from {from}.', { from: result.from }) : t('Some things are different from the files.')}`, a: (text) => <a {...linkTo(`/page/${result.pageId}`)}>{text}</a> })}</p>
      )}
    </main>
  );
}
