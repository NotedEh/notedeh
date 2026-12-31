// What people are told about, in the inbox and outside the app.

import { say, type Speaker } from './i18n.ts';

export const PAGE_NEWS = {
  mention: say('Someone mentions me'), reply: say('Someone answers in a conversation I am in'), comment: say('Someone comments on a page I made'), assigned: say('Someone puts my name in a database'),
  'moved-in': say('Someone moves a page from Personal to the workspace'), merged: say('Someone puts what they wrote offline in place of my words'),
} as const;
/** Only admins hear about these. */
export const ADMIN_NEWS: PageNews[] = ['moved-in'];
/** Services that people can get private messages in. */
export const CHATS = { slack: 'Slack', discord: 'Discord' } as const;
export type Chat = keyof typeof CHATS;
export const isChat = (service: unknown): service is Chat => typeof service === 'string' && Object.hasOwn(CHATS, service);
/** The ways that news leaves the app. */
export type Way = 'email' | Chat;
export type PageNews = keyof typeof PAGE_NEWS;
/** About someone's Personal, or for admins about that of someone else, or about the account of someone from outside. */
export type Notice = 'personal-ending' | 'personal-kept' | 'personal-closed' | 'personal-asked' | 'personal-allowed' | 'personal-refused' | 'account-ending' | 'account-ended';
export type NoticeDetail = { until?: string; pages?: number; spaces?: number };
export const isPageNews = (kind: string): kind is PageNews => Object.hasOwn(PAGE_NEWS, kind);

type Told = { kind: PageNews | Notice; actor: string | null; pageTitle?: string | null; detail?: NoticeDetail };

/** One line that says what happened, in the language of the reader. */
export function headline({ kind, actor, pageTitle, detail = {} }: Told, { t, language }: Speaker): string {
  const who = actor ?? t('Someone');
  const page = pageTitle || t('Untitled');
  const until = detail.until ? new Date(detail.until).toLocaleDateString(language, { dateStyle: 'long' }) : '';
  switch (kind) {
    case 'mention': return t('{who} mentioned you on “{page}”', { who, page });
    case 'reply': return t('{who} replied on “{page}”', { who, page });
    case 'comment': return t('{who} commented on “{page}”', { who, page });
    case 'assigned': return t('{who} assigned you to “{page}”', { who, page });
    case 'moved-in': return t('{who} moved “{page}” from Personal to the workspace', { who, page });
    case 'merged': return t('{who} changed what you wrote on “{page}”', { who, page });
    case 'personal-ending': return until ? t('Personal is being turned off on {day}', { day: until }) : t('Personal is being turned off soon');
    case 'personal-kept': return t('Personal stays after all');
    case 'personal-closed': return t('Personal is turned off now');
    case 'personal-asked': return t('{who} asks to read their closed Personal space', { who });
    case 'personal-allowed': return until ? t('You can read your closed Personal space until {day}', { day: until }) : t('You can read your closed Personal space for a while');
    case 'personal-refused': return t('Your request to read your closed Personal space was refused');
    case 'account-ending': return t('The account of {who} ends on {day}', { who, day: until });
    case 'account-ended': return t('The account of {who} has ended', { who });
  }
}

/** What it means for the reader, where the headline does not say enough. */
export function explain(kind: PageNews | Notice, { pages = 0, spaces = 0 }: NoticeDetail, { t, tn }: Speaker): string {
  switch (kind) {
    case 'moved-in': return `${pages > 0 ? `${tn(pages, '1 page came along inside it.', '{count} pages came along inside it.')} ` : ''}${t('Only they and admins can open it until one of them shares it.')}`;
    case 'merged': return t('They had written something else in the same place while they were offline. What it said before is in the history of the page.');
    case 'personal-ending': return t('You still have something in it. Pages that are not encrypted move to My work on that day, and encrypted spaces are closed. Go through what is there before then.');
    case 'personal-kept': return t('The notice was taken back. Nothing in your Personal changed.');
    case 'personal-closed': return [pages > 0 && t('Your pages that were not encrypted are in My work now.'), spaces > 0 && t('Your encrypted spaces are closed. You can still move what is in them to My work, or delete them.')].filter(Boolean).join(' ');
    case 'personal-asked': return t('An admin can allow it for a while, or refuse. You do not get to see what is in it.');
    case 'personal-allowed': return t('It is for reading only.');
    case 'personal-refused': return t('You can still move what is in it to My work, or delete it.');
    case 'account-ending': return t('They are from outside the team. You can extend the account in the list of people. When it ends, it is turned off and nothing is lost.');
    case 'account-ended': return `${pages > 0 ? `${tn(pages, 'There is 1 page in their My work, which you can take over.', 'There are {count} pages in their My work, which you can take over.')} ` : ''}${t('It is turned off now. You can turn it on again in the list of people.')}`;
    default: return '';
  }
}
/** Where in the app someone goes from there. */
export const placeOf = (news: { kind: PageNews | Notice; pageId: string | null }): string => (news.pageId ? `/page/${news.pageId}` : news.kind === 'personal-asked' ? '/admin/personal' : news.kind === 'account-ending' || news.kind === 'account-ended' ? '/people' : '/settings');
