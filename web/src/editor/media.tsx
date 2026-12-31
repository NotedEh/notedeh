import { createReactBlockSpec } from '@blocknote/react';
import { useState } from 'react';
import { bookmarkConfig, embedConfig, pdfConfig } from '../../../shared/schema.ts';
import { api } from '../api.ts';
import { LinkIcon } from '../icons.tsx';
import { notify, notifyError } from '../ui.tsx';
import { useFileUrl } from '../vault/vault.ts';
import { Apart, AskAddress, Resizable, webAddress } from './apart.tsx';
import { embedAddress, embedHeight } from './embeds.ts';
import { addPicture } from './picture.tsx';
import { t } from '../i18n.ts';

export const NOT_AN_ADDRESS = new Error(t('That is not a web address. It should look like example.com/page.'));

/** A picture from elsewhere, which may have gone away since. */
function Picture({ src, className }: { src: string; className: string }) {
  const [broken, setBroken] = useState(false);
  return src && !broken ? <img className={className} src={src} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false} onError={() => setBroken(true)} /> : null;
}

type Preview = { url: string; title: string; description: string; image: string; icon: string; embeds: boolean; visited: string[]; /** The link leads to a picture, and not to a page. */ isPicture: boolean };
/** Asks the server, because a browser does not let one site read another. */
export const look = (url: string) => api<Preview>('POST', '/api/link-preview', { url }).catch(() => null);
export const bookmarkOf = ({ embeds: _embeds, visited: _visited, isPicture: _isPicture, ...props }: Preview) => props;

export const createBookmark = createReactBlockSpec(bookmarkConfig, {
  render: ({ block, editor }) => {
    const { url, title, description, image, icon } = block.props;
    if (!url) {
      if (!editor.isEditable) return <span />;
      return (
        <Apart>
          <AskAddress label={t('Paste a link to a page')} action={t('Add bookmark')} onSubmit={async (given) => {
            const address = webAddress(given);
            if (!address) { notifyError(NOT_AN_ADDRESS); return; }
            const found = await look(address.href);
            editor.updateBlock(block, { props: found ? bookmarkOf(found) : { url: address.href } });
          }} />
        </Apart>
      );
    }
    const address = webAddress(url);
    return (
      <a className="bookmark" href={address?.href} target="_blank" rel="noreferrer" contentEditable={false} draggable={false}>
        <span className="bookmark-text">
          <strong>{title || address?.hostname || url}</strong>
          {description && <span>{description}</span>}
          <small><Picture src={icon} className="bookmark-icon" />{url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</small>
        </span>
        <Picture src={image} className="bookmark-image" />
      </a>
    );
  },
  toExternalHTML: ({ block }) => (block.props.url ? <p><a href={block.props.url}>{block.props.title || block.props.url}</a></p> : null),
});

export const createEmbed = createReactBlockSpec(embedConfig, {
  render: ({ block, editor }) => {
    const { url, height } = block.props;
    const address = url ? webAddress(url) : null;
    if (!address) {
      return !editor.isEditable ? <span /> : (
        <Apart>
          <AskAddress label={t('Paste a link to a video, map, design or other page')} action={t('Embed')} onSubmit={async (given) => {
            let found = webAddress(given);
            if (!found) { notifyError(NOT_AN_ADDRESS); return; }
            // Inside a frame of its own, NotedEh would only refuse to load.
            if (found.host === window.location.host) { notifyError(new Error(t('Use “Link to page” or a synced block for pages of your own.'))); return; }
            if (found.protocol !== 'https:') { notifyError(new Error(t('Only secure addresses, which start with https, can be embedded.'))); return; }
            // Known players are made to be embedded. Of any other site, ask whether it allows that.
            const known = embedAddress(found) !== found.href;
            const page = known ? null : await look(found.href);
            if (page?.isPicture) { await addPicture(editor as never, block.id, found); return; }
            // A link from a search result or a shortened one can lead to a player as well.
            const visited = (page?.visited ?? []).flatMap((one) => webAddress(one) ?? []);
            const player = visited.find((one) => embedAddress(one) !== one.href);
            if (page) found = player ?? webAddress(page.url) ?? found;
            if (page && !player && (!page.embeds || found.protocol !== 'https:')) {
              editor.updateBlock(block, { type: 'bookmark', props: bookmarkOf(page) } as never);
              notify(t('{replace} does not allow this page to be embedded, so it was added as a bookmark. If it is a video, open it and copy the address from your browser.', { replace: found.hostname.replace(/^www\./, '') }));
              return;
            }
            editor.updateBlock(block, { props: { url: found.href, height: embedHeight(embedAddress(found)) } });
          }} />
        </Apart>
      );
    }
    return (
      <Apart>
        <Resizable height={height} onResize={editor.isEditable ? (next) => { editor.updateBlock(block, { props: { height: next } }); } : undefined}>
          {address.protocol === 'https:' && address.host !== window.location.host && (
            // The frame may use its own site's sign-in, but cannot reach or replace this page.
            <iframe src={embedAddress(address)} title={t('Embedded from {hostname}', { hostname: address.hostname })} loading="lazy" allow="fullscreen; encrypted-media; picture-in-picture; clipboard-write"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation" referrerPolicy="strict-origin-when-cross-origin" />
          )}
        </Resizable>
        <a className="source" href={address.href} target="_blank" rel="noreferrer"><LinkIcon size={13} /> {address.hostname.replace(/^www\./, '')}</a>
      </Apart>
    );
  },
  toExternalHTML: ({ block }) => (block.props.url ? <p><a href={block.props.url}>{block.props.url}</a></p> : null),
});

export const createPdf = createReactBlockSpec(pdfConfig, {
  render: ({ block, editor }) => {
    const { url, name, height } = block.props;
    const [busy, setBusy] = useState(false);
    const shown = useFileUrl(url);
    // Visitors with a link get files at another address.
    const address = /^(\/api\/shared\/[\w-]+)?\/files\/[0-9a-f-]{36}\/[^/]+$/.test(url) ? new URL(url, window.location.origin) : url ? webAddress(url) : null;
    if (!address) {
      const upload = async (file: File | undefined) => {
        if (!file || !editor.uploadFile) return;
        setBusy(true);
        // The editor reports a failed upload by itself.
        try { editor.updateBlock(block, { props: { url: String(await editor.uploadFile(file, block.id)), name: file.name } }); } catch { setBusy(false); }
      };
      return !editor.isEditable ? <span /> : (
        <Apart>
          <AskAddress label={t('Or paste a link to a PDF')} action={t('Show PDF')} onSubmit={(given) => {
            const found = webAddress(given);
            if (!found || found.protocol !== 'https:') { notifyError(new Error(t('Only secure addresses, which start with https, can be shown here.'))); return; }
            editor.updateBlock(block, { props: { url: found.href, name: decodeURIComponent(found.pathname.split('/').pop() || found.hostname) } });
          }}>
            <label className="button upload">{busy ? t('Uploading…') : t('Choose a PDF')}<input type="file" accept="application/pdf,.pdf" disabled={busy} onChange={(event) => { void upload(event.target.files?.[0]); event.target.value = ''; }} /></label>
          </AskAddress>
        </Apart>
      );
    }
    return (
      <Apart>
        <Resizable height={height} onResize={editor.isEditable ? (next) => { editor.updateBlock(block, { props: { height: next } }); } : undefined}>
          {/* No sandbox: browsers do not show PDF files inside one. */}
          <iframe src={url.startsWith('/files/') ? shown || undefined : address.href} title={name || t('PDF')} loading="lazy" referrerPolicy="no-referrer" />
        </Resizable>
        <a className="source" href={url.startsWith('/files/') ? url : address.href} target="_blank" rel="noreferrer"><LinkIcon size={13} /> {name || address.hostname}</a>
      </Apart>
    );
  },
  toExternalHTML: ({ block }) => (block.props.url ? <p><a href={block.props.url}>{block.props.name || block.props.url}</a></p> : null),
});
