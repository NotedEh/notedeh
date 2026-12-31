// Writes an email: plain text, and the same as simple HTML.
import { randomUUID } from 'node:crypto';

export type Letter = { subject: string; /** Each has a line of its own, words below it, and a place to go to. */ parts: { title: string; words: string; quote: string; link: { label: string; url: string } }[]; foot: { words: string; url: string }; /** Of the words, for programs that read emails aloud. */ language: string };

const clean = (words: string) => words.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim();
/** Headers only hold plain letters, so anything else is written in a code (RFC 2047), in pieces that end between letters. */
function encoded(words: string): string {
  if (/^[\w ,.:;!?'()/-]{1,60}$/.test(words)) return words;
  const pieces: string[] = [];
  let piece = '';
  for (const letter of words) {
    if (Buffer.byteLength(piece + letter) > 42) { pieces.push(piece); piece = ''; }
    piece += letter;
  }
  return [...pieces, piece].map((one) => `=?UTF-8?B?${Buffer.from(one).toString('base64')}?=`).join('\r\n ');
}
const html = (words: string) => words.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);
const base64 = (words: string) => Buffer.from(words, 'utf8').toString('base64').replace(/.{76}(?=.)/g, '$&\r\n');

export function writeMessage(from: { name: string; address: string }, to: string, { subject, parts, foot, language }: Letter): string {
  const plain = [
    ...parts.map(({ title, words, quote, link }) => [title, words, quote && quote.split('\n').map((line) => `> ${line}`).join('\n'), `${link.label}: ${link.url}`].filter(Boolean).join('\n')),
    `--\n${foot.words}: ${foot.url}`,
  ].join('\n\n');
  const page = `<!doctype html><html lang="${language}"><body style="margin:0;padding:24px;font:16px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;color:#1d2624;background:#fff"><div style="max-width:560px">${parts.map(({ title, words, quote, link }) => (
    `<div style="margin:0 0 28px"><p style="margin:0 0 6px;font-weight:600">${html(title)}</p>${words && `<p style="margin:0 0 6px">${html(words)}</p>`}${quote && `<blockquote style="margin:0 0 6px;padding:2px 0 2px 12px;border-left:3px solid #dfe4e2;color:#5b6866;white-space:pre-wrap">${html(quote)}</blockquote>`}<p style="margin:0"><a href="${html(link.url)}" style="color:#1f5c56">${html(link.label)}</a></p></div>`
  )).join('')}<p style="margin:0;padding-top:12px;border-top:1px solid #dfe4e2;font-size:13px;color:#5b6866">${html(foot.words)}: <a href="${html(foot.url)}" style="color:#5b6866">${html(foot.url)}</a></p></div></body></html>`;
  const edge = `=_${randomUUID()}`;
  const body = (type: string, words: string) => `--${edge}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64(words)}\r\n`;
  return [
    `From: ${encoded(clean(from.name).replace(/[,.:;!?'()/]/g, ' '))} <${from.address}>`, `To: <${to}>`, `Subject: ${encoded(clean(subject).slice(0, 200))}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${randomUUID()}@${from.address.split('@')[1]}>`,
    // So that nobody's holiday reply answers a program.
    'Auto-Submitted: auto-generated', 'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${edge}"`, '',
    `${body('text/plain', plain)}${body('text/html', page)}--${edge}--`,
  ].join('\r\n');
}
