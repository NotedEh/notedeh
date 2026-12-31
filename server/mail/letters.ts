// The emails that NotedEh sends.
import { explain, headline, placeOf, type Notice, type NoticeDetail, type PageNews } from '../../shared/news.ts';
import { type Speaker } from '../../shared/i18n.ts';
import { address } from '../address.ts';
import type { User } from '../http.ts';
import { speakerOf } from '../language.ts';
import { writeMessage, type Letter } from './message.ts';
import { sendMail, type MailServer } from './smtp.ts';

export type Item = { kind: PageNews | Notice; actor: string | null; pageId: string | null; pageTitle: string | null; quote: string; detail: NoticeDetail };

/** Whoever gets an email, and in which language. */
export type Reader = Pick<User, 'email' | 'language'>;

const send = (server: MailServer, to: Reader, workspace: string, letter: Omit<Letter, 'foot' | 'language'>) => {
  const { t, language } = speakerOf(to);
  const foot = { words: t('{workspace} on NotedEh. Choose what you get', { workspace }), url: `${address.url}/settings` };
  return sendMail(server, to.email, writeMessage({ name: workspace, address: server.from }, to.email, { ...letter, foot, language }), new URL(address.url).hostname);
};

export function sendTest(server: MailServer, to: Reader, workspace: string): Promise<void> {
  const { t } = speakerOf(to);
  const title = t('Email from NotedEh works');
  return send(server, to, workspace, { subject: title, parts: [{ title, words: t('From now on, people hear about what concerns them by email as well.'), quote: '', link: { label: t('Open NotedEh'), url: address.url } }] });
}

/** What is waiting for someone, for email as well as for Slack and Discord. */
export function newsLines(items: Item[], speak: Speaker, total = items.length): Letter['parts'] {
  const { t, tn } = speak;
  return [
    ...items.map((item) => ({ title: headline(item, speak), words: explain(item.kind, item.detail, speak), quote: item.quote, link: { label: item.pageId ? t('Open the page') : t('Open NotedEh'), url: `${address.url}${placeOf(item)}` } })),
    ...(total > items.length ? [{ title: tn(total - items.length, '1 more in your inbox', '{count} more in your inbox'), words: '', quote: '', link: { label: t('Open the inbox'), url: `${address.url}/inbox` } }] : []),
  ];
}

/** Everything that is waiting for someone, in one email. */
export function sendNewsMail(server: MailServer, to: Reader, workspace: string, items: Item[], total = items.length): Promise<void> {
  const speak = speakerOf(to);
  const first = headline(items[0], speak);
  return send(server, to, workspace, { subject: total === 1 ? first : speak.tn(total - 1, '{first}, and 1 more', '{first}, and {count} more', { first }), parts: newsLines(items, speak, total) });
}
