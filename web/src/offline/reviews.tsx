import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { valueToText, type Column, type Value } from '../../../shared/database.ts';
import { around, comparePieces, findBlock, insertAfter, isText, joinText, replaceBlock, same, withText, type Block, type Clash, type Pick, type Piece } from '../../../shared/merge.ts';
import { api } from '../api.ts';
import { PageGlyph } from '../icons.tsx';
import { createPage, findPage } from '../pages.ts';
import { linkTo } from '../router.ts';
import { formatDate } from '../trash.tsx';
import { Confirm, notify, notifyError } from '../ui.tsx';
import { dropRefused, loadReviews, refusedFile, useOffline, type Review } from './offline.ts';
import { withLivePage } from './text.ts';
import { language, listOf, t, tn } from '../i18n.ts';

const TextBox = lazy(() => import('./text-box.tsx').then((module) => ({ default: module.TextBox })));
const Shown = lazy(() => import('./text-box.tsx').then((module) => ({ default: module.Shown })));

const patch = () => import('../../../shared/patch.ts');
const readPage = (id: string) => withLivePage(id, async (doc) => (await patch()).blocksOf(doc));
/** Changes a page to what `make` says, starting from what is on it at that moment. */
const changePage = (id: string, make: (now: Block[]) => Block[]) => withLivePage(id, async (doc) => { const { applyBlocks, blocksOf } = await patch(); applyBlocks(doc, make(blocksOf(doc))); });
const done = async (review: Review, changed = false) => { await api('POST', `/api/reviews/${review.id}/done`, { changed }, { direct: true }); await loadReviews(); };

/** Runs an answer once, however often someone clicks. */
function useAnswer(): [boolean, (run: () => Promise<unknown>) => void] {
  const [busy, setBusy] = useState(false);
  return [busy, (run) => { setBusy(true); run().catch(notifyError).finally(() => setBusy(false)); }];
}

const SOMEONE = t('Someone else');
const nameOthers = ({ others }: Review) => (others.length > 0 ? new Intl.ListFormat(language()).format(others) : SOMEONE);

// --- Text ---

const plain = (items: { text?: string; content?: unknown; type: string; props?: unknown }[]): string => items.map((item) => item.text ?? (Array.isArray(item.content) ? plain(item.content) : typeof item.content === 'string' ? item.content : item.type === 'person' ? `@${(item.props as { name?: string }).name ?? ''}` : item.type === 'pageMention' ? findPage((item.props as { pageId: string }).pageId)?.title ?? t('a page') : item.type === 'date' ? (item.props as { date: string }).date : '')).join('');

/** The two versions of a paragraph as one text. Shows who changed what, and lets someone pick where both changed the same words. */
function Pieces({ pieces, picks, others, onPick }: { others: string; pieces: Piece[]; picks: Pick[]; onPick: (index: number, pick: Pick) => void }) {
  let clash = -1;
  return (
    <p className="pieces">
      {pieces.map((piece, at) => {
        if (piece.by === 'clash') {
          const index = ++clash;
          const pick = picks[index] ?? 'theirs';
          const [mine, theirs] = [plain(piece.mine), plain(piece.theirs)];
          const choice = (as: Pick, text: string) => <button type="button" data-by={as} aria-pressed={pick === as} title={as === 'mine' ? t('Take your words') : t('Take their words')} onClick={() => onPick(index, as)}>{text.trim() || t('Nothing')}</button>;
          return (
            <span key={at} className="clash" role="group" aria-label={t('Both changed these words')}>
              {choice('theirs', theirs)}{choice('mine', mine)}
              {mine.trim() && theirs.trim() && <button type="button" data-by="both" aria-pressed={pick === 'both'} onClick={() => onPick(index, 'both')}>{t('Both')}</button>}
            </span>
          );
        }
        const [text, gone] = [plain(piece.text), plain(piece.gone)];
        if (piece.by === 'nobody') return <span key={at}>{text}</span>;
        const who = piece.by === 'mine' ? t('You') : piece.by === 'theirs' ? others : t('Both of you');
        return <span key={at}>{gone.trim() && <del data-by={piece.by} title={t('{who} took this out', { who })}>{gone.trim()}</del>}{gone.trim() && ' '}{text && <ins data-by={piece.by} title={t('{who} wrote this', { who })}>{text}</ins>}</span>;
      })}
    </p>
  );
}

function Around({ blocks }: { blocks: Block[] }) {
  return blocks.length > 0 ? <div className="around"><Shown content={blocks} /></div> : null;
}

/** Someone reads the paragraph with what is around it, changes it if need be, and only then it goes on the page. */
function TextReview({ review }: { review: Review }) {
  const { clash } = review.data as { clash: Clash };
  const others = nameOthers(review);
  const [now, setNow] = useState<Block[] | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [own, setOwn] = useState<unknown>(null);
  const [busy, answer] = useAnswer();
  const load = useCallback(() => { readPage(review.pageId).then(setNow, notifyError); }, [review.pageId]);
  useEffect(load, [load]);
  const theirs = now && findBlock(now, clash.id);
  const words = clash.kind === 'both' && theirs && clash.mine && isText(clash.mine.content) && isText(theirs.content);
  const pieces = useMemo(() => (words ? comparePieces(clash.base?.content ?? [], clash.mine!.content, theirs!.content) : []), [words, clash, theirs]);
  if (!now) return <p className="hint">{t('Getting the page…')}</p>;

  const finish = (say: string, make: ((blocks: Block[]) => Block[]) | null) => answer(async () => {
    if (make) await changePage(review.pageId, make);
    await done(review, make !== null);
    notify(say);
  });
  const context = around(now, clash.id) ?? (clash.after ? (() => { const near = around(now, clash.after!); const block = findBlock(now, clash.after!); return near && block ? { before: [...near.before.slice(-1), block], after: near.after } : null; })() : { before: [], after: now.slice(0, 2) });
  const frame = (middle: ReactNode) => <div className="reading">{context && <Around blocks={context.before} />}{middle}{context && <Around blocks={context.after} />}</div>;

  if (words) {
    const joined = own ?? joinText(clash.base?.content ?? [], clash.mine!.content, theirs.content, picks);
    const use = (content: unknown) => (blocks: Block[]) => { const block = findBlock(blocks, clash.id); return block ? replaceBlock(blocks, clash.id, [withText(clash, block, content)]) : blocks; };
    return (
      <>
        <p className="legend"><ins data-by="mine">{t('You')}</ins> <ins data-by="theirs">{others}</ins>{pieces.some((piece) => piece.by === 'clash') && ` ${t('Where both of you changed the same words, pick whose to take.')}`}</p>
        <Pieces others={others} pieces={pieces} picks={picks} onPick={(index, pick) => { setOwn(null); setPicks((before) => { const next = [...before]; for (let i = 0; i < index; i++) next[i] ??= 'theirs'; next[index] = pick; return next; }); }} />
        <h4>{t('How it reads then')}</h4>
        {frame(<div className="chosen"><TextBox key={JSON.stringify(picks)} block={{ ...theirs, content: joined, children: [] }} onChange={(content) => setOwn(content)} /></div>)}
        <p className="hint">{t('You can still change it here, for example so that the grammar is right.')}</p>
        <div className="row">
          <button type="button" className="button primary" disabled={busy} onClick={() => finish(t('The paragraph is on the page now'), same(joined, theirs.content) ? null : use(joined))}>{t('Use this text')}</button>
          <button type="button" className="button" disabled={busy} onClick={() => finish(t('Kept as it is'), null)}>{t('Keep only theirs')}</button>
          <button type="button" className="button" disabled={busy} onClick={() => finish(t('Your text is on the page now'), use(clash.mine!.content))}>{t('Take only mine')}</button>
        </div>
      </>
    );
  }
  if (clash.kind === 'both' && theirs && clash.mine) {
    return (
      <>
        <p>{others === SOMEONE ? t('You and someone else both changed this. The page shows theirs.') : t('You and {others} both changed this. The page shows theirs.', { others })}</p>
        <div className="versions"><figure><figcaption>{t('Theirs')}</figcaption><Shown content={[theirs]} /></figure><figure><figcaption>{t('Yours')}</figcaption><Shown content={[clash.mine]} /></figure></div>
        <div className="row">
          <button type="button" className="button" disabled={busy} onClick={() => finish(t('Kept as it is'), null)}>{t('Keep theirs')}</button>
          <button type="button" className="button" disabled={busy} onClick={() => finish(t('Yours is on the page now'), (blocks) => replaceBlock(blocks, clash.id, [{ ...clash.mine!, children: findBlock(blocks, clash.id)?.children ?? [] }]))}>{t('Take mine')}</button>
          <button type="button" className="button" disabled={busy} onClick={() => finish(t('Both are on the page now'), (blocks) => insertAfter(blocks, clash.id, { ...clash.mine!, id: crypto.randomUUID(), children: [] }))}>{t('Keep both')}</button>
        </div>
      </>
    );
  }
  if (clash.kind === 'i-deleted') {
    if (!theirs) return <Gone review={review} />;
    return (
      <>
        <p>{others === SOMEONE ? t('You deleted this, but someone else changed it meanwhile. It is still on the page.') : t('You deleted this, but {others} changed it meanwhile. It is still on the page.', { others })}</p>
        {frame(<div className="chosen"><Shown content={[theirs]} /></div>)}
        <div className="row">
          <button type="button" className="button" disabled={busy} onClick={() => finish(t('Kept as it is'), null)}>{t('Keep it')}</button>
          <button type="button" className="button danger" disabled={busy} onClick={() => finish(t('Deleted from the page'), (blocks) => replaceBlock(blocks, clash.id, []))}>{t('Delete it')}</button>
        </div>
      </>
    );
  }
  if (!clash.mine) return <Gone review={review} />;
  return (
    <>
      <p>{t('You changed this, but someone else deleted it meanwhile. It is not on the page.')}</p>
      {frame(<div className="chosen"><Shown content={[clash.mine]} /></div>)}
      <div className="row">
        <button type="button" className="button" disabled={busy} onClick={() => finish(t('Back on the page'), (blocks) => (findBlock(blocks, clash.id) ? blocks : insertAfter(blocks, clash.after, clash.mine!)))}>{t('Put it back')}</button>
        <button type="button" className="button" disabled={busy} onClick={() => finish(t('Left out'), null)}>{t('Leave it out')}</button>
      </div>
    </>
  );
}

function Gone({ review }: { review: Review }) {
  const [busy, answer] = useAnswer();
  return <><p>{t('This is not on the page anymore, so there is nothing left to decide.')}</p><button type="button" className="button" disabled={busy} onClick={() => answer(() => done(review))}>{t('OK')}</button></>;
}

// --- Everything else ---

type Cell = { column: CellColumn; title?: string; mine: Value | null; now: Value | null; by: string | null };
type CellColumn = globalThis.Pick<Column, 'id' | 'name' | 'type' | 'options'>;

function Two({ theirs, mine, by, say, onMine, review }: { theirs: string; mine: string; by: string | null; say: ReactNode; onMine: () => Promise<unknown>; review: Review }) {
  const [busy, answer] = useAnswer();
  return (
    <>
      <p>{say}</p>
      <div className="versions"><figure><figcaption>{by ?? t('Someone else')}</figcaption><p>{theirs || <span className="untitled">{t('Empty')}</span>}</p></figure><figure><figcaption>{t('You')}</figcaption><p>{mine || <span className="untitled">{t('Empty')}</span>}</p></figure></div>
      <div className="row">
        <button type="button" className="button" disabled={busy} onClick={() => answer(async () => { await done(review); notify(t('Kept as it is')); })}>{t('Keep theirs')}</button>
        <button type="button" className="button" disabled={busy} onClick={() => answer(async () => { await onMine(); await done(review, true); notify(t('Changed to yours')); })}>{t('Take mine')}</button>
      </div>
    </>
  );
}

/** The server did not take it, so it is only on the device where it was added. */
function RefusedFile({ review }: { review: Review }) {
  const { name, message, url } = review.data as { name: string; message: string; url?: string };
  const [file, setFile] = useState<Blob | null | undefined>(url ? undefined : null);
  const [asking, setAsking] = useState(false);
  const [busy, answer] = useAnswer();
  useEffect(() => { if (url) refusedFile(url).then((found) => setFile(found ?? null), () => setFile(null)); }, [url]);
  const letGo = async () => { if (url) await dropRefused(url); await done(review); };
  return (
    <>
      <p><b>{name}</b>: {message}</p>
      {file && <p>{t('The file is only on this device now. Save it before you let it go.')}</p>}
      {file === null && url && <p>{t('The file is only on the device where you added it.')}</p>}
      <div className="row">
        {file && <button type="button" className="button" onClick={() => {
          const address = URL.createObjectURL(file);
          Object.assign(document.createElement('a'), { href: address, download: name }).click();
          setTimeout(() => URL.revokeObjectURL(address), 60_000);
        }}>{t('Save the file')}</button>}
        <button type="button" className="button" disabled={busy || file === undefined} onClick={() => { if (url) setAsking(true); else answer(letGo); }}>{url ? t('Let it go') : t('OK')}</button>
      </div>
      {asking && <Confirm title={t('Let this file go?')} action={t('Let it go')} danger onClose={() => setAsking(false)} onConfirm={letGo}>{t('The server does not have it. Unless you saved it, it is gone.')}</Confirm>}
    </>
  );
}

function RefusedReview({ review }: { review: Review }) {
  const data = review.data as { what: string; message: string; title?: string; mine?: Block[]; body?: Record<string, unknown>; column?: CellColumn };
  const [busy, answer] = useAnswer();
  const value = data.what === 'cell' && data.column ? `${data.column.name}: ${valueToText(data.column, Object.values(data.body?.values as Record<string, Value>)[0]) || 'empty'}` : typeof data.body?.body === 'string' ? data.body.body : typeof data.body?.title === 'string' ? data.body.title : '';
  if (data.what === 'make-page') return <><p>{t('The page around it was deleted or closed meanwhile, so your new page is in My work now.')}</p><div className="row"><a className="button" {...linkTo(`/page/${review.pageId}`)}>{t('Open it')}</a><button type="button" className="button" disabled={busy} onClick={() => answer(() => done(review))}>{t('OK')}</button></div></>;
  return (
    <>
      <p>{data.message}</p>
      {data.mine && <div className="reading"><Shown content={data.mine} /></div>}
      {value && <p className="versions"><b>{value}</b></p>}
      <div className="row">
        {data.mine && <button type="button" className="button" disabled={busy} onClick={() => answer(async () => {
          const page = await createPage({ parentId: null, space: 'work' }, { title: data.title ?? '' });
          await changePage(page.id, () => data.mine!);
          await done(review);
          notify(t('It is on a new page in My work'));
        })}>{t('Put it on a new page')}</button>}
        <button type="button" className="button" disabled={busy} onClick={() => answer(() => done(review))}>{data.mine ? t('Let it go') : 'OK'}</button>
      </div>
    </>
  );
}

function MergedReview({ review }: { review: Review }) {
  const { before, taken, removed } = review.data as { before: string | null; taken: string[]; removed: number };
  const [now, setNow] = useState<Block[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, answer] = useAnswer();
  const show = () => { readPage(review.pageId).then(setNow, notifyError); };
  const parts = (count: number) => (tn(count, '1 paragraph', '{count} paragraphs'));
  return (
    <>
      <p>{t('{what} went together with what others changed. Nobody had touched the same paragraph.', { what: listOf([taken.length > 0 && t('{taken} that you wrote or changed', { taken: parts(taken.length) }), removed > 0 && t('{removed} that you deleted', { removed: parts(removed) })].filter((part) => part !== false)) })}</p>
      {now && <div className="reading"><Suspense><Marked blocks={now} ids={taken} /></Suspense></div>}
      <div className="row">
        {!now && <button type="button" className="button" onClick={show}>{t('Read it through')}</button>}
        <button type="button" className="button" disabled={busy} onClick={() => answer(() => done(review))}>{t('Looks good')}</button>
        {before && <button type="button" className="button danger" disabled={busy} onClick={() => setAsking(true)}>{t('Undo it')}</button>}
      </div>
      {asking && before && (
        <Confirm title={t('Undo it for the whole page?')} action={t('Undo')} onClose={() => setAsking(false)} onConfirm={async () => { await api('POST', `/api/pages/${review.pageId}/versions/${before}/restore`); await done(review); notify(t('The page is back to how it was before your changes came in')); }}>
          {t('The page goes back to how it was before your changes came in, for everyone. Your version stays in its history, marked as written offline.')}
        </Confirm>
      )}
    </>
  );
}
/** The page with a line next to what came from offline. */
function Marked({ blocks, ids }: { blocks: Block[]; ids: string[] }) {
  return blocks.map((block) => {
    const inside = (one: Block): boolean => ids.includes(one.id) || (one.children ?? []).some(inside);
    return <div key={block.id} className={inside(block) ? 'chosen' : 'around'}><Shown content={[block]} /></div>;
  });
}

function sayWhat(review: Review): string {
  const { data } = review;
  switch (review.kind) {
    case 'text': { const { kind } = data.clash as Clash; return kind === 'both' ? t('You both changed the same paragraph') : kind === 'i-deleted' ? t('You deleted something that was changed') : t('You changed something that was deleted'); }
    case 'cell': return data.title ? t('You both changed “{name}” of “{title}”', { name: (data.column as Column).name, title: String(data.title) }) : t('You both changed “{name}”', { name: (data.column as Column).name });
    case 'title': return data.field === 'icon' ? t('You both changed the icon') : t('You both changed the title');
    case 'move': return t('You both moved this page');
    case 'trash': return t('You deleted a page that was changed');
    case 'refused': return data.what === 'make-page' ? t('Your new page is somewhere else') : t('This could not be saved');
    case 'merged': return t('Merged without a question');
  }
}

function Answer({ review }: { review: Review }) {
  const { data, pageId } = review;
  if (review.kind !== 'refused' && (review.level !== 'edit' || review.trashed)) {
    const { clash } = data as { clash?: Clash };
    return <RefusedReview review={{ ...review, data: { what: 'text', title: data.title, message: t('This page was deleted meanwhile, or you cannot change it anymore.'), ...(clash?.mine && { mine: [clash.mine] }) } }} />;
  }
  switch (review.kind) {
    case 'text': return <TextReview review={review} />;
    case 'cell': {
      const { column, mine, now, by } = data as Cell;
      return <Two review={review} by={by} theirs={valueToText(column, now ?? undefined)} mine={valueToText(column, mine ?? undefined)} say={t('The database shows theirs.')} onMine={() => api('PATCH', `/api/rows/${pageId}`, { values: { [column.id]: mine } }, { direct: true })} />;
    }
    case 'title': return <Two review={review} by={data.by as string | null} theirs={data.now as string} mine={data.mine as string} say={t('The page shows theirs.')} onMine={() => api('PATCH', `/api/pages/${pageId}`, { [data.field as string]: data.mine }, { direct: true })} />;
    case 'move': return <Two review={review} by={null} theirs={(data.now as string | null) === null ? t('At the top level') : t('In “{now}”', { now: String(data.now) || t('Untitled') })} mine={data.place === null ? t('At the top level') : t('In “{place}”', { place: String(data.place) || t('Untitled') })} say={t('It is where they put it.')} onMine={() => api('POST', `/api/pages/${pageId}/move`, data.to, { direct: true })} />;
    case 'trash': return <TrashReview review={review} />;
    case 'refused': return data.what === 'file' ? <RefusedFile review={review} /> : <RefusedReview review={review} />;
    case 'merged': return <MergedReview review={review} />;
  }
}

function TrashReview({ review }: { review: Review }) {
  const [busy, answer] = useAnswer();
  return (
    <>
      <p>{t('{who} changed it, or a page inside it, after you last saw it. It is still there.', { who: (review.data.by as string | null) ?? t('Someone') })}</p>
      <div className="row">
        <a className="button" {...linkTo(`/page/${review.pageId}`)}>{t('Open it')}</a>
        <button type="button" className="button" disabled={busy} onClick={() => answer(() => done(review))}>{t('Keep it')}</button>
        <button type="button" className="button danger" disabled={busy} onClick={() => answer(async () => { await api('DELETE', `/api/pages/${review.pageId}`, undefined, { direct: true }); await done(review); notify(t('Moved to the trash')); })}>{t('Delete it')}</button>
      </div>
    </>
  );
}

/** Whether it takes a decision. The rest is only there to read. */
export const isQuestion = (review: Review) => review.kind !== 'merged';

/** All of them at once, for someone who knows that one side is right. */
async function answerAll(reviews: Review[], mine: boolean): Promise<void> {
  for (const review of reviews) {
    const { data, pageId } = review;
    if (review.kind === 'refused' || review.level !== 'edit' || review.trashed) continue;
    if (mine) {
      if (review.kind === 'text') {
        const clash = data.clash as Clash;
        await changePage(pageId, (blocks) => (clash.kind === 'i-deleted' ? replaceBlock(blocks, clash.id, []) : findBlock(blocks, clash.id) ? replaceBlock(blocks, clash.id, [{ ...clash.mine!, children: findBlock(blocks, clash.id)!.children }]) : insertAfter(blocks, clash.after, clash.mine!)));
      } else if (review.kind === 'cell') await api('PATCH', `/api/rows/${pageId}`, { values: { [(data.column as Column).id]: data.mine } }, { direct: true });
      else if (review.kind === 'title') await api('PATCH', `/api/pages/${pageId}`, { [data.field as string]: data.mine }, { direct: true });
      else if (review.kind === 'move') await api('POST', `/api/pages/${pageId}/move`, data.to, { direct: true });
      else if (review.kind === 'trash') await api('DELETE', `/api/pages/${pageId}`, undefined, { direct: true });
    }
    await api('POST', `/api/reviews/${review.id}/done`, { changed: mine }, { direct: true });
  }
  await loadReviews();
  notify(mine ? t('Everything is as you wrote it') : t('Everything stays as it is'));
}

export function Reviews() {
  const { reviews } = useOffline();
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState<'mine' | 'theirs' | null>(null);
  useEffect(() => { void loadReviews(); document.title = t('Changes to look at'); }, []);
  const questions = reviews.filter(isQuestion);
  // The next one opens by itself after an answer.
  const shown = open === '' || reviews.some((review) => review.id === open) ? open : questions[0]?.id;
  const pages = [...new Set(reviews.map((review) => review.pageId))];
  const sortable = questions.filter((review) => review.kind !== 'refused');
  return (
    <main className="panel reviews">
      <h1>{t('Changes to look at')}</h1>
      <p className="hint">{reviews.length === 0 ? t('Nothing here. When you work offline and someone else changes the same thing, you decide here what the page says.') : t('You worked offline, and others changed the same pages meanwhile. Whatever fits together was put together. Until you answer the rest, the pages show what the others wrote. Nothing you wrote is lost, and there is no hurry.')}</p>
      {sortable.length > 1 && <div className="row"><button type="button" className="button" onClick={() => setAll('theirs')}>{t('Keep theirs for all {count}', { count: sortable.length })}</button><button type="button" className="button" onClick={() => setAll('mine')}>{t('Take mine for all {count}', { count: sortable.length })}</button></div>}
      {pages.map((pageId) => {
        const list = reviews.filter((review) => review.pageId === pageId).sort((a, b) => Number(isQuestion(b)) - Number(isQuestion(a)));
        const { title, icon, data, level, trashed } = list[0];
        const name = title ?? (data.title as string | undefined) ?? '';
        return (
          <section key={pageId}>
            <h2><PageGlyph icon={icon ?? ''} /> {level && !trashed ? <a {...linkTo(`/page/${pageId}`)}>{name || t('Untitled')}</a> : name || t('Untitled')}</h2>
            {list.map((review) => (
              <article key={review.id} data-question={isQuestion(review) || undefined}>
                <button type="button" className="what" aria-expanded={shown === review.id} onClick={() => setOpen(shown === review.id ? '' : review.id)}><b>{sayWhat(review)}</b><small>{formatDate(review.createdAt)}</small></button>
                {shown === review.id && <div className="answer"><Suspense fallback={<p className="hint">{t('Getting the page…')}</p>}><Answer review={review} /></Suspense></div>}
              </article>
            ))}
          </section>
        );
      })}
      {all && <Confirm title={all === 'mine' ? t('Take yours everywhere?') : t('Keep theirs everywhere?')} action={all === 'mine' ? t('Take mine') : t('Keep theirs')} danger={all === 'mine'} onClose={() => setAll(null)} onConfirm={() => answerAll(sortable, all === 'mine')}>
        {all === 'mine' ? t('What others wrote in these places is replaced. It stays in the history of each page.') : t('What you wrote in these places is left out. It stays in the history of each page, marked as written offline.')}
      </Confirm>}
    </main>
  );
}
