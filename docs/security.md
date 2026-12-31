# Security

What NotedEh relies on, so that later changes keep it. Last review of the whole app: 2026-12-28, version 1.35.1. `test/security.test.ts` tries every route as someone else, and fails when a new one is not in it. `test/claims.test.ts` tries what a browser can claim: ids it chose, pages it never saw, and things sent twice at once.

## Who gets in

- Passwords are stored as scrypt hashes, sessions and links as SHA-256 hashes of random tokens. Changing or resetting a password ends every session of that person.
- Wrong passwords are counted per address on the internet (a whole /64 for IPv6), per account from one address, and per account from everywhere.
- Turning off an account, or giving someone another role, ends the invites and reset links that person made. An invite or reset link also stops working while whoever made it could no longer make it.
- An account from Google is never connected by email address alone. A reset link disconnects the ones that were, because whoever had the old password could have added their own.
- No two people can have the same name, or one that looks the same because of capitals, invisible characters or letters of another alphabet inside a word (`shared/people.ts`). Names on comments, in the history and on cursors come from the server.
- Requests that change something, and live connections, are refused when they come from another site.

## Who may do what

- Every route names who may use it: anyone, everyone with an account, or a permission. `shared/permissions.ts` has the list and decides (`decide`): one block beats every allow, without an allow the answer is no, and Super Admins may do everything. The browser uses the same code to show it, but only the server decides.
- Permissions marked `admins` do nothing for members, whatever a group says, because with these someone could read closed pages or get into other accounts. Changing permissions is only for Super Admins and cannot be handed out.
- Nobody gets or gives more than they have (`server/permissions.ts`, `test/permissions.test.ts`): `outranks` before a change to someone's account, `covers` before giving a role, `requireGroup` before changing who or what is in a group that decides about something the person may not do. New routes that touch accounts, roles or groups need the same.
- Groups in groups cannot make a circle. That is checked under a lock, so two changes at once cannot do it either.
- People from outside (role `external`) can only have the permissions marked `outside`, whatever a group says. `isAdmin` and `isOutside` in `server/http.ts` name the roles that they are about, so a new role gets nothing by accident.

## Who sees what

- Every route goes through `requireLevel` or `allLevels` (`server/access.ts`). A page that someone may not open looks the same as one that does not exist.
- Pages in My work and Personal are open to their owner only (`pages.owner_id`, with `pages.work` for My work). Pages in My work can go to an admin, only while the account is turned off (`/api/members/:id/take-work`). Pages never move from the workspace or My work to Personal (`changeSpace`). A page that moves from Personal to the workspace lands at the top level, open only to whoever moved it and to admins, whatever the browser asked for (`server/landing.ts`). Lists, search, references, history, exports and notifications leave out what the reader may not open.
- People from outside get nothing from "everyone", and nothing from a page without a rule: only from their name or a group on the closest page with settings (`allLevels`, `pageLevel` and `audience` in `server/access.ts`). They only get the names of people they work with (`peopleOf` in `server/guests.ts`), no email addresses, no groups, and not who else can open a page. Routes for Personal and imports refuse them. `test/security.test.ts` tries every route as one of them, also for pages that everyone else can open. New routes that name people have to ask `peopleOf`.
- Letting people from outside at a page, directly or through a group, takes the permission `people.outside` (`requireForOutsiders`). Moving a page into one that they can open does not: whoever writes there could type the same, and the page says that they read along.
- An account for someone from outside always has a day on which it ends; the database refuses one without. From that moment every request is refused, also before the server has turned the account off.
- A copy of a page only holds what the person who makes it can open, and is never open to more people than the original. Lists of what leads to a page say nothing about pages that the reader cannot open, not even that there are some.
- Personal can be encrypted in the browser ([how](vault.md)). The server then never gets a key, a passphrase or readable text, and `test/vault.test.ts` searches everything it keeps for some. New routes must not ask the browser for any of these.
- Open live connections are checked again after each change to sharing or accounts, and every minute.
- A file can be opened by whoever can open a page that shows it. That a page holds its address is not enough, because anyone can type one: `file_pages` lists the pages where someone put the file who could open it (`shareFiles`). Everything that hands out files asks `openFiles`. Browsers ask again each time before they show a file they kept.
- The activity log is written on the server, in the same step as the change it is about. It never holds anything of Personal, titles from My work, typed passwords or email addresses that nobody uses, or the secret of Google. An admin account alone cannot shorten it to less than 30 days, and doing that is recorded too. Members get only entries about what they did themselves, reset links for them and failed attempts on their account.
- Members get a list with the names of others and who of them is from outside, and the email address and role on a profile. Without the permission, they cannot export the workspace or My work, and import only into My work. Nobody can import into Personal. Markdown is read on a separate thread that is stopped when a page takes too long, so a file made for it cannot hold up the server. A private collection from Outline stays closed after an import into the workspace, also when the export does not say whether it was private. The name of who made a page in Outline is only shown, and gives nobody any rights. It is connected to an account by email address, and for members only to their own, because a made-up export could otherwise be used to find out who has an account.
- Pages can be kept on a device to work without a connection (`web/src/offline`, `server/offline.ts`). Someone who takes the device and can use its browser can read them, as with any signed-in browser. So it takes a permission, copies are deleted after logging out, after 14 days without a connection, and when a page was closed to that person. An encrypted Personal is kept as encrypted as on the server. The service worker (`web/worker.js`) never keeps an answer of the server by itself, and asks the server first for every file.
- What was written offline goes through the same routes and checks as everything else, at the moment it is sent. The browser says what it saw before (`was`), and the server only uses that to find out that someone else changed the same thing. It never gives anyone a right. What waits for a decision (`reviews`) is open to that person only, and says nothing about a page they cannot open anymore.
- What waits for a decision can only lead to news for others when the person may change that page, and takes up at most 50 MB for each person, because nobody else can see that it is there.
- What is made offline has an id that the browser chose. The code in the address of a page is made from its id, so a new page is refused when its code is, or ever was, the one of another page (`requireFreeIds`, `taken_codes`). Otherwise someone could lead a link that others trust to a page of their own. Every new route that takes an id for a page needs the same.
- The live connection tells people only about pages they may open, and passes on nothing of someone else but who they are and where their cursor is (`presence` in `server/realtime.ts`).

## The database

- The app runs with an account that can read and change rows, and nothing else (`server/db-account.ts`, `test/db-account.test.ts`): it cannot change or remove tables, become another account, or reach files and programs on the machine of the database. So someone who found a way to run their own SQL would still get at what is in NotedEh, but no further. The account in `DATABASE_URL` is used to update the tables when NotedEh starts, and by the commands that are typed on the server.
- Its name is the one in `DATABASE_URL` with `_app` at the end. Its password is made from the one in `DATABASE_URL`, so there is none to keep, and it follows when that one changes.
- Code that runs in the app cannot change tables. That belongs in a migration.
- When the account in `DATABASE_URL` may not make others, as with some hosted databases, the app uses that one for everything. Then it should not be a superuser.

## Settings

- Some settings are changed in the app (`server/settings.ts`). Each takes a permission of its own, and people only get to see those they can change. What decides who can reach the server or read its backups is only in the environment. From the app, backups cannot be turned off, made less than once a week or cut to fewer than three, so an admin account alone is not enough to get rid of them.
- The Google client secret, the password of the mail server and the tokens for Slack and Discord are never sent to a browser. In the database they are encrypted with a key from the data folder that backups leave out. Someone who can read both can open them.
- A Personal space holds 50 MB unless admins change it, checked on the server, so that nobody can fill the disk where admins cannot look. My work and the workspace have no such limit: admins can see who puts something there.
- Admins can turn Personal off, only after at least a day of notice that cannot be made shorter once it is out. Then readable pages go to the My work of their owner, and encrypted spaces are closed. An admin can let the owner read one again, and gets no page, title or name of a space to see (`server/personal.ts`, `test/personal-off.test.ts`). What the owner's own browser gets while it moves a space can be read there by someone who changes the code: that keeps the owner from nothing but their own pages.
- The password of the mail server only leaves over an encrypted connection to a server whose certificate is valid for its name, and what someone in between says before encryption starts is refused. It is asked for again when the server, port, encryption or user name changes, so that an admin account in the wrong hands cannot have it sent somewhere else. The app connects only to the ports of mail servers.
- Someone connects their own Slack or Discord with a code that is sent there, so nobody can send their news to another person, or get that of someone else. Five wrong codes end it, and nobody gets more than three codes an hour. A password reset removes these connections, and another bot removes all of them. Messages are private, with what people wrote escaped, so that a title cannot call a whole channel.
- An email or message goes only to people who can open the page when it is sent. It holds names, page titles and links; the text of comments only if an admin turns that on. Nothing in Personal is ever named. Addresses and titles cannot add lines to an email (`server/mail/`).

## What comes from outside

- Only pictures, sound, video and PDF files are shown in the browser. Every other upload is a download.
- Scripts run only from NotedEh itself (Content-Security-Policy). Embedded sites run in a sandbox. Diagrams are drawn by Mermaid, which has had many flaws, in a frame that has no session, cannot read the page around it and cannot send anything anywhere. Only the size of the drawing comes out of it.
- Link previews and pictures from a link connect only to public addresses, checked at the moment of connecting. They read at most 512 KB of a page and 25 MB of a picture. A picture is known by its first bytes, never by what the site says, and SVG is refused.
- The workspace's own logo can be fetched without signing in, because the sign-in page shows it. Setting it takes a permission. The server takes PNG only, at most 512 KB and 1024 pixels wide or high, and sends it with a policy that runs nothing. A color is checked as `#rrggbb` by the server, the database and the browser before it becomes CSS.
- Links for people outside need no account, so they are limited by address on the internet: 1,000 requests in five minutes, and 4,000 for files. The server has to know the real address for that (`TRUSTED_PROXIES`), or all visitors share one limit.
- ZIP files are never unpacked by the names inside them, and not beyond a set size.

## The demo

`server/demo/` is only used when someone starts it. Without `DEMO_KEY`, which only the door of the demo sets, none of it changes how NotedEh works, and the route that lets people in without a password does not exist.

- Each visitor gets a NotedEh of their own: a process, a database, a database account and a folder. The account can only reach that one database, cannot change its tables, and has limits for connections, time and space.
- The process runs under Node's permission model. It can read the program and its own folder, write only that folder, and start no other programs or threads. It does not know the password of the database owner.
- Only the door has a port. Copies listen on a socket in their folder and refuse everything without the key that the door adds.
- Everything that contacts another machine calls `stayInside()` first, which refuses in a demo. A test looks for code that forgets it. Routes and settings that send something out are listed in `server/demo/mode.ts`.
- There are limits for copies, starts, requests, open connections and files, and a copy that is unused, too old, too large or stuck ends. Its database, account and folder are deleted.
- Someone who breaks out of the app inside a copy can still open connections to other machines, because Node 24 has no limit for that. So the demo gets a Postgres of its own with a password that is hard to guess, and for visitors from the internet a machine of its own.

## Limits to know about

- Whoever runs the server can read the database and the backups, everything except an encrypted Personal. Backups are only encrypted when `BACKUP_KEY` is set. It is a public key (`server/backup-key.ts`), so neither the server nor its settings can open them. It does not show who made a backup: whoever can write to the folder could put one of their own there.
- Whoever runs the server can also change the code that browsers get, and so catch the passphrase of someone who types it afterwards. No web app can prevent that.
- Whoever manages accounts can make a reset link for someone who may not do more than they can, use it, and then sign in as them. The person notices, because their password no longer works. An encrypted Personal stays locked for the admin.
- Someone who can open a file can put it on a page for others, as with any text. That also happens when they move a picture that is already on a page.
- Two full names in different alphabets can still look alike. The email address on the profile tells people apart.
- Pictures and embeds from other sites show those sites the address of whoever looks at the page.
