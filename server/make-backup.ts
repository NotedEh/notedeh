// Makes a backup right now: docker compose exec app node server/make-backup.ts
import { backup } from './backup.ts';
import { config } from './config.ts';
import { createPool } from './db.ts';
import { loadSettings } from './settings.ts';

const pool = createPool(config.databaseUrl);
await loadSettings(pool);
const { name, files, missingFiles } = await backup(pool, 'by-hand');
console.log(`Made the backup ${name} in ${config.backupDir}, with ${files} uploaded file${files === 1 ? '' : 's'}.`);
if (missingFiles) console.log(`${missingFiles} uploaded files could not be found and are not in it.`);
await pool.end();
