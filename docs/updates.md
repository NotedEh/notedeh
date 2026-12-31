# Updates

## Get a new version

The [changelog](../CHANGELOG.md) says what changed, and what to look at before you update. Then:

```sh
docker compose pull
docker compose up -d
```

NotedEh makes a backup and then updates its database by itself when it starts. If that backup fails, it does not start and changes nothing: `docker compose logs app` says why and what to do. Tabs that were open may ask to be reloaded.

Do this every month or so, even without a new version of NotedEh. It also fetches the current Postgres and Node, which get security fixes of their own, and the ready image is made again every week for that reason.

If Docker says that `NOTEDEH_NAME` is missing, your NotedEh is from before version 1.38.0. Add the line `NOTEDEH_NAME=noteit` to `.env`, so that it finds your data.

## Stay on one version

Put its number in `.env`, such as `NOTEDEH_VERSION=1.38.2`. Without it you get the newest one with each `docker compose pull`.

## Go back

An older version may not work with a database that a newer one has changed. The changelog says "Changes the database" where that is so. To go back over such a version:

1. Look up the backup from before the update: `docker compose exec app node server/restore.ts` lists them.
2. Put the older version in `.env` as above, and [put that backup back](backups.md#make-and-put-back-a-backup).

What was written after the update is not in that backup.

## When you build it yourself

```sh
git pull
docker compose pull db
docker compose build --pull
docker compose up -d
```

To change to the ready image, get the current `compose.yaml` and use the two commands at the top from then on. Your pages, files and backups stay where they are.
