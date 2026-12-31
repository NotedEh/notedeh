// Hands one message to a mail server, over SMTP (RFC 5321). Small on purpose: it only sends, to one person at a time, and
// only to plain addresses. Reading complicated addresses is where mail libraries keep going wrong.
import { connect as connectPlain, isIP, type Socket } from 'node:net';
import { connect as connectSecure } from 'node:tls';
import { domainToASCII } from 'node:url';
import { Problem, say, type Said, type Values } from '../../shared/i18n.ts';
import { stayInside } from '../demo/inside.ts';

export type MailServer = {
  host: string; port: number;
  /** `tls` from the start, `starttls` after saying hello, or `none` for a server that is close by. */
  security: 'tls' | 'starttls' | 'none';
  user: string; password: string; from: string;
};
/** `recipient` is about one person, and `later` too, but that can still work out. Everything else would go wrong for the next one as well. */
type About = 'server' | 'recipient' | 'later';
export class MailError extends Problem {
  readonly about: About;
  constructor(text: string, about: About = 'server', values?: Values) { super(text, values); this.about = about; }
}

const TIMEOUT_MS = 30_000;
const MAX_REPLY = 16 * 1024;

/** The address as mail servers take it, or null for one that is not plain. No quotes, comments or spaces, so that it cannot be read in two ways. */
export function plainAddress(value: string): string | null {
  const [, local, domain] = /^([a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64})@([^@\s]{1,253})$/i.exec(value) ?? [];
  const ascii = domain && domainToASCII(domain);
  return ascii && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(ascii) && !ascii.includes('..') ? `${local}@${ascii}` : null;
}

type Reply = { code: number; lines: string[] };
/** What the server said, without anything that could mess up a screen. */
const said = ({ code, lines }: Reply) => `${code} ${lines.join(' ')}`.replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 200);

class Conversation {
  private socket: Socket;
  private buffer = '';
  private failure: MailError | null = null;
  private wake: (() => void) | null = null;

  constructor(socket: Socket) { this.socket = socket; this.listen(); }

  private listen(): void {
    this.socket.on('data', (chunk: Buffer) => { this.buffer += chunk.toString('latin1'); if (this.buffer.length > MAX_REPLY) this.fail(new MailError('That does not answer like a mail server.')); else this.wake?.(); });
    this.socket.on('error', (error: NodeJS.ErrnoException) => this.fail(explain(error)));
    this.socket.on('close', () => this.fail(new MailError('The mail server hung up.')));
  }
  fail(error: MailError): void { this.failure ??= error; this.socket.destroy(); this.wake?.(); }

  /** An answer can have several lines. All but the last have a dash behind the number. */
  private take(): Reply | null {
    const lines: string[] = [];
    for (let at = 0; ;) {
      const end = this.buffer.indexOf('\n', at);
      if (end === -1) return null;
      const [, code, more, words] = /^(\d{3})(?:([ -])(.*))?\r?$/.exec(this.buffer.slice(at, end)) ?? [];
      if (!code) throw new MailError('That does not answer like a mail server.');
      lines.push((words ?? '').trim());
      at = end + 1;
      if (more !== '-') { this.buffer = this.buffer.slice(at); return { code: Number(code), lines }; }
    }
  }
  async reply(): Promise<Reply> {
    for (;;) {
      const found = this.take();
      if (found) return found;
      if (this.failure) throw this.failure;
      await new Promise<void>((resolve) => { this.wake = resolve; });
      this.wake = null;
    }
  }
  async say(line: string): Promise<Reply> {
    if (/[\r\n]/.test(line)) throw new MailError('That cannot be sent.');
    return this.send(`${line}\r\n`);
  }
  send(text: string): Promise<Reply> {
    if (!this.failure) this.socket.write(text);
    return this.reply();
  }
  /** Goes on encrypted. What was said before that is forgotten, because anyone on the way could have added to it. */
  async secure(host: string, ca?: string): Promise<void> {
    if (this.buffer) throw new MailError('The mail server said something before it was safe to.');
    this.socket.removeAllListeners('data').removeAllListeners('error').removeAllListeners('close');
    this.socket.on('error', () => {}); // the one around it says what is wrong
    this.socket = connectSecure({ socket: this.socket, ...names(host), ca });
    this.listen();
    await this.ready('secureConnect');
  }
  async ready(event: 'connect' | 'secureConnect'): Promise<void> {
    let open = false;
    this.socket.once(event, () => { open = true; this.wake?.(); });
    while (!open) {
      if (this.failure) throw this.failure;
      await new Promise<void>((resolve) => { this.wake = resolve; });
    }
  }
  end(): void { this.socket.removeAllListeners('close'); this.socket.end('QUIT\r\n'); this.socket.setTimeout(3000, () => this.socket.destroy()); }
}

/** An address made of numbers has no name to ask for, but its certificate is still checked. */
const names = (host: string) => (isIP(host) ? { host } : { host, servername: host });

function explain(error: NodeJS.ErrnoException): MailError {
  const { code = '' } = error;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new MailError('There is no mail server with that name.');
  if (/CERT|SELF_SIGNED|ISSUER|ALTNAME/.test(code)) return new MailError('The certificate of the mail server is not valid for that name, so it could be another server.');
  if (/^ERR_SSL|EPROTO/.test(code)) return new MailError('The mail server does not encrypt on this port in this way. Try the other kind of encryption.');
  return new MailError('The mail server cannot be reached at that address and port.');
}

/** `hello` is the name that NotedEh gives. `ca` is only there for tests. */
export async function sendMail(server: MailServer, to: string, message: string, hello: string, ca?: string): Promise<void> {
  stayInside();
  const [from, recipient] = [plainAddress(server.from), plainAddress(to)];
  if (!from) throw new MailError('The address of the sender is not a plain email address.');
  if (!recipient) throw new MailError('That is not a plain email address.', 'recipient');
  const { host, port, security } = server;
  const talk = new Conversation(security === 'tls' ? connectSecure({ ...names(host), port, ca }) : connectPlain({ host, port }));
  const timer = setTimeout(() => talk.fail(new MailError('The mail server takes too long to answer.')), TIMEOUT_MS);
  const need = (reply: Reply, code: number, problem: Said, about?: About) => { if (reply.code !== code) throw new MailError('{problem} It said: {answer}', about, { problem, answer: said(reply) }); return reply; };
  try {
    await talk.ready(security === 'tls' ? 'secureConnect' : 'connect');
    need(await talk.reply(), 220, { text: say('The mail server does not take mail right now.') });
    const name = /^[a-z0-9.-]+$/i.test(hello) && !isIP(hello) ? hello : 'localhost';
    const greet = async () => need(await talk.say(`EHLO ${name}`), 250, { text: say('The mail server did not answer the greeting.') }).lines.map((line) => line.toUpperCase());
    let offers = await greet();
    if (security === 'starttls') {
      if (!offers.includes('STARTTLS')) throw new MailError('The mail server does not offer STARTTLS on this port. Nothing was sent.');
      need(await talk.say('STARTTLS'), 220, { text: say('The mail server did not start encryption.') });
      await talk.secure(host, ca);
      offers = await greet();
    }
    if (server.user) {
      if (security === 'none') throw new MailError('A password is only sent over an encrypted connection.');
      const ways = offers.find((line) => line.startsWith('AUTH '))?.split(/\s+/) ?? [];
      const base64 = (words: string) => Buffer.from(words, 'utf8').toString('base64');
      const refused = { text: say('The mail server does not accept this user name and password.') };
      if (ways.includes('PLAIN')) need(await talk.say(`AUTH PLAIN ${base64(`\0${server.user}\0${server.password}`)}`), 235, refused);
      else if (ways.includes('LOGIN')) {
        need(await talk.say('AUTH LOGIN'), 334, refused);
        need(await talk.say(base64(server.user)), 334, refused);
        need(await talk.say(base64(server.password)), 235, refused);
      } else throw new MailError('The mail server does not take a user name and password here.');
    }
    need(await talk.say(`MAIL FROM:<${from}>`), 250, { text: say('The mail server does not send mail from {address}.'), values: { address: from } });
    const taken = await talk.say(`RCPT TO:<${recipient}>`);
    // 4xx means "try again later".
    if (taken.code !== 250 && taken.code !== 251) need(taken, 250, { text: say('The mail server does not send mail to {address}.'), values: { address: recipient } }, taken.code >= 500 ? 'recipient' : 'later');
    need(await talk.say('DATA'), 354, { text: say('The mail server did not take the message.') });
    // A line with only a dot ends the message, so one in the message gets another in front of it.
    need(await talk.send(`${message.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..').replace(/(?:\r\n)*$/, '')}\r\n.\r\n`), 250, { text: say('The mail server did not take the message.') });
  } catch (error) {
    talk.fail(new MailError('Stopped.'));
    throw error;
  } finally { clearTimeout(timer); }
  talk.end();
}
