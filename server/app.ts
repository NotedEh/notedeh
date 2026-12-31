import { createServer, type Server } from 'node:http';
import type pg from 'pg';
import { addAccountRoutes, currentUser } from './accounts.ts';
import { addActivityRoutes } from './activity.ts';
import { address } from './address.ts';
import { backupStatus } from './backup.ts';
import { addBacklinkRoutes } from './backlinks.ts';
import { addChatRoutes } from './chat/connect.ts';
import { addCommentRoutes } from './comments.ts';
import { config } from './config.ts';
import { addDatabaseRoutes } from './databases.ts';
import { addDemoRoutes, guardDemo } from './demo/mode.ts';
import { addExportRoutes } from './export.ts';
import { addExternalRoutes } from './external.ts';
import { addFileRoutes } from './files.ts';
import { assertSameOrigin, clientIp, HANDLED, HttpError, Router, sendJson, type Context } from './http.ts';
import { addGroupRoutes } from './groups.ts';
import { addImportRoutes } from './import/import.ts';
import { addLinkPreviewRoutes } from './link-preview.ts';
import { addOfflineRoutes } from './offline.ts';
import { addNotificationRoutes } from './notifications.ts';
import { addPageRoutes } from './pages.ts';
import { addProfileRoutes } from './profiles.ts';
import { addPersonalRoutes } from './personal.ts';
import { addPermissionRoutes, permissionsOf } from './permissions.ts';
import { Realtime } from './realtime.ts';
import { addRowHistoryRoutes } from './row-history.ts';
import { addSearchRoutes } from './search.ts';
import { addLookRoutes } from './look.ts';
import { addSettingsRoutes, loadSettings } from './settings.ts';
import { addSystemRoutes } from './system.ts';
import { addTemplateRoutes } from './templates.ts';
import { addVaultRoutes } from './vault.ts';
import { createStatic } from './static.ts';

const SECURITY_HEADERS = {
  // Scripts only ever come from NotedEh itself. Images and media may be linked from elsewhere.
  'content-security-policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:", "media-src 'self' blob: https: http:",
    // Embeds and PDF files. An embedded site runs apart from NotedEh and cannot reach into it.
    "frame-src 'self' blob: https:", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  // Invite and reset links are secrets, so addresses are never passed on to other sites.
  'referrer-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
};

/**
 * The frame that draws diagrams with Mermaid. Mermaid has had many flaws that let a diagram run scripts. Here such a script has no
 * session, no pages and nothing it could send them to, because the frame counts as a site of its own, also when it is opened by itself.
 */
const DIAGRAM_POLICY = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts";

export async function createApp(pool: pg.Pool): Promise<{ server: Server; realtime: Realtime }> {
  await loadSettings(pool);
  const realtime = new Realtime(pool);
  const router = new Router();
  router.add('GET', '/api/health', 'public', async () => {
    await pool.query('SELECT 1');
    return { ok: true };
  });
  // Only whether backups work. Their content includes everyone's personal space, so it cannot be had from here.
  router.add('GET', '/api/backups', ['system', 'settings.backups'], () => backupStatus());
  addSystemRoutes(router, pool);
  addSettingsRoutes(router, pool, realtime);
  addChatRoutes(router, pool);
  addExternalRoutes(router, pool);
  addLookRoutes(router, pool, realtime);
  addActivityRoutes(router, pool);
  await addAccountRoutes(router, pool, realtime);
  addProfileRoutes(router, pool);
  addGroupRoutes(router, pool, realtime);
  addPageRoutes(router, pool, realtime);
  addBacklinkRoutes(router, pool);
  addTemplateRoutes(router, pool, realtime);
  addDatabaseRoutes(router, pool, realtime);
  addRowHistoryRoutes(router, pool);
  addCommentRoutes(router, pool, realtime);
  addNotificationRoutes(router, pool, realtime);
  addOfflineRoutes(router, pool, realtime);
  addSearchRoutes(router, pool);
  addExportRoutes(router, pool);
  addFileRoutes(router, pool);
  addPermissionRoutes(router, pool, realtime);
  addImportRoutes(router, pool, realtime);
  addLinkPreviewRoutes(router);
  addVaultRoutes(router, pool, realtime);
  addPersonalRoutes(router, pool, realtime);
  addDemoRoutes(router, pool);
  const serveStatic = await createStatic(config.webDir);

  const server = createServer(async (req, res) => {
    try {
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
      let url: URL;
      try {
        url = new URL(req.url ?? '/', 'http://internal');
      } catch {
        throw new HttpError(400, 'That address is not valid.');
      }
      // Links for people outside. The address is a secret, and nothing that a search engine should list.
      if (/^\/(api\/)?shared\//.test(url.pathname)) { res.setHeader('x-robots-tag', 'noindex, nofollow'); res.setHeader('referrer-policy', 'no-referrer'); }
      const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/files/');
      if (!isApi) {
        if (url.pathname === '/diagram.html') res.setHeader('content-security-policy', DIAGRAM_POLICY);
        if (await serveStatic(req, res, url.pathname)) return;
        throw new HttpError(404, 'Not found.');
      }

      const found = router.match(req.method ?? 'GET', url.pathname);
      if (found === null) throw new HttpError(404, 'Not found.');
      if (found === 'wrong-method') throw new HttpError(405, 'That action is not available here.');
      assertSameOrigin(req, address.url);
      await guardDemo(pool, { method: found.route.method, path: found.route.parts.join('/') }, { req, res, url, params: found.params, ip: '', user: null });
      const user = await currentUser(pool, req);
      if (found.route.access !== 'public' && !user) throw new HttpError(401, 'Sign in to continue.');
      const { access } = found.route;
      if (access !== 'public' && access !== 'member') {
        const own = await permissionsOf(pool, user!);
        if (![access].flat().some((permission) => own.has(permission))) throw new HttpError(403, 'You do not have permission to do that.');
      }

      const ctx: Context = { req, res, url, params: found.params, ip: clientIp(req, config.trustedProxies), user };
      const result = await found.route.handler(ctx);
      if (result !== HANDLED) sendJson(res, 200, result);
    } catch (error) {
      const known = error instanceof HttpError;
      if (!known && !req.destroyed) console.error(`${req.method} ${req.url?.split('?')[0]} failed:`, error);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // The door of the demo is still sending, and would lose the answer. It never sends much.
      if (config.demo && !req.complete && !req.destroyed) await new Promise((resolve) => { req.on('close', resolve).on('end', resolve).resume(); });
      // The rest of a refused upload is not worth reading.
      if (!req.complete) res.setHeader('connection', 'close');
      if (known) sendJson(res, error.status, { error: error.message, ...(error.said.values && error.said), ...error.details });
      else sendJson(res, 500, { error: 'Something went wrong on the server. Try again in a moment.' });
    }
  });
  server.requestTimeout = 60 * 60_000; // large uploads, such as an import, on slow connections
  realtime.attach(server);
  return { server, realtime };
}
