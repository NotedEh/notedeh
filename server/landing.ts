// Pages that come from Personal into the workspace. They land at the top level, open to nobody but whoever moved them
// and the admins, so that nothing private is shared by accident. Sharing them is a step of its own.
import type { Queryable } from './db.ts';
import { sendNews } from './notifications.ts';
import type { Realtime } from './realtime.ts';

/** Closes a page that just came into the workspace. What is inside follows it. */
export async function land(db: Queryable, id: string, userId: string): Promise<void> {
  await db.query(`UPDATE pages SET everyone = 'none', landed_by = $2, landed_at = now() WHERE id = $1`, [id, userId]);
  await db.query(`INSERT INTO page_people (page_id, user_id, level) VALUES ($1, $2, 'edit')`, [id, userId]);
}

/** Once anyone else can open it, where it came from no longer matters. */
export async function landedNoMore(db: Queryable, id: string): Promise<void> {
  await db.query(
    `UPDATE pages p SET landed_by = NULL, landed_at = NULL WHERE id = $1 AND landed_at IS NOT NULL
       AND (everyone IS DISTINCT FROM 'none' OR EXISTS (SELECT 1 FROM page_groups WHERE page_id = p.id) OR EXISTS (SELECT 1 FROM page_people WHERE page_id = p.id AND user_id IS DISTINCT FROM p.landed_by))`,
    [id],
  );
}

/** For the list of pages: who moved it here, and when. */
export const landedOf = (table: string) => `CASE WHEN ${table}.landed_at IS NOT NULL THEN jsonb_build_object('byId', ${table}.landed_by, 'by', (SELECT name FROM users WHERE id = ${table}.landed_by), 'at', ${table}.landed_at) END AS landed`;

/** Tells the admins, once for everything that came along. */
export async function tellAdmins(db: Queryable, realtime: Realtime, actor: string, pageId: string): Promise<void> {
  const { rows: admins } = await db.query<{ id: string }>(`SELECT id FROM users WHERE role IN ('super', 'admin') AND disabled_at IS NULL`);
  const { rows: [{ inside }] } = await db.query<{ inside: number }>(
    `WITH RECURSIVE down AS (SELECT id FROM pages WHERE id = $1 UNION ALL SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id WHERE p.trash_root IS NULL AND p.kind <> 'synced')
     SELECT count(*)::int - 1 AS inside FROM down`,
    [pageId],
  );
  await sendNews(db, realtime, actor, admins.map((admin) => ({ userId: admin.id, kind: 'moved-in', pageId, excerpt: '', detail: { pages: inside } })));
}
