# Changelog

What changes with each version, for whoever runs the server. **Before you update** has what to look at or do first. How to update is in the [README](README.md#update).

A version that changes the database says so. NotedEh makes a backup before such an update, and going back to an older version needs that backup.

Ready images exist from 1.38.2 on. The versions before that were not public.

## 1.38.2 (2026-12-31)

**Before you update**

- Nothing to do when you come from 1.38.0 or 1.38.1. From an older version, see 1.38.0 below.

**Changed**

- The license texts under **About NotedEh** now include those of the programs around NotedEh in the image, from Alpine Linux and Node.js, and say where to get their source code.

## 1.38.1 (2026-12-31)

**Before you update**

- Nothing to do when you come from 1.38.0. From an older version, see 1.38.0 below.

**Fixed**

- Since 1.37.1, a database or synced block on a page turned blue all over while someone worked in it.

## 1.38.0 (2026-12-31)

**Before you update**

- Add this line to `.env`: `NOTEDEH_NAME=noteit`. With the new `compose.yaml`, NotedEh does not start without it. It keeps your data where it is.
- Don't write `notedeh` there. NotedEh would start empty, and your pages would be back only after you change it to `noteit`.

**Changed**

- New installs use `notedeh` for the Docker volumes, the database and its user. It was `noteit`, an older name of NotedEh.
- New backup keys begin with `notedeh-`. Keys that you already have keep working.

## 1.37.1 (2026-12-30)

**Before you update**

- Nothing to do.

**Fixed**

- The history of a page with a synced block on it left NotedEh with an empty, white screen. So did a synced block that was on a page twice.
- With a diagram or an equation chosen, writing in a synced block or a database on the same page did nothing, and Backspace deleted the diagram or equation. **Undo** or the history of the page brings back what was lost that way.

**Changed**

- **About NotedEh** names StartupIT as the owner of the copyright. The license stays the same.

## 1.37.0 (2026-12-30)

**Before you update**

- Nothing to do. The demo and the sample workspace are in the image, but do nothing unless you start them.

**New**

- A second NotedEh to try things in, filled with the sample workspace of an invented company. It runs next to your own with its own database and files, on a version you choose, and keeps what you change. That makes it a place to try a new version, including the update to it, before your own gets it. [The guide](docs/demo.md) shows how.
- A demo for visitors. One click lets someone into their own copy of the sample workspace, without an account. They can go on as different people who work there, and let a second person in with a link. The copy is deleted afterwards. Nothing that would leave the demo works in it, such as email or invites.
- `SESSION_NAME` gives the session cookie another name, for two NotedEhs at the same address with different ports. Without it, signing in to one signs you out of the other.

**Fixed**

- Opening a page could show "Edited by you, today" until it was loaded again, although nothing was changed.

## 1.36.0 (2026-12-28)

Changes the database.

**Before you update**

- Nothing to do. Nobody's rights change with this update, and the new kind of account only exists once you invite someone with it.
- If you ever go back to an older version after inviting people from outside, put back the backup from before this update. Older versions do not know these accounts and would treat them as admins.

**New**

- Accounts for people from outside the team, such as a client or a contractor. Under **People**, invite them as **External** and choose the day on which the account ends. They only open pages that are shared with them by name or through a group, never what is open to "everyone", and only see the names of the people they work with. They have My work, but no Personal.
- These accounts are turned off by themselves on their day. Admins get news a week before, and add 90 days with one click. Nothing is deleted, and an admin can take over their My work.
- **External** is next to their name everywhere, and a page that they can open says so under its title.
- The permission **Work with people from outside** decides who can invite them and share with them. At first that is only for admins.

**Changed**

- Under **Share**, people from outside can be added to a page that everyone on the team can edit.

## 1.35.7 (2026-12-28)

**Before you update**

- Nothing to do. NotedEh makes its new database account by itself when it starts, and the password in `.env` stays as it is. `docker compose logs app` says so if that did not work, and NotedEh then goes on as before.

**Changed**

- The last Super Admin cannot be given another role any more. The server refused it before, but the list still offered it.
- NotedEh asks first when you give up your own role, because only someone else can give it back.

**Security**

- From day to day, NotedEh signs in to Postgres with an account that can only read and change what is in its tables. It used the one that is in charge of all of Postgres. That one is now only used while NotedEh starts and for the commands in the guides, such as putting back a backup. This is an extra layer, not the answer to a known hole. **About NotedEh** shows admins which of the two is in use.

## 1.35.6 (2026-12-28)

**Changed**

- The word **Saved** at the top of a page stays put while you type. It used to jump to "Saving…" and back at almost every letter. "Saving…" now only shows when the server has not taken anything for 3 seconds. Without a connection, the page still says so right away.

## 1.35.5 (2026-12-28)

**Fixed**

- **Delete for good** took very long for pages with many files, up to half a minute in a test with 300, and nobody could add or move pages meanwhile. It now takes well under a second, and the window closes right away.
- Uploaded files that no page holds any more, for example because the server stopped in the middle of deleting, are cleaned up by themselves.

## 1.35.4 (2026-12-28)

**Before you update**

- If your own nginx stands in front of NotedEh, set `client_max_body_size` to `2000m`. The example in the guide had 50 MB, which stops larger imports.

**Fixed**

- An export failed when a long title had an emoji at the place where the file name is cut off.
- Exporting a single row without text gave an empty ZIP, and links to such rows led nowhere.
- News older than 90 days stayed in the inbox of people who heard nothing new.
- A change in **Admin settings** could be stored without an entry in the activity log.
- When two people wrote by turns, the wrong one could be shown as the last who changed the page.
- An import could be reported as failed when someone else started the next one.
- Deleting very many pages at once in an encrypted Personal left some of them taking up room.
- Typing a day that does not exist, such as 2027-02-29, offered another day.

## 1.35.3 (2026-12-28)

**Before you update**

- From now on NotedEh does not start an update that changes the database when the backup before it fails. If that happens, `docker compose logs app` says why, and nothing has changed. `BACKUP_HOURS=0` in `.env` updates without a backup.

**Changed**

- `restore.ts --check` ends with an error and names the files when a backup is not whole.
- Putting a backup back also repairs uploaded files that are damaged, and says which ones it could not bring back.

**Fixed**

- An update went on without a backup when the backup folder could not be written.
- A check called a backup whole although uploaded files were missing or cut off.
- Working offline: a change made while an older one was being sent could get lost, as could anything sent while a proxy answered with a page of its own.
- Working offline: a file that the server did not take was gone. It now stays on the device until its owner saved it or let it go.
- Working offline: when the device was full, the page still said that everything was kept.
- Working offline: one change that could not be sent held back all others.
- Working offline: “Keep offline” said that everything was copied when it was not.
- When only the answer of the server got lost, a page, row, comment or file could be made twice.

## 1.35.2 (2026-12-28)

**Before you update**

- Look at the language under **Admin settings, General**. From now on everyone sees NotedEh in it who did not choose another one under **My account**.

**Fixed**

- The language of the workspace only counted for people whose browser asked for a language that NotedEh does not have.

## 1.35.1 (2026-12-28)

Changes the database.

**Before you update**

- Update soon if you run 1.30.0 or later, because of the first security fix.
- Behind a reverse proxy, check that `.env` has `TRUSTED_PROXIES=1`. Otherwise all visitors with a link share one limit.

**Security**

- A member could make a trusted page link lead to a page of their own. Closed pages were not exposed.
- Links for people outside now limit how often one address can ask.
- People without the right to comment can no longer resolve comments.

**Fixed**

- A file that was sent twice at the same moment was not stored.

## 1.35.0 (2026-12-27)

Changes the database.

**New**

- NotedEh in English (Canada, United States, United Kingdom), French (Canada), Spanish (Latin America) and German. Everyone can choose under **My account**.

## 1.34.0 (2026-12-27)

Changes the database.

**Before you update**

- Working offline needs an `https://` address.
- Browsers now keep the last 50 pages that someone opened on their device, for up to 14 days without a connection. To prevent that, take away the permission for it under **People, Permissions**.

**New**

- Pages open, and can be changed, without a connection. Changes are put together afterwards, and people are only asked about what does not fit together.

## 1.33.0 (2026-12-27)

Changes the database.

**Before you update**

- Every admin becomes a Super Admin. Change that under **People** if someone should have less.
- Someone in several groups now gets the least that one of them allows on a page, not the most.

**New**

- Super Admins, Admins and Members, and a table of what each role and group may do.
- Groups inside groups.

## 1.32.2 (2026-12-27)

**Fixed**

- A click on a page in the sidebar also folds and unfolds the pages inside it.
- No more vertical lines next to lists inside lists.

## 1.32.1 (2026-12-27)

**Fixed**

- Text in a Mermaid block that is not a diagram only showed "Error" after an import from Outline. It is a block of code now.

## 1.32.0 (2026-12-27)

**New**

- A profile button at the top right, with My profile, My account, light or dark, and Log out. People and groups have a page of their own for admins.

## 1.31.0 (2026-12-27)

Changes the database.

**New**

- Links that let people without an account read a page of the workspace. Only admins can make them, and **Admin settings** can stop them all.

## 1.30.0 (2026-12-27)

Changes the database.

**Before you update**

- The addresses of workspace pages now have their title in them, so titles also show up in the log of a reverse proxy.

**New**

- Readable page addresses, which keep working when a page is renamed. Older addresses work too.

## 1.29.0 (2026-12-27)

Changes the database.

**Before you update**

- Everyone with an account can see the email addresses of the others, on their profiles.

**New**

- Profiles: a few words about someone, their local time and the pages they worked on.

## 1.28.0 (2026-12-27)

**New**

- Who made and changed a page, under its title, and a note on imported pages that says where they are from.
- Version and system information behind the version number in the sidebar.

**Changed**

- Links to other pages stand out more.
- The shared part is called "Workspace" everywhere, and no longer "Company".

## 1.27.0 (2026-12-27)

**Before you update**

- This is the first version with a ready image, so the server no longer has to build it. The [README](README.md#update) has the steps to change over.

**Changed**

- NotedEh is free software under the AGPL-3.0. **About NotedEh** links to its source code.

## 1.26.0 (2026-12-27)

**New**

- A ready Docker image after each change. `NOTEDEH_VERSION` in `.env` chooses the version. Publishing it started with 1.27.0.

## 1.25.0 (2026-12-27)

**New**

- Import of Markdown and CSV, as single files or a ZIP of folders, and of exports from NotedEh.

## 1.24.0 (2026-12-27)

**Changed**

- **Import** has a page of its own in the sidebar, with a clear choice of where the pages go.

## 1.23.0 (2026-12-27)

**New**

- Mermaid diagrams on pages and in imports. They are drawn in a closed-off frame that cannot reach the session, the pages or the network.

## 1.22.0 (2026-12-27)

Changes the database.

**Changed**

- Imports from Outline keep who made a page and when, alignment, column widths and merged cells of tables, pictures next to text and page icons. Pictures that still load from another site are listed.

**Fixed**

- Callouts with several lines have their color behind all of them.
- No empty line above a picture in a list, and colors for PowerShell.

## 1.21.0 (2026-12-27)

Changes the database.

**Changed**

- A page that moves from Personal to the workspace is only open to whoever moved it and to admins, until one of them shares it. Admins get a message about it.

## 1.20.1 (2026-12-27)

**Changed**

- Email, Slack and Discord each have a tab in the notification settings.

## 1.20.0 (2026-12-27)

**Before you update**

- The app is called NotedEh now, and was NoteITDown. The volumes, the database and the backup keys keep `noteit` in their names. Don't rename them.

**Changed**

- New name and logo.

## 1.19.0 (2026-12-27)

Changes the database.

**New**

- Notifications as private messages in Slack and Discord. An admin sets up the bots in **Admin settings**.

## 1.18.0 (2026-12-27)

Changes the database.

**New**

- Notifications by email, through your own mail server. Set it up in **Admin settings**.

## 1.17.0 (2026-12-27)

**New**

- Import from Outline, from its JSON export. Private collections stay closed to everyone but admins.

## 1.16.1 (2026-12-26)

**Fixed**

- In a closed Personal space that an admin let someone read again, printing and downloading attached files are blocked too.

## 1.16.0 (2026-12-26)

Changes the database.

**New**

- Admins can turn off Personal for everyone, after a notice of 21 days or another number.

## 1.15.0 (2026-12-26)

Changes the database.

**New**

- A color and a logo for the workspace, in **Admin settings**.

## 1.14.2 (2026-12-26)

**New**

- Admins can rename the workspace in **Admin settings, General**.

**Fixed**

- The hint of an empty callout is inside it.

## 1.14.1 (2026-12-26)

**New**

- An About page with the projects and licenses that are part of the app.

**Changed**

- The button to sign in with Google follows Google's current rules.

## 1.14.0 (2026-12-26)

**Changed**

- Callouts are Info, Warning or Important, each in a color of its own. Existing ones get the kind that their emoji stood for.

## 1.13.1 (2026-12-26)

**Before you update**

- The repository has a new address. The old one still redirects.

**Changed**

- New logo.

## 1.13.0 (2026-12-26)

**Before you update**

- The app is called NoteITDown now, and was NoteIT. The volumes, the database and the backup keys keep `noteit` in their names. Don't rename them.

**Changed**

- New name.

## 1.12.0 (2026-12-26)

**Before you update**

- A Personal space can now hold 50 MB. A larger one loses nothing, but takes no new pages and files until an admin raises the limit.

**New**

- Members see their own activity.

**Changed**

- **Admin settings** are in tabs.

## 1.11.1 (2026-12-26)

Changes the database.

**Fixed**

- The activity log shows IPv4 addresses the usual way.

## 1.11.0 (2026-12-26)

Changes the database.

**New**

- Groups, to share pages with or lock them to.
- Page templates, and duplicates of pages with everything inside them.
- A list under each page of the pages that lead to it.

## 1.10.0 (2026-12-26)

Changes the database.

**Before you update**

- NotedEh now keeps a log of who signed in and who opened which page of the workspace, for 90 days. Change that with `ACTIVITY_DAYS` in `.env`, and check whether you have to tell people about it.

**New**

- An activity log for admins.
- Several Personal spaces for each person, when an admin allows it. They can be deleted.
- Pictures from a link, which are saved like an upload.
- Pages that use the full width of the window.

**Changed**

- The address of the app can be set in **Admin settings**.

## 1.9.0 (2026-12-26)

**Before you update**

- Members no longer see the list of people, email addresses and roles. They import into My work only, and export only their own Personal.

## 1.8.0 (2026-12-26)

Changes the database.

**Before you update**

- What an admin sets in the app now comes before the values in `.env`.

**New**

- **Admin settings** for sign-in with Google, size limits, link previews and backup times, without a restart.

## 1.7.1 (2026-12-26)

Changes the database.

**Before you update**

- Update soon if you run any older version, because of the security fixes.

**Security**

- Attached files now only open for people who can open a page that they are on.
- Deleting a page for good needs access to every page inside it.
- Names are unique, so that nobody can pass for someone else.
- A password reset also disconnects the Google account.

## 1.7.0 (2026-12-26)

**Before you update**

- If you use a `compose.yaml` of your own, add `BACKUP_KEY: ${BACKUP_KEY:-}` to the environment of `app`.

**New**

- Encrypted backups. They stay unencrypted until you make a key, see [your data and backups](docs/backups.md#encrypt-the-backups).

## 1.6.0 (2026-12-26)

Changes the database.

**Before you update**

- Encrypting Personal needs an `https://` address.

**New**

- Personal can be encrypted in the browser, with a passphrase and 12 recovery words. The server never gets the key.

## 1.5.0 (2026-12-26)

Changes the database.

**New**

- My work, for pages that are not ready to share. When an account is turned off, an admin can take them over.

**Changed**

- Pages can move out of Personal, but no longer into it.

## 1.4.1 (2026-12-26)

**Before you update**

- Update soon if you run any older version, because of the security fixes.

**Security**

- Invite and reset links end when the person who made them is no longer an admin.
- Attempts to sign in are counted better, so that guessing is harder and nobody is locked out by others as easily.
- Slow requests and link previews can no longer hold up the server.

**Fixed**

- One odd file address no longer breaks an export.

## 1.4.0 (2026-12-26)

Changes the database.

**New**

- Calendar, gallery and list views for databases.

## 1.3.0 (2026-12-26)

Changes the database.

**New**

- Comments on pages, and an inbox for mentions and answers.

## 1.2.0 (2026-12-26)

**New**

- Import from Notion, from its HTML export. `MAX_IMPORT_MB` in `.env` sets how large it can be.

## 1.1.0 (2026-12-26)

Changes the database.

**New**

- Sign-in with Google, next to email and password. It stays off until you set it up.

**Fixed**

- Embeds work with every kind of YouTube link, and sites that refuse to be embedded become bookmarks.

## 1.0.0 (2026-12-25)

**New**

- The first version: nested pages with a block editor and live co-editing, databases, sharing, history, search, export, private spaces and automatic backups, in Docker.
