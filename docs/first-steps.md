# Your first ten minutes

From a NotedEh that was just started to a page that someone else reads. You need the terminal once, and the browser for the rest.

## 1. Open the setup link

NotedEh writes a one-time link to its log when it starts for the first time:

```sh
docker compose logs app
```

Open the link, give the workspace a name, and make the first account. It belongs to a Super Admin, who can do everything. The name of the workspace, its language and its look can be changed later under **Admin settings**.

If the link does not open from another computer, `PUBLIC_URL` in `.env` is still `localhost`. Set it to the address of the machine, run `docker compose up -d`, and take the link from the log again.

## 2. Write a page

**Create the first page** is in the middle of the empty workspace. Give it a title and start writing. Everything is saved while you type.

Type `/` on an empty line for everything a page can hold: headings, checklists, tables, pictures, files, callouts, columns and more. Type `@` to mention a person, a page or a date.

## 3. Make a list of things to do

Click the table button next to **Workspace** in the sidebar for a database. Add a few rows, and columns such as a date and a person. The **+** next to the views shows the same rows as a board, a calendar, a gallery or a list.

Every row is a page of its own. Open one to write down more than fits in the table.

## 4. Invite someone

Open **People** at the bottom of the sidebar, choose what the person may do, and make an invite link. Send it to them however you like. It works once, and they choose their own password.

- **Members** write and share. That is right for nearly everyone on the team.
- **Admins** also look after people, groups and every page of the workspace.
- **External** is for someone from outside, who only sees the pages that you share with them. [More about them](admin.md#people-from-outside).

Open the same page together. You see each other's cursor and what the other one writes.

## 5. Decide who sees what

New pages in **Workspace** are open to everyone on the team. **Share** at the top of a page limits it to reading, or to some people and groups. The pages inside follow.

**My work** is for what is not ready yet: colleagues and admins cannot open it. **Personal** is only yours, and you can [encrypt it](personal.md).

## 6. Before others depend on it

- Give NotedEh an `https://` address as soon as anyone opens it from another device: [Behind a reverse proxy](reverse-proxy.md). Encryption and working offline need that too.
- Put the [backups](backups.md) on another disk, and encrypt them.
- Bring along what you have: [Import and export](import-export.md).
