// Private messages through a bot in the team's own Slack or Discord. NotedEh only calls these two, at fixed addresses.
import { Problem, type Speaker, type Values } from '../../shared/i18n.ts';
import type { Chat } from '../../shared/news.ts';
import { stayInside } from '../demo/inside.ts';

/** `server`: nobody gets anything right now. `recipient`: this person cannot be reached. `later`: only this message went wrong. */
export class ChatError extends Problem {
  readonly about: 'server' | 'recipient' | 'later';
  constructor(text: string, about: 'server' | 'recipient' | 'later' = 'server', values?: Values) { super(text, values); this.about = about; }
}

/** `id` tells one bot from another. What people connected only works with that one. */
export type Bot = { id: string; name: string };
export type Line = { title: string; words: string; quote: string; link: { label: string; url: string } };
type Service = {
  /** Asks the service whose token this is, and whether it can do what is needed. */
  check: (token: string) => Promise<Bot>;
  /** The private conversation with someone, by what they typed. */
  find: (token: string, who: string) => Promise<{ channel: string; label: string }>;
  send: (token: string, channel: string, lines: Line[], speak: Speaker) => Promise<void>;
};

const TIMEOUT_MS = 10_000;
const MAX_REPLY = 2 * 1024 * 1024;
/** Only there so that tests can put a stand-in here. */
export const addresses: Record<Chat, string> = { slack: 'https://slack.com/api', discord: 'https://discord.com/api/v10' };

type Answer = { status: number; headers: Headers; body: any };
async function ask(service: Chat, name: string, path: string, init: RequestInit): Promise<Answer> {
  stayInside();
  try {
    const response = await fetch(`${addresses[service]}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const words = await response.text();
    return { status: response.status, headers: response.headers, body: words.length > MAX_REPLY ? null : JSON.parse(words) };
  } catch (error) {
    if (error instanceof SyntaxError) throw new ChatError('{service} gave an answer that makes no sense. Try again later.', 'server', { service: name });
    throw new ChatError('{service} cannot be reached from this server.', 'server', { service: name });
  }
}

// --- Slack ---

/** What the app in Slack has to be allowed to do. */
const SCOPES = ['chat:write', 'users:read', 'users:read.email'];
const SLACK_TOKEN = ['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired'];
const SLACK_GONE = ['channel_not_found', 'user_not_found', 'users_not_found', 'is_archived', 'cannot_dm_bot', 'user_disabled'];

// https://docs.slack.dev/apis/web-api/
async function slackCall(token: string, method: string, fields: Record<string, string>): Promise<Answer> {
  const answer = await ask('slack', 'Slack', `/${method}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: new URLSearchParams(fields) });
  if (answer.status === 200 && answer.body?.ok === true) return answer;
  const code = typeof answer.body?.error === 'string' && /^[a-z_]{1,60}$/.test(answer.body.error) ? answer.body.error as string : `status ${answer.status}`;
  if (SLACK_TOKEN.includes(code)) throw new ChatError('Slack does not accept this token. Copy the “Bot User OAuth Token” again.');
  if (code === 'missing_scope') throw new ChatError('The app in Slack may not do enough. It needs {scopes}. Add them and install it again.', 'server', { scopes: SCOPES.join(', ') });
  if (SLACK_GONE.includes(code)) throw new ChatError('{service} cannot reach this person ({code}).', 'recipient', { service: 'Slack', code });
  if (code === 'ratelimited' || code === 'rate_limited' || answer.status >= 429) throw new ChatError('{service} takes no messages right now ({code}).', 'server', { service: 'Slack', code });
  throw new ChatError('{service} did not take the message ({code}).', 'later', { service: 'Slack', code });
}
/** These three characters are all that has a meaning everywhere in a message: links, mentions and calls to a whole channel. */
const slackText = (words: string) => words.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const slack: Service = {
  async check(token) {
    if (!token.startsWith('xoxb-')) throw new ChatError('That is not the token of a bot. It starts with “xoxb-”.');
    const { body, headers } = await slackCall(token, 'auth.test', {});
    const given = (headers.get('x-oauth-scopes') ?? '').split(',').map((one) => one.trim());
    const missing = SCOPES.filter((one) => !given.includes(one));
    if (missing.length > 0) throw new ChatError('The app in Slack is missing {scopes}. Add this under “OAuth & Permissions” and install it again.', 'server', { scopes: missing.join(', ') });
    return { id: `${body.team_id}:${body.user_id}`, name: String(body.team ?? 'Slack').slice(0, 100) };
  },
  async find(token, who) {
    const { body } = await slackCall(token, 'users.lookupByEmail', { email: who }).catch((error) => {
      if (error instanceof ChatError && error.about === 'recipient') throw new ChatError('Nobody in Slack has that email address.', 'recipient');
      throw error;
    });
    if (typeof body.user?.id !== 'string' || body.user.is_bot || body.user.deleted) throw new ChatError('Nobody in Slack has that email address.', 'recipient');
    return { channel: body.user.id, label: who };
  },
  async send(token, channel, lines) {
    const parts = lines.map(({ title, words, quote, link }) => [
      `*${slackText(title)}*`, slackText(words), quote && slackText(quote).split('\n').map((line) => `> ${line}`).join('\n'), `<${encodeURI(link.url)}|${slackText(link.label)}>`,
    ].filter(Boolean).join('\n'));
    await slackCall(token, 'chat.postMessage', { channel, text: parts.join('\n\n'), unfurl_links: 'false', unfurl_media: 'false' });
  },
};

// --- Discord ---

const MAX_SERVERS = 10;
const MAX_MESSAGE = 2000;
/** People who left the server, blocked the bot or take no messages from its members. */
const DISCORD_GONE = [10003, 10013, 50007, 50278];

// https://docs.discord.com/developers/reference
async function discordCall(token: string, method: 'GET' | 'POST', path: string, json?: object): Promise<any> {
  const { status, body } = await ask('discord', 'Discord', path, {
    method, headers: { authorization: `Bot ${token}`, 'user-agent': 'DiscordBot (https://discord.com, 1.0)', ...(json && { 'content-type': 'application/json' }) }, body: json && JSON.stringify(json),
  });
  if (status === 200 || status === 201) return body;
  const code = Number.isInteger(body?.code) ? body.code as number : 0;
  if (status === 401) throw new ChatError('Discord does not accept this token. Reset it in the Developer Portal, under “Bot”, and copy the new one.');
  if (DISCORD_GONE.includes(code)) throw new ChatError('{service} cannot reach this person ({code}).', 'recipient', { service: 'Discord', code: String(code) });
  if (status === 429 || status >= 500 || code === 40003) throw new ChatError('{service} takes no messages right now ({code}).', 'server', { service: 'Discord', code: String(code || status) });
  throw new ChatError('{service} did not take the message ({code}).', 'later', { service: 'Discord', code: String(code || status) });
}
/** In front of anything that Discord could take for formatting, a mention or a link. */
const discordText = (words: string) => words.replace(/[\\`*_{}[\]()#+\-.!|~<>@:]/g, '\\$&');

const discord: Service = {
  async check(token) {
    if (!/^[\w.-]{50,200}$/.test(token)) throw new ChatError('That is not the token of a bot. Copy it from the Developer Portal, under “Bot”.');
    const me = await discordCall(token, 'GET', '/users/@me');
    if (!me?.bot || !/^\d{5,25}$/.test(me.id)) throw new ChatError('That is not the token of a bot. Copy it from the Developer Portal, under “Bot”.');
    return { id: me.id, name: String(me.username).slice(0, 100) };
  },
  async find(token, who) {
    const name = who.replace(/^@/, '').toLowerCase();
    const servers = await discordCall(token, 'GET', `/users/@me/guilds?limit=${MAX_SERVERS}`) as { id: string }[];
    if (servers.length === 0) throw new ChatError('The bot is not in any Discord server yet. An admin has to invite it first.', 'recipient');
    for (const { id } of servers) {
      const found = await discordCall(token, 'GET', `/guilds/${encodeURIComponent(id)}/members/search?limit=100&query=${encodeURIComponent(name)}`) as { user?: { id: string; username: string; bot?: boolean } }[];
      const user = found.find((one) => one.user?.username.toLowerCase() === name && !one.user.bot)?.user;
      if (!user) continue;
      const { id: channel } = await discordCall(token, 'POST', '/users/@me/channels', { recipient_id: user.id });
      if (!/^\d{5,25}$/.test(channel)) break;
      return { channel, label: user.username };
    }
    throw new ChatError('Nobody in your Discord server has that user name.', 'recipient');
  },
  async send(token, channel, lines, speak) {
    let content = '';
    for (const [at, { title, words, quote, link }] of lines.entries()) {
      const part = [`**${discordText(title)}**`, discordText(words), quote && discordText(quote).split('\n').map((line) => `> ${line}`).join('\n'), `[${link.label}](<${encodeURI(link.url)}>)`].filter(Boolean).join('\n');
      const left = lines.length - at;
      // Room for the line below, unless this is the last one.
      if (content.length + part.length + 2 > MAX_MESSAGE - (left > 1 ? 100 : 0)) { content += `\n\n${speak.tn(left, '1 more in your inbox', '{count} more in your inbox')}`; break; }
      content += `${content && '\n\n'}${part}`;
    }
    // 4: no previews of links. Nobody is called by a message, whatever is in it.
    await discordCall(token, 'POST', `/channels/${encodeURIComponent(channel)}/messages`, { content, flags: 4, allowed_mentions: { parse: [] } });
  },
};

export const services: Record<Chat, Service> = { slack, discord };
