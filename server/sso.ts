// Signing in with an account from elsewhere, over OpenID Connect with an authorization code and PKCE.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { address } from './address.ts';
import { stayInside } from './demo/inside.ts';
import { HttpError, type Context } from './http.ts';
import { newToken } from './passwords.ts';

export type Provider = { id: string; name: string; authorizeUrl: string; tokenUrl: string; issuers: string[]; clientId: string; clientSecret: string };

/** The ones that are set up. */
export const providers = new Map<string, Provider>();
type Client = Pick<Provider, 'clientId' | 'clientSecret'>;
// https://developers.google.com/identity/openid-connect/openid-connect
export const google: Provider = {
  id: 'google', name: 'Google', clientId: '', clientSecret: '',
  authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token', issuers: ['https://accounts.google.com', 'accounts.google.com'],
};
/** Turns signing in with Google on, off, or over to another client. */
export function setGoogle(client: Client | null): void {
  if (client) providers.set('google', Object.assign(google, client));
  else providers.delete('google');
}

/** Who someone is at the provider. `subject` never changes and is never given to someone else, unlike an email address. */
export type Profile = { subject: string; email: string; emailVerified: boolean; name: string };
/** What the person was doing when they left for the provider. */
export type Purpose = { kind: 'sign-in'; returnTo: string } | { kind: 'join'; token: string } | { kind: 'connect'; userId: string };
type Flow = { provider: string; state: string; nonce: string; verifier: string; purpose: Purpose; expiresAt: number };

/** A reason that the web app explains in its own words. Nothing from the address bar is ever shown. */
export class SignInProblem extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const MINUTES = 10;
const MAX_FLOWS = 5000;
const TIMEOUT_MS = 10_000;
const cookieName = () => (address.secure ? '__Host-noteit-sso' : 'noteit-sso');
/** Kept in memory: NotedEh runs as a single process, and after a restart people can just start again. */
const flows = new Map<string, Flow>();

const redirectUri = (provider: Provider) => `${address.url}/api/sso/${provider.id}/callback`;
const same = (a: string, b: string) => { const [x, y] = [a, b].map((value) => createHash('sha256').update(value).digest()); return timingSafeEqual(x, y); };
// Lax, because the way back from the provider is a normal visit that starts on another site.
const setFlowCookie = (res: ServerResponse, value: string, maxAge: number) => res.appendHeader('set-cookie', `${cookieName()}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${address.secure ? '; Secure' : ''}`);
const flowCookie = (req: IncomingMessage) => (req.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${cookieName()}=`))?.slice(cookieName().length + 1);

export const googleRedirect = () => redirectUri(google);

/** Asks Google to trade a made-up code. It looks at the client first, so what it complains about tells whether it knows this one. */
export async function checkClient({ clientId, clientSecret }: Client): Promise<'known' | 'refused' | 'unsure'> {
  stayInside();
  try {
    const response = await fetch(google.tokenUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: 'check', client_id: clientId, client_secret: clientSecret, redirect_uri: googleRedirect() }),
    });
    const { error } = await response.json() as { error?: unknown };
    return error === 'invalid_client' ? 'refused' : error === 'invalid_grant' ? 'known' : 'unsure';
  } catch { return 'unsure'; }
}

export function findProvider(id: string): Provider {
  const provider = providers.get(id);
  if (!provider) throw new HttpError(404, 'That way to sign in is not set up here.');
  return provider;
}

/** Remembers what this browser is about to do, and gives the address to send it to. */
export function beginSignIn(res: ServerResponse, provider: Provider, purpose: Purpose): string {
  const now = Date.now();
  for (const [key, flow] of flows) if (flow.expiresAt < now) flows.delete(key);
  // The oldest goes first, so a flood cannot use up the memory.
  if (flows.size >= MAX_FLOWS) flows.delete(flows.keys().next().value!);
  const id = newToken();
  const flow: Flow = { provider: provider.id, state: newToken(), nonce: newToken(), verifier: newToken(), purpose, expiresAt: now + MINUTES * 60_000 };
  flows.set(id, flow);
  setFlowCookie(res, id, MINUTES * 60);
  const url = new URL(provider.authorizeUrl);
  url.search = new URLSearchParams({
    client_id: provider.clientId, redirect_uri: redirectUri(provider), response_type: 'code', scope: 'openid email profile', prompt: 'select_account',
    state: flow.state, nonce: flow.nonce, code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'), code_challenge_method: 'S256',
  }).toString();
  return url.href;
}

/** What this browser was doing. Works once: a second visit with the same answer finds nothing. */
export function takeFlow(ctx: Context, provider: Provider): Flow {
  const id = flowCookie(ctx.req);
  const flow = id === undefined ? undefined : flows.get(id);
  if (id !== undefined) {
    flows.delete(id);
    setFlowCookie(ctx.res, '', 0);
  }
  if (!flow || flow.expiresAt < Date.now() || flow.provider !== provider.id) throw new SignInProblem('expired');
  return flow;
}

/** Turns the provider's answer into who signed in there. */
export async function finishSignIn(ctx: Context, provider: Provider, flow: Flow): Promise<Profile> {
  const query = ctx.url.searchParams;
  if (!same(query.get('state') ?? '', flow.state)) throw new SignInProblem('expired');
  if (query.get('error')) throw new SignInProblem(query.get('error') === 'access_denied' ? 'cancelled' : 'failed');
  const code = query.get('code');
  if (!code) throw new SignInProblem('failed');
  let answer: { id_token?: unknown };
  stayInside();
  try {
    const response = await fetch(provider.tokenUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: provider.clientId, client_secret: provider.clientSecret, redirect_uri: redirectUri(provider), code_verifier: flow.verifier }),
    });
    answer = await response.json() as typeof answer;
    // The provider names what is wrong, such as a mistyped secret. Only the log gets to see it.
    if (!response.ok) throw new Error(`it answered ${response.status} ${String((answer as { error?: unknown }).error ?? '').slice(0, 100)}`);
  } catch (error) {
    console.error(`Signing in with ${provider.name} failed:`, (error as Error).message);
    throw new SignInProblem('failed');
  }
  return readIdToken(answer.id_token, provider, flow.nonce);
}

/**
 * Reads who signed in from the ID token. It came straight from the provider over HTTPS in answer to our own secret,
 * which stands in for checking its signature (OpenID Connect Core, 3.1.3.7). Never use this on a token from a browser.
 */
export function readIdToken(token: unknown, provider: Pick<Provider, 'issuers' | 'clientId' | 'name'>, nonce: string): Profile {
  let claims: Record<string, unknown>;
  try { claims = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8')); } catch { claims = {}; }
  const wrong = typeof claims !== 'object' || claims === null ? 'content'
    : !provider.issuers.includes(claims.iss as string) ? 'issuer'
    : claims.aud !== provider.clientId ? 'audience'
    : typeof claims.exp !== 'number' || claims.exp * 1000 < Date.now() - 60_000 ? 'time (check the clock of this server)'
    : typeof claims.nonce !== 'string' || !same(claims.nonce, nonce) ? 'nonce'
    : typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255 ? 'subject' : '';
  if (wrong) {
    console.error(`${provider.name} sent an ID token with the wrong ${wrong}.`);
    throw new SignInProblem('failed');
  }
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  return {
    subject: claims.sub as string, email, emailVerified: email !== '' && claims.email_verified === true,
    name: (typeof claims.name === 'string' ? claims.name.replaceAll('\0', '').trim().slice(0, 100) : '') || email.split('@')[0],
  };
}
