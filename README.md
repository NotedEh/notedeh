# NotedEh

**[www.notedeh.ca](https://www.notedeh.ca)** shows what it does, with pictures and a short film.

![A page in NotedEh, with the pages of the workspace on the left and a table of open tasks](.github/welcome.webp)

NotedEh is a workspace for small teams that runs on your own server: pages, databases and files that everyone can work on at the same time, and that stay with you. It runs in Docker and keeps everything in one Postgres database and a folder of files.

- **Pages** inside pages, with a block editor, live co-editing, comments, history, templates and backlinks.
- **Databases** as tables, boards, lists, galleries and calendars, with references from one to another.
- **Three places for pages**: the shared workspace, My work for what is not ready yet, and Personal, which can be encrypted so that not even the server can read it.
- **People, groups and permissions**, links for people without an account, sign-in with a password or Google, and an activity log.
- **News** in an inbox, and by email, Slack or Discord.
- **Works offline** in the browser, and puts changes together again afterwards.
- **Import** from Notion, Outline, Markdown and CSV, **export** to Markdown and CSV, and automatic backups.
- In English, French, Spanish and German.

## Install

NotedEh is young, and one person looks after it. Keep [backups](docs/backups.md), and read [how far it has been checked](SECURITY.md) before you put something on it that must never get out.

You need Docker on a 64-bit machine, with an Intel, AMD or ARM processor. A Mac will do, and so will a Raspberry Pi with a 64-bit system.

1. Put two files from this repository in a folder of their own: `compose.yaml`, and `.env.example` saved as `.env`.
2. In `.env`, choose a `POSTGRES_PASSWORD`. For another port or address, change these two as well:

   ```sh
   PORT=3080
   PUBLIC_URL=http://localhost:3080
   ```

3. Start it, and look at the log:

   ```sh
   docker compose up -d
   docker compose logs app
   ```

4. The log shows a one-time setup link. Open it to name your workspace and create the first account. Then invite others from **People**, at the bottom of the sidebar.

Use an `https://` address as soon as anyone opens NotedEh from another device. [Behind a reverse proxy](docs/reverse-proxy.md) shows how, also for NPMplus. Then see that [backups](docs/backups.md) go to another disk, and encrypt them.

All settings that are not in the app are in `.env`, each with an explanation. `compose.yaml` can stay as it is: NotedEh always listens on port 3000 inside its container, so changing that number leaves nothing to connect to.

### Check that the image is ours

GitHub signs what it builds from this repository. With its command line tool:

```sh
gh attestation verify oci://ghcr.io/notedeh/notedeh:latest --repo NotedEh/notedeh
```

### Build it yourself


```sh
git clone https://github.com/NotedEh/notedeh.git
cd notedeh
cp .env.example .env
docker compose up -d --build
docker compose logs app
```

## Update

[CHANGELOG.md](CHANGELOG.md) and the [releases](https://github.com/NotedEh/notedeh/releases) say what changed, and what to look at before you update.

With the ready image:

```sh
docker compose pull
docker compose up -d
```

When you build it yourself:

```sh
git pull
docker compose pull db
docker compose build --pull
docker compose up -d
```

NotedEh makes a backup and then updates its database by itself. [Updates](docs/updates.md) has the rest: staying on one version, going back, and changing from building it to the ready image.

## Guides

| For | |
|---|---|
| Everyone | [Your first ten minutes](docs/first-steps.md) |
| | [Using NotedEh](docs/using.md): pages, databases, comments, working offline |
| | [Encrypted Personal spaces](docs/personal.md) |
| | [Import and export](docs/import-export.md) |
| Admins | [Running a workspace](docs/admin.md): settings, permissions, groups, email, Slack, Discord and Google |
| Whoever runs the server | [Updates](docs/updates.md) |
| | [Behind a reverse proxy](docs/reverse-proxy.md) |
| | [The demo, and a NotedEh to try things in](docs/demo.md) |
| | [Your data and backups](docs/backups.md) |
| | [Locked out?](docs/admin.md#locked-out) |
| Everyone | [Roadmap](docs/roadmap.md): what will probably come next |
| Developers | [Adding and translating text](docs/translations.md) |
| | [Block format](docs/block-format.md), [databases](docs/databases.md) and [encryption](docs/vault.md): how things are stored |
| | [Security](docs/security.md): the rules that the code keeps to |
| | [Decisions](docs/decisions.md) and [dependencies](docs/dependencies.md) |

## Develop

Needs Node 22.18 or newer (24 recommended) and Postgres. Node runs the server's TypeScript directly, so only the web app has a build step.

```sh
npm ci
DATABASE_URL=postgres://... npm run dev   # server on port 3000
npm run web                               # web app with live reload on port 5173
npm run typecheck
TEST_DATABASE_URL=postgres://... npm test # creates and drops its own databases
```

Every text that people see exists in several languages, and the tests fail when one is missing. [Adding and translating text](docs/translations.md) explains what to do.

## License and names

Copyright © 2025–2026 [StartupIT](https://www.startupit.ca). NotedEh is free software under the [GNU Affero General Public License, version 3](LICENSE) (`AGPL-3.0-only`). You can use, change and share it, also at a company. If you run a changed version that others use, you have to offer them its source code. **About NotedEh** does that with the address under `repository` in `package.json`, so change it there to where your version is.

**The name NotedEh and the goose logo are not part of that license.** They stand for this project. Give a changed version that you share a name and a logo of its own: the logo is in `web/src/logo.tsx` and the icons in `web/public`.

Code from others is welcome only after a written agreement, see [CONTRIBUTING.md](CONTRIBUTING.md).

NotedEh is an independent project. It is not affiliated with, endorsed by or sponsored by Notion Labs, Inc. or Google LLC. Notion is a trademark of Notion Labs, Inc., and Google is a trademark of Google LLC.
