import path from 'node:path';
import { readBackupKey } from './backup-key.ts';

function integer(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number, got "${raw}"`);
  return value;
}

/** Both or neither: with only one, signing in would fail in a way that is hard to understand. */
function client(name: string): { clientId: string; clientSecret: string } | null {
  const [clientId, clientSecret] = [`${name}_CLIENT_ID`, `${name}_CLIENT_SECRET`].map((key) => process.env[key]?.trim() ?? '');
  if (!clientId !== !clientSecret) throw new Error(`Set both ${name}_CLIENT_ID and ${name}_CLIENT_SECRET, or neither.`);
  return clientId ? { clientId, clientSecret } : null;
}

export const config = {
  port: integer('PORT', 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://noteit:noteit@localhost:5432/noteit',
  /** Address people use to reach NotedEh. Controls secure cookies and the links printed in the logs. */
  publicUrl: (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  dataDir: path.resolve(process.env.DATA_DIR ?? 'data'),
  webDir: path.resolve(process.env.WEB_DIR ?? 'dist'),
  /** Where backups go. Best on another disk than the data itself. */
  backupDir: path.resolve(process.env.BACKUP_DIR ?? path.join(process.env.DATA_DIR ?? 'data', 'backups')),
  /** Hours between backups. 0 turns them off. */
  backupHours: integer('BACKUP_HOURS', 24),
  backupKeep: Math.max(1, integer('BACKUP_KEEP', 7)),
  /** Encrypts backups. Opening them takes the restore key, which the server never has. */
  backupKey: readBackupKey(process.env.BACKUP_KEY),
  /** How long the activity log goes back. */
  activityDays: Math.max(1, integer('ACTIVITY_DAYS', 90)),
  maxUploadBytes: integer('MAX_UPLOAD_MB', 50) * 1024 * 1024,
  maxImportBytes: integer('MAX_IMPORT_MB', 2000) * 1024 * 1024,
  /** Bookmarks fetch the title and picture of the page they link to. Set LINK_PREVIEWS=off to keep the server from contacting other sites. */
  linkPreviews: !/^(off|false|no|0)$/i.test(process.env.LINK_PREVIEWS ?? ''),
  /** What the session cookie is called. Browsers keep cookies by host and not by port, so two NotedEhs on one host without HTTPS need two names. */
  sessionName: /^[a-z][a-z0-9-]{0,40}$/.exec(process.env.SESSION_NAME ?? '')?.[0] ?? 'noteit',
  /** Set by the door of the demo (server/demo/door.ts) for each copy that it starts. Never set these by hand: they let people in without a password. */
  demo: process.env.DEMO_KEY ? { key: process.env.DEMO_KEY, id: process.env.DEMO_ID ?? '', until: process.env.DEMO_UNTIL || null, link: process.env.DEMO_LINK || null, socket: process.env.DEMO_SOCKET ?? '' } : null,
  /** Sign in with Google. */
  google: client('GOOGLE'),
  /** Number of reverse proxies in front of the app. 0 means X-Forwarded-For is ignored. */
  trustedProxies: integer('TRUSTED_PROXIES', 0),
};
