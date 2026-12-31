// For when no admin can sign in: docker compose exec app node server/reset-password.ts someone@example.com
import { createResetLink } from './accounts.ts';
import { address } from './address.ts';
import { config } from './config.ts';
import { createPool } from './db.ts';
import { loadSettings } from './settings.ts';

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error('Usage: node server/reset-password.ts <email>');
  process.exit(1);
}
const pool = createPool(config.databaseUrl);
await loadSettings(pool);
const { rows } = await pool.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
if (rows[0]) console.log(`Open this link within 24 hours to choose a new password:\n\n  ${address.url}${await createResetLink(pool, rows[0].id, null)}\n`);
else console.error(`Nobody uses ${email}.`);
await pool.end();
process.exit(rows[0] ? 0 : 1);
