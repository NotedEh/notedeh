import { FilePanel, UploadTab, useBlockNoteEditor, type FilePanelProps } from '@blocknote/react';
import { useState } from 'react';
import { ApiError } from '../api.ts';
import { notify, notifyError } from '../ui.tsx';
import { AskAddress, webAddress } from './apart.tsx';
import { bookmarkOf, look, NOT_AN_ADDRESS } from './media.tsx';
import { reasonOf, t } from '../i18n.ts';

type AnyEditor = ReturnType<typeof useBlockNoteEditor<any, any, any>>;

/** Whether this browser gets to see a picture straight from its own site. */
const loads = (address: string) => new Promise<boolean>((resolve) => {
  const picture = new Image();
  const timer = setTimeout(() => resolve(false), 10_000);
  picture.onload = () => { clearTimeout(timer); resolve(picture.naturalWidth > 1); };
  picture.onerror = () => { clearTimeout(timer); resolve(false); };
  picture.referrerPolicy = 'no-referrer';
  picture.src = address;
});

async function download(address: string): Promise<File> {
  const response = await fetch('/api/picture', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: address }) });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new ApiError(response.status, reasonOf(problem) ?? t('The picture could not be fetched.'), problem);
  }
  const name = /filename\*=UTF-8''(.+)$/.exec(response.headers.get('content-disposition') ?? '')?.[1];
  return new File([await response.blob()], name ? decodeURIComponent(name) : 'picture');
}

/** Turns a block into the picture that a link leads to, with a copy of it on this server. Where that cannot be, it links to it, or becomes a bookmark. */
export async function addPicture(editor: AnyEditor, blockId: string, given: URL): Promise<void> {
  const block = () => editor.getBlock(blockId);
  let problem: ApiError;
  try {
    const file = await download(given.href);
    if (!block()) return;
    // The editor reports a failed upload by itself.
    const url = await editor.uploadFile!(file, blockId).catch(() => null);
    if (url && block()) editor.updateBlock(blockId, { type: 'image', props: { url: String(url), name: file.name } });
    return;
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 422) { notifyError(error); return; }
    problem = error;
  }
  const address = webAddress(String(problem.details.address ?? ''));
  if (address && await loads(address.href)) {
    if (!block()) return;
    editor.updateBlock(blockId, { type: 'image', props: { url: address.href, name: address.hostname } });
    notify(t('The picture is shown from its own site, because NotedEh could not save a copy. It disappears here if that site removes it.'));
    return;
  }
  const page = await look(given.href);
  if (!block()) return;
  editor.updateBlock(blockId, { type: 'bookmark', props: page ? bookmarkOf(page) : { url: given.href } });
  notify(t('{message} It was added as a bookmark. You can also save the picture on your device and upload it.', { message: problem.message }));
}

function LinkTab({ blockId }: FilePanelProps) {
  const editor = useBlockNoteEditor<any, any, any>();
  return (
    <AskAddress label={t('Paste a link to a picture')} action={t('Add picture')} onSubmit={async (given) => {
      const address = webAddress(given);
      if (!address) { notifyError(NOT_AN_ADDRESS); return; }
      await addPicture(editor, blockId, address);
    }} />
  );
}

/** Asks for a file. For a picture, a link to it does as well, and so does one to the page that it is on. */
export function MediaPanel({ blockId }: FilePanelProps) {
  const editor = useBlockNoteEditor<any, any, any>();
  const [loading, setLoading] = useState(false);
  if (editor.getBlock(blockId)?.type !== 'image') return <FilePanel blockId={blockId} />;
  return (
    <FilePanel blockId={blockId} tabs={[
      { name: t('Upload'), tabPanel: loading ? <div className="spinner" role="status" aria-label={t('Loading')} /> : <UploadTab blockId={blockId} setLoading={setLoading} /> },
      { name: t('From a link'), tabPanel: <LinkTab blockId={blockId} /> },
    ]} />
  );
}
