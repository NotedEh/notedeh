// Puts the sample workspace into an empty NotedEh: node server/demo/fill.ts
//
// For a NotedEh to try things in, with nothing switched off. One that is in use already stays as it is, so this can run before
// every start. The door of the demo runs it as well, with DEMO_FILL=1, for the workspace that every copy is made from.
import { address } from '../address.ts';
import { config } from '../config.ts';
import { createPool, migrate, waitForDatabase } from '../db.ts';
import { newToken } from '../passwords.ts';
import { loadSettings } from '../settings.ts';
import { fillSample, PEOPLE, WORKSPACE } from './sample.ts';

const forDoor = process.env.DEMO_FILL === '1';
const chosen = process.env.SAMPLE_PASSWORD?.trim() ?? '';
if (chosen && chosen.length < 10) {
  console.error('SAMPLE_PASSWORD needs at least 10 characters.');
  process.exit(1);
}
const pool = createPool(config.databaseUrl);
await waitForDatabase(pool);
const { rows: [{ used }] } = await pool.query<{ used: boolean }>(`SELECT to_regclass('public.users') IS NOT NULL AS used`);
if (used && (await pool.query('SELECT 1 FROM users LIMIT 1')).rowCount) console.log('There is a workspace here already, so the sample workspace was left out.');
else {
  await migrate(pool);
  await loadSettings(pool);
  const password = forDoor ? null : chosen || newToken().replace(/[^a-z0-9]/gi, '').slice(0, 14);
  await fillSample(pool, password);
  if (password) console.log(`\n${WORKSPACE}, the sample workspace, is ready at ${address.url}. Everyone in it has the password ${chosen ? 'in SAMPLE_PASSWORD' : password}\n\n${PEOPLE.map((person) => `  ${person.email} (${person.role})`).join('\n')}\n`);
}
await pool.end();
