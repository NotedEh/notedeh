// The few pages of the demo that are not NotedEh itself: where it starts, where it ends, and what is kept about visitors.
import type { Speaker } from '../../shared/i18n.ts';
import type { Limits } from './copies.ts';

const escape = (words: string) => words.replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);
const STYLE = `:root{color-scheme:light dark;--paper:#fff;--side:#f3f5f4;--ink:#1d2624;--soft:#5b6866;--line:#dfe4e2;--accent:#1f5c56;--on:#fff;--warn:#fbf0d6}
@media(prefers-color-scheme:dark){:root{--paper:#161b1a;--side:#1c2221;--ink:#e4eae8;--soft:#a3afac;--line:#323b39;--accent:#7cc4b8;--on:#10201d;--warn:#3b3320}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--side);color:var(--ink);font:16px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif}
main{width:100%;max-width:540px;padding:36px;background:var(--paper);border:1px solid var(--line);border-radius:14px}img{display:block;width:56px;height:56px}h1{margin:18px 0 8px;font-size:28px;line-height:1.2}h2{margin:22px 0 4px;font-size:17px}p{margin:0 0 14px}ul{margin:0 0 18px;padding-left:20px}li{margin:4px 0}
.note{padding:10px 14px;border-radius:8px;background:var(--warn)}button{font:inherit;font-weight:600;min-height:44px;padding:8px 20px;border:0;border-radius:8px;background:var(--accent);color:var(--on);cursor:pointer}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
small{display:block;margin-top:22px;color:var(--soft)}a{color:var(--accent)}@media(max-width:480px){main{padding:24px}}`;

function layout({ language, t }: Speaker, title: string, body: string, footer = true): string {
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><style>${STYLE}</style></head><body><main><img src="/favicon.svg" alt="">
<h1>${escape(title)}</h1>${body}${footer ? `<small><a href="/demo/privacy">${escape(t('What is kept about you'))}</a></small>` : ''}</main></body></html>`;
}
const para = (words: string, className = '') => `<p${className && ` class="${className}"`}>${escape(words)}</p>`;
const button = (action: string, words: string) => `<form method="post" action="${action}"><button>${escape(words)}</button></form>`;

/** How long a copy lasts, in one sentence. */
function lasts({ t, tn }: Speaker, { hours, idleMinutes }: Limits): string {
  if (hours > 0 && idleMinutes > 0) return t('It is deleted after {hours}, or when nobody used it for {minutes}.', { hours: tn(hours, '{count} hour', '{count} hours'), minutes: tn(idleMinutes, '{count} minute', '{count} minutes') });
  if (hours > 0) return t('It is deleted after {hours}.', { hours: tn(hours, '{count} hour', '{count} hours') });
  if (idleMinutes > 0) return t('It is deleted when nobody used it for {minutes}.', { minutes: tn(idleMinutes, '{count} minute', '{count} minutes') });
  return t('It is deleted when the demo restarts, for example for a new version.');
}

export type Trouble = 'full' | 'enough' | 'closed' | 'failed';
export function startPage(speaker: Speaker, limits: Limits, { trouble, ended = false }: { trouble?: Trouble; ended?: boolean } = {}): string {
  const { t } = speaker;
  const what = trouble && {
    full: t('All demos are in use right now. Try again in a few minutes.'), enough: t('There were many demos from your internet address. End one that is open, or try again later.'),
    closed: t('The demo is closed right now. Come back later.'), failed: t('The demo could not start. Try again in a moment.'),
  }[trouble];
  return layout(speaker, ended ? t('This demo has ended') : t('Try NotedEh'), [
    ended ? para(t('Everything in it is deleted. You can start a new one, which is like the first one was.')) : para(t('NotedEh is a workspace for small teams that runs on your own server. Here you can try it without an account.')),
    para(t('You get the workspace of an invented company that builds canoes, only for you. Change whatever you like, and look at it as another person who works there.')),
    para(lasts(speaker, limits)),
    para(t('Do not enter anything real in it, such as passwords or private notes.'), 'note'),
    ...(what ? [`<p role="alert"><strong>${escape(what)}</strong></p>`] : []),
    ...(trouble === 'closed' ? [] : [button('/demo/start', ended ? t('Start a new demo') : t('Start the demo'))]),
  ].join(''));
}

/** Someone got a link to the copy of another visitor. What is in there was not written by us, and they should know before they see it. */
export function joinPage(speaker: Speaker, token: string): string {
  const { t } = speaker;
  return layout(speaker, t('Join a demo of NotedEh'), [
    para(t('Someone shares their demo with you. You see and change the same pages at the same time.')),
    para(t('What is in it was written by that person, and not by the makers of NotedEh. Do not enter anything real in it, such as passwords or private notes.'), 'note'),
    button(`/demo/join/${escape(token)}`, t('Join the demo')),
  ].join(''));
}

export function privacyPage(speaker: Speaker, limits: Limits): string {
  const { t } = speaker;
  return layout(speaker, t('What is kept about you'), [
    para(t('What you write in the demo is only in your copy, and in that of nobody else. {lasts} There are no backups of it.', { lasts: lasts(speaker, limits) })),
    para(t('Two cookies keep you signed in to your copy. There are no others, and nothing counts or follows you.')),
    para(t('Your internet address is kept in memory while your demo runs, and for about an hour after you start one, so that nobody can start demos without end. The demo does not write it down.')),
    para(t('Some pages of the sample show things from other websites, such as a map. Your browser gets those from there.')),
    `<p><a href="/">${escape(t('Back'))}</a></p>`,
  ].join(''), false);
}
