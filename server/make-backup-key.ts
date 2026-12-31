// Makes the two keys for encrypted backups: docker compose run --rm --no-deps app node server/make-backup-key.ts
import { makeBackupKeys } from './backup-key.ts';

const { backupKey, restoreKey } = makeBackupKeys();
console.log(`
1. The restore key. Keep it in a password manager or on paper, NOT on this server.
   Without it, encrypted backups cannot be opened by anyone. It is shown only now.

   ${restoreKey}

2. The backup key. Put this line in .env, then run: docker compose up -d

   BACKUP_KEY=${backupKey}
`);
