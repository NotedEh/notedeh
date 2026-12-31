# Your data and backups

## Where your data is

Everything is in Docker volumes: `notedeh_database` (Postgres), `notedeh_files` (uploads) and `notedeh_backups`. `docker compose down` keeps them; `docker compose down -v` deletes all of them, backups included.

They begin with `NOTEDEH_NAME` from `.env`, and so do the database and its user. Never change that name after the first start: NotedEh would start with new, empty volumes, and your data would seem gone until you change it back. Installs from before version 1.38.0 have an older name there.

## Make and put back a backup

NotedEh makes a backup every 24 hours and before each update that changes the database, and keeps the last 7. Admins see in **Admin settings** when the last one was made and whether it failed. Change this there, or with `BACKUP_HOURS` and `BACKUP_KEEP` in `.env`. `BACKUP_HOURS=0` turns them off.

When the backup before an update fails, NotedEh does not start and leaves the database as it was. `docker compose logs app` says why. Mostly the backup folder cannot be written, or its disk is full. To update without a backup, set `BACKUP_HOURS=0` in `.env`, start it, and take that out again.

**Put them on another disk.** By default they are on the same machine as the data. Set `BACKUP_FOLDER` in `.env` to a folder on another disk or a network drive, and let NotedEh write there with `sudo chown 1000 <folder>`. Backups hold everything, password hashes and private pages included, so [encrypt them](#encrypt-the-backups), above all when they leave the machine. For the same reason they cannot be downloaded in the app.

Make one right away:

```sh
docker compose exec app node server/make-backup.ts
```

List them, and put one back. This replaces everything in NotedEh, after saving what was there as another backup:

```sh
docker compose stop app
docker compose run --rm app node server/restore.ts
docker compose run --rm app node server/restore.ts 2026-12-26-0412 --replace
docker compose start app
```

This also repairs uploaded files that are damaged here, and names those that neither the backup nor NotedEh has whole.

To see whether a backup is whole, without changing anything and also while NotedEh runs:

```sh
docker compose exec app node server/restore.ts 2026-12-26-0412 --check
```

It names every uploaded file that is missing or damaged in the backup, and then ends with an error, so a script can use it too.

To move to a new machine, copy the whole backup folder there, point `BACKUP_FOLDER` at it, and run the same commands before the first start.

## Encrypt the backups

Off until you turn it on. Then a copy of the backup folder is of no use to anyone without the restore key, not even together with `.env`.

1. Make the keys:

   ```sh
   docker compose run --rm --no-deps app node server/make-backup-key.ts
   ```

2. Keep the **restore key** in a password manager or on paper, away from this server. **Without it nobody can open the backups**, and it is shown only once.
3. Put the `BACKUP_KEY=` line in `.env` and run `docker compose up -d`. This key can only make backups, not open them. If you use an older `compose.yaml` of your own, add `BACKUP_KEY: ${BACKUP_KEY:-}` to the environment of `app`.
4. Make a backup, look up its name, and check that your restore key opens it. This changes nothing:

   ```sh
   docker compose exec app node server/make-backup.ts
   docker compose exec app node server/restore.ts
   docker compose exec app node server/restore.ts 2026-12-26-0412-by-hand --check
   ```

The next backup also encrypts the ones from before, which needs about as much free space again for a moment. Copies you made elsewhere stay readable. Putting an encrypted backup back works as above and asks for the restore key. On a new machine, set `BACKUP_KEY` again too, or its new backups are not encrypted.

To use another key, make new ones and replace `BACKUP_KEY`. Keep the old restore key until the backups made with the old one are gone.

This protects copies of the backups. Whoever is in charge of the running server can still read its database.
