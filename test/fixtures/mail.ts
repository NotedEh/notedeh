// A mail server that keeps what it gets, and that can be told to misbehave.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createServer as createSecure, TLSSocket } from 'node:tls';

const folder = mkdtempSync(path.join(os.tmpdir(), 'noteit-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', path.join(folder, 'key.pem'), '-out', path.join(folder, 'cert.pem')], { stdio: 'ignore' });
export const cert = readFileSync(path.join(folder, 'cert.pem'), 'utf8');
const key = readFileSync(path.join(folder, 'key.pem'), 'utf8');
rmSync(folder, { recursive: true });

export type Mail = { from: string; to: string; login: string | null; secure: boolean; raw: string; subject: string; text: string; html: string };
type Rules = { offers?: string[]; login?: string; tls?: boolean; /** The answer to a command, instead of the usual one. */ answer?: (line: string) => string | undefined; greeting?: string; /** Said together with the answer to STARTTLS, before anything is encrypted. */ early?: string };

const decoded = (words: string) => words.replace(/\r\n /g, '').replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_all, one: string) => Buffer.from(one, 'base64').toString('latin1'));
function read(raw: string): { subject: string; text: string; html: string } {
  const part = (type: string) => Buffer.from(new RegExp(`Content-Type: ${type}; charset=utf-8\\r\\nContent-Transfer-Encoding: base64\\r\\n\\r\\n([^-]*)`).exec(raw)?.[1] ?? '', 'base64').toString('utf8');
  return { subject: Buffer.from(decoded(/^Subject: ((?:.*)(?:\r\n .*)*)/m.exec(raw)?.[1] ?? ''), 'latin1').toString('utf8'), text: part('text/plain'), html: part('text/html') };
}

export async function mailServer(rules: Rules = {}, port = 0): Promise<{ port: number; mails: Mail[]; said: string[]; rules: Rules; close: () => Promise<void> }> {
  const mails: Mail[] = [];
  const said: string[] = [];
  const sockets = new Set<Socket>();
  const talk = (first: Socket) => {
    let socket = first;
    let buffer = '', from = '', to = '', login: string | null = null, inData = false, asked = 0;
    const answer = (line: string) => socket.write(`${line}\r\n`);
    const check = (given: string) => { if (given === rules.login) { login = given; answer('235 fine'); } else answer('535 5.7.8 wrong password'); };
    let user = '';
    const on = (line: string): void => {
      said.push(line);
      const special = rules.answer?.(line);
      if (special !== undefined) { answer(special); return; }
      const plain = () => Buffer.from(line, 'base64').toString('utf8');
      if (asked === 1) { user = plain(); asked = 2; answer('334 UGFzc3dvcmQ6'); return; }
      if (asked === 2) { asked = 0; check(`${user}:${plain()}`); return; }
      const command = line.toUpperCase();
      if (command.startsWith('EHLO')) { const list = ['hello', ...(rules.offers ?? [])]; list.forEach((one, at) => answer(`250${at === list.length - 1 ? ' ' : '-'}${one}`)); }
      else if (command === 'STARTTLS') {
        socket.write(`220 go\r\n${rules.early ?? ''}`);
        socket.removeAllListeners('data');
        socket = new TLSSocket(socket, { isServer: true, key, cert });
        listen();
      } else if (command.startsWith('AUTH PLAIN ')) check(Buffer.from(line.slice(11), 'base64').toString('utf8').split('\0').slice(1).join(':'));
      else if (command === 'AUTH LOGIN') { asked = 1; answer('334 VXNlcm5hbWU6'); }
      else if (command.startsWith('MAIL FROM:')) { from = line.slice(10); answer('250 ok'); }
      else if (command.startsWith('RCPT TO:')) { to = line.slice(8); answer('250 ok'); }
      else if (command === 'DATA') { inData = true; answer('354 go on'); }
      else if (command === 'QUIT') { answer('221 bye'); socket.end(); }
      else answer('500 what');
    };
    const listen = () => {
      socket.on('error', () => {});
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('latin1');
        for (;;) {
          const end = buffer.indexOf(inData ? '\r\n.\r\n' : '\r\n');
          if (end === -1) return;
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + (inData ? 5 : 2));
          if (inData) { inData = false; mails.push({ from, to, login, secure: socket instanceof TLSSocket, raw: line, ...read(line) }); answer('250 taken'); } else on(line);
        }
      });
    };
    sockets.add(first);
    listen();
    answer(rules.greeting ?? '220 test server');
  };
  const server: Server = rules.tls ? createSecure({ key, cert }, talk) : createServer(talk);
  await new Promise<void>((resolve) => { server.listen(port, resolve); });
  return { port: (server.address() as AddressInfo).port, mails, said, rules, close: () => new Promise((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }) };
}
