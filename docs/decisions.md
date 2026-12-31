# Decisions

Why some things are the way they are. What we use from others, and what we turned down, is in [dependencies](dependencies.md).

## Names

NotedEh was called NoteIT up to version 1.12, and NoteITDown up to 1.19. Installs from before 1.38 keep `noteit` as the name of their Docker volumes and database, with `NOTEDEH_NAME` in `.env`. Without that line `compose.yaml` refuses to start, because an empty NotedEh would look as if everything was lost. New installs are called `notedeh`. In the code, `noteit` stays where changing it would sign people out or make their encrypted pages and backups unreadable. Nobody sees it there.

## License

The [AGPL-3.0](../LICENSE) keeps changed versions open, also when someone only runs them for others. The owner may offer NotedEh under other terms one day, such as a paid service, which is why code from others needs an [agreement](../CONTRIBUTING.md) first. The name and the logo are not part of the license.

## Private spaces

- Admins always have full access to the workspace, and nothing can take that away. They have none to Personal, which is why pages only move out of Personal and never into it: that would take them out of a handover.
- People from outside have My work, which an admin can take over, and no Personal, because nobody could hand that over when they are gone. Their accounts end by themselves, because accounts of people who left are easily forgotten.
- Encryption is only for Personal. In the workspace, search, live editing of closed pages and handovers need a server that can read them.
- Backups cannot be downloaded in the app, because they hold everything.

## The demo

- Every visitor gets a copy instead of one workspace for all. Otherwise visitors would see what strangers write there, and it would need someone to clean up. A copy starts in under a second and takes about 150 MB of memory while it is used.
- The people and pages of the sample are invented. They are made over NotedEh's own routes, so the sample breaks when a route changes, and a test fails.
- What to try things in is separate from the demo. It has to keep what someone changes, and nothing in it is switched off.

## How it got here

1. **Foundation:** Docker setup, accounts and invites, nested pages, and the editor with the basic blocks.
2. **Live collaboration:** co-editing, cursors, page history, permissions, and mentions.
3. **Databases:** typed columns, table and board views, links between databases, embedding in pages.
4. **1.0:** history for database columns, the remaining blocks, search, backup, export and a security pass.

After 1.0 came sign-in with Google, import from Notion, Outline, Markdown and CSV, comments and an inbox, calendar, gallery and list views, My work with a handover to admins, Personal encrypted in the browser, encrypted backups, admin settings, an activity log, groups, templates, backlinks, notifications by email, Slack and Discord, a ready Docker image, profiles, links for people outside, permissions, working offline, and languages.

Everyone who was an admin before version 1.33 became a Super Admin with it.
