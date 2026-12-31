// Each person connects their own Slack or Discord. A code that is sent there shows that it is theirs.
import { randomInt } from 'node:crypto';
import type pg from 'pg';
import { CHATS, isChat, type Chat } from '../../shared/news.ts';
import { record } from '../activity.ts';
import { address } from '../address.ts';
import { HttpError, readJson, text, type Router } from '../http.ts';
import { speakerOf } from '../language.ts';
import { RateLimit } from '../ratelimit.ts';
import { settings, workspaceName, type ChatBot } from '../settings.ts';
import { ChatError, services } from './services.ts';

const MINUTES = 10;
const MAX_TRIES = 5;
/** Kept in memory: NotedEh runs as a single process, and after a restart people can just ask for another code. */
const waiting = new Map<string, { botId: string; channel: string; label: string; code: string; tries: number; until: number }>();
const asking = new RateLimit(5, MINUTES * 60_000);
/** So that nobody gets one code after another from someone who types their name. */
const reaching = new RateLimit(3, 60 * 60_000);

/** What someone sees about their own connections. */
export async function chatsOf(pool: pg.Pool, userId: string): Promise<{ service: Chat; name: string; label: string | null; failed: boolean }[]> {
  const { rows } = await pool.query<{ service: Chat; label: string; failed: boolean }>('SELECT service, label, failed_at IS NOT NULL AS failed FROM chats WHERE user_id = $1', [userId]);
  return (Object.keys(CHATS) as Chat[]).filter((service) => settings.chats[service]).map((service) => {
    const mine = rows.find((row) => row.service === service);
    return { service, name: settings.chats[service]!.name, label: mine?.label ?? null, failed: mine?.failed ?? false };
  });
}

function find(service: string): { service: Chat; bot: ChatBot } {
  const bot = isChat(service) ? settings.chats[service] : undefined;
  if (!isChat(service) || !bot) throw new HttpError(404, 'That is not set up here.');
  return { service, bot };
}

export function addChatRoutes(router: Router, pool: pg.Pool): void {
  /** Sends a code to whoever has this name there. */
  router.add('POST', '/api/me/chats/:service', 'member', async (ctx) => {
    const { service, bot } = find(ctx.params.service);
    const who = text((await readJson(ctx)).who, service === 'slack' ? 'Email address' : 'User name', { min: 1, max: 254 });
    asking.take(ctx.user!.id);
    const speak = speakerOf(ctx.user!);
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    try {
      const { channel, label } = await services[service].find(bot.token, who);
      reaching.take(`${service} ${channel}`);
      await services[service].send(bot.token, channel, [{
        title: speak.t('Your code is {code}', { code }), words: speak.t('{name} wants to get news from {workspace} on NotedEh here. If that is not you, do nothing.', { name: ctx.user!.name, workspace: await workspaceName(pool) }), quote: '', link: { label: speak.t('Open NotedEh'), url: `${address.url}/settings` },
      }], speak);
      const now = Date.now();
      for (const [key, one] of waiting) if (one.until < now) waiting.delete(key);
      waiting.set(`${ctx.user!.id} ${service}`, { botId: bot.id, channel, label, code, tries: 0, until: now + MINUTES * 60_000 });
    } catch (error) {
      if (!(error instanceof ChatError)) throw error;
      throw new HttpError(400, error.about !== 'recipient' || !/reach/.test(error.message) ? error.said.text : service === 'discord' ? 'Discord does not let NotedEh write to that person. Allow direct messages from members of the server, and try again.' : 'Slack does not let NotedEh write to that person.', { values: error.said.values });
    }
  });

  router.add('POST', '/api/me/chats/:service/code', 'member', async (ctx) => {
    const { service, bot } = find(ctx.params.service);
    const code = text((await readJson(ctx)).code, 'Code', { min: 1, max: 20 }).replace(/\s/g, '');
    const key = `${ctx.user!.id} ${service}`;
    const one = waiting.get(key);
    if (!one || one.until < Date.now() || one.botId !== bot.id || one.tries >= MAX_TRIES) throw new HttpError(400, 'That code does not count any more. Ask for another one.');
    one.tries++;
    if (code !== one.code) throw new HttpError(400, 'That is not the code. Look at the last message from NotedEh.');
    asking.clear(ctx.user!.id);
    waiting.delete(key);
    await pool.query(
      `INSERT INTO chats (user_id, service, channel, label) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, service) DO UPDATE SET channel = excluded.channel, label = excluded.label, connected_at = now(), told_at = NULL, failed_at = NULL`,
      [ctx.user!.id, service, one.channel, one.label],
    );
    await record(pool, 'connected', { actor: ctx.user!.id, ip: ctx.ip, detail: { with: service } });
  });

  router.add('DELETE', '/api/me/chats/:service', 'member', async (ctx) => {
    waiting.delete(`${ctx.user!.id} ${ctx.params.service}`);
    const { rowCount } = await pool.query('DELETE FROM chats WHERE user_id = $1 AND service = $2', [ctx.user!.id, ctx.params.service]);
    if (rowCount) await record(pool, 'disconnected', { actor: ctx.user!.id, detail: { with: ctx.params.service } });
  });
}
