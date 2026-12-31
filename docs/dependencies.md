# Dependencies

The rule: add a dependency only when it significantly helps the polish of the app, and only after checking that it is actively maintained and has little to no history of reported security issues. If nothing suits, build it. Its license has to allow use in a program under the AGPL-3.0.

Checked on 2026-12-25 against npm's release history and advisory database. `npm audit` runs on every push and once a week (the workflow `check.yaml`).

## In use

| Package | For | Past advisories | Notes |
|---|---|---|---|
| `pg` | Postgres driver | Remote code execution fixed in 2017 | |
| `yjs`, `y-protocols` | Merging edits made at the same time | None | |
| `@hocuspocus/server`, `@hocuspocus/provider` | Syncing pages between tabs and server | None | |
| `y-prosemirror` | Connecting the editor to Yjs | None | See below |
| `ws` | WebSocket connections | 8, all fixed | See below |
| `react`, `react-dom` | User interface | Old, all fixed | |
| `@blocknote/core`, `@blocknote/react` | Editor | None | Also used by the server to convert page content. Built on Tiptap (4) and ProseMirror (1), all fixed. MPL-2.0. Do not add `@blocknote/xl-*`: those are GPL |
| `highlight.js` | Code colors | 3, last fixed in 2020 | Loaded only on pages with code |
| `katex` | Equations | 6, last fixed in 0.18.2 | Checked 2026-12-26. MIT, 7 maintainers, frequent releases. Loaded only on pages with equations. Its fonts are part of NotedEh, so nothing comes from another site |
| `mermaid` | Diagrams | 19, last fixed in 11.16.1 | Checked 2026-12-27, version 13. MIT, 5 maintainers. Breaks the rule about reported problems, so it is locked away: it only runs in a frame without access to the session, the pages or the network (`web/public/diagram.js`, and `DIAGRAM_POLICY` in `server/app.ts`). Nothing it draws ever becomes part of the page. Loaded only on pages with diagrams. Its built-in copy of DOMPurify does not show up in `npm audit`, so keep Mermaid itself up to date |
| `mdast-util-from-markdown`, `mdast-util-gfm`, `micromark-extension-gfm` | Reading Markdown in an import | None | Checked 2026-12-27. MIT, 2 maintainers, releases in autumn 2026. They bring 55 small packages by the same people. Some text takes them minutes, so they run on a thread of their own with a limit on time and memory (`server/import/markdown-reader.ts`) |
| `@floating-ui/react`, `prosemirror-state`, `prosemirror-view` | Menus, code colors | See above | BlockNote already brings these in |
| `vite`, `@vitejs/plugin-react`, `typescript`, `@types/*` | Building | Vite has many, about its development server | Never part of what is deployed |

## Turned down

| Package | Past advisories | Instead |
|---|---|---|
| Better Auth | 31 | `server/accounts.ts`, using Node's own scrypt |
| Fastify, Hono | 20, 58 | `server/http.ts`, on Node's own HTTP server |
| An OpenID Connect library | Not checked | `server/sso.ts`. Google sends the ID token straight to the server, so there are no signatures to check |
| A ZIP library | Not checked | `server/zip.ts`, on Node's own compression |
| markdown-it, marked (checked 2026-12-27) | 12, 13 | micromark, see above |
| A CSV library | Not checked | `server/import/csv.ts`, about 60 lines |
| Nodemailer (checked 2026-12-27) | About 22 in 2026 alone | `server/mail/smtp.ts`, on Node's own sockets and TLS. It only sends what NotedEh writes, to one address at a time |
| Slack's and Discord's own libraries | Not checked | `server/chat/services.ts`. Sending a message is one HTTPS request |
| BlockNote's Mantine, Ariakit and shadcn kits | Not checked | `web/src/editor/components.tsx`, to avoid a second UI kit |

## Live editing (checked 2026-12-26)

- **We run WebSocket connections on `ws` ourselves.** Hocuspocus ships its own server on `crossws`, whose latest release (0.4.17) carries an older built-in copy of `ws` that still has the "automatic pong" problem fixed in `ws` 8.23.0. `npm audit` cannot see built-in copies. `crossws` is still installed, but NotedEh never starts it.
- **`ws` has the longest advisory history of what we use.** Nearly all are ways to exhaust a server's memory. Connections here need a signed-in session from our own site before `ws` handles them, and message size is limited. The alternative is writing the WebSocket protocol ourselves, which is riskier.
- **`y-prosemirror` has had no release since July 2025.** It is small and does its job; be ready to keep our own copy.
