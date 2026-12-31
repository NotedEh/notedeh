// Slack and Discord, as far as NotedEh uses them.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export const SLACK = 'xoxb-1-good', DISCORD = `${'d'.repeat(60)}.good`;
type Sent = { service: 'slack' | 'discord'; channel: string; text: string; raw: any };

export async function chatServers(port = 0) {
  const sent: Sent[] = [];
  const asked: string[] = [];
  const state = {
    scopes: 'chat:write,users:read,users:read.email', team: 'T1',
    slackPeople: { 'bo@example.com': 'U-bo', 'cy@corp.example': 'U-cy' } as Record<string, string>,
    /** User names by server. */
    servers: { '900001': { bosun: '800009' }, '900002': { bo_the_first: '800001', bo: '800002' } } as Record<string, Record<string, string>>,
    /** What is said instead of taking a message. */
    slackError: null as string | null, discordError: null as [number, object] | null, garbage: false,
  };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url!, 'http://x');
    asked.push(`${req.method} ${req.url}`);
    const answer = (status: number, value: unknown, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(state.garbage ? '<html>' : JSON.stringify(value)); };
    const [, service, ...rest] = url.pathname.split('/');
    if (service === 'slack') {
      if (req.headers.authorization !== `Bearer ${SLACK}`) return answer(200, { ok: false, error: 'invalid_auth' });
      const form = Object.fromEntries(new URLSearchParams(body));
      if (rest[0] === 'auth.test') return answer(200, { ok: true, team: 'Tëam <1>', team_id: state.team, user_id: 'UBOT' }, { 'x-oauth-scopes': state.scopes });
      if (rest[0] === 'users.lookupByEmail') return answer(200, state.slackPeople[form.email] ? { ok: true, user: { id: state.slackPeople[form.email] } } : { ok: false, error: 'users_not_found' });
      if (rest[0] === 'chat.postMessage') {
        if (state.slackError) return answer(state.slackError === 'ratelimited' ? 429 : 200, { ok: false, error: state.slackError });
        sent.push({ service, channel: form.channel, text: form.text, raw: form });
        return answer(200, { ok: true });
      }
    } else if (service === 'discord') {
      if (req.headers.authorization !== `Bot ${DISCORD}` || !req.headers['user-agent']?.startsWith('DiscordBot (')) return answer(401, { code: 0 });
      const path = rest.join('/');
      if (path === 'users/@me') return answer(200, { id: '700001', username: 'notes-bot', bot: true });
      if (path === 'users/@me/guilds') return answer(200, Object.keys(state.servers).map((id) => ({ id })));
      if (rest[2] === 'members') return answer(200, Object.entries(state.servers[rest[1]]).filter(([name]) => name.startsWith(url.searchParams.get('query')!)).map(([username, id]) => ({ user: { id, username } })));
      if (path === 'users/@me/channels') return answer(200, { id: `1${JSON.parse(body).recipient_id}` });
      if (rest[0] === 'channels') {
        if (state.discordError) return answer(...state.discordError);
        const raw = JSON.parse(body);
        if (raw.content.length > 2000) return answer(400, { code: 50035 });
        sent.push({ service, channel: rest[1], text: raw.content, raw });
        return answer(200, {});
      }
    }
    answer(404, { ok: false, error: 'unknown_method' });
  });
  await new Promise<void>((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { sent, asked, state, addresses: { slack: `${at}/slack`, discord: `${at}/discord` }, close: () => { server.closeAllConnections(); server.close(); } };
}
