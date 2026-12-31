# Running a workspace

For whoever looks after a workspace: settings, people and what they may do, and how news reaches them.

## Admin settings

These are at the bottom of the sidebar, in tabs. Everyone sees only the tabs that they have the [permission](#roles-and-permissions) for. At first, Super Admins see all of them and Admins only **Look**, **People outside**, when the last backup was made, and who asks to read a closed Personal space:

- **General**: the name of the workspace, and the address of NotedEh.
- **Look**: a color, which can also fill the sidebar, and your logo.
- **Sign-in**: Google.
- **Notifications**: the mail server that [emails](#email) go out through, and the bots for [Slack and Discord](#slack-and-discord), each in a tab of its own.
- **Personal spaces**: how many each person can have, how large each can get, and [turning Personal off](#turning-personal-off).
- **People outside**: every [link for people outside](#links-for-people-outside), and a switch to stop them all.
- **Files and links**: the largest upload and import, and link previews.
- **Backups**: when the last one was made, how often they are made and how many are kept.
- **Activity**: how long the log is kept.

Changes take effect right away. A field that is left empty uses the value from `.env`.

The address comes from `PUBLIC_URL`. When people start using another one, such as after adding a proxy, open NotedEh there and choose **Use …** under **General**. Only the address you are using at that moment can be chosen, so a typing mistake cannot lock everyone out. If nobody can sign in any more, for example because the proxy is gone, change `PUBLIC_URL` in `.env` to an address that works and run `docker compose up -d`: whichever was changed last counts.

`TRUSTED_PROXIES`, the database password, `BACKUP_KEY`, where backups go and turning them off stay in `.env`, so that someone who gets hold of an admin account cannot change them.

The Google secret, the password of the mail server and the tokens for Slack and Discord are encrypted with a key in the data folder (`settings.key`), which is not part of the backups. After putting a backup back on another machine, enter them again.

## Roles and permissions

Everyone has one of four roles, chosen under **People**:

- **Super Admins** can do everything, always. There is always at least one: the last one cannot be turned off or get another role.
- **Admins** look after pages, people and groups. At first they cannot change what keeps the workspace running, such as its name and address, sign-in, notifications, limits and backups.
- **Members** write, share the pages that they made, and comment.
- **Externals** are [people from outside](#people-from-outside), who only open what is shared with them.

**People, Permissions** shows what each role and group may do. Super Admins change it by clicking: *allowed*, *not set* or *blocked*. Someone may do what their role or any of their groups allows, unless one of these blocks it. A block always wins, except for Super Admins. Below the table, choose a person to see what it all comes to for them, and why.

- Some things are never for members, such as managing accounts or seeing what everyone did. When a group allows these, that counts only for the admins in it. Externals can only ever write comments, delete pages, keep copies on a device and export, and at first they only write comments.
- Nobody can hand out more than they have. An admin cannot reset the password of someone who may do more, change a group that allows something the admin may not do, or leave one that blocks something.
- Which pages someone can open is not part of this. That is set on each page, under **Share**.

## People from outside

A client, a contractor or anyone else who is not on the team can have an account of their own to read and write with you. Under **People**, choose *External*, choose the day on which the account ends, and send them the invite link. NotedEh suggests 90 days, and a year is the most. For someone who only has to read a page, a [link](#links-for-people-outside) is enough.

- **What they open**: only pages that have their name on them under **Share**, or a group that they are in, with the pages inside. "Everyone" never includes them, and a page inside with settings of its own is closed to them unless it has their name or group too. They make pages only inside pages that they can edit, and cannot move a page out or let others in.
- **Whom they see**: the names of people whose name is on those pages, who wrote, commented or are in a person column there, and of everyone in a group that they were put in. They do not see email addresses, the names of groups, or who else can open a page.
- **Their own pages**: they have **My work**, and no Personal. When the account is turned off, an admin can take their My work over, as with anyone else.
- **How others know**: *External* is next to their name wherever it is shown, and a page that they can open says so under its title.
- **When it ends**: the account is turned off by itself at the end of that day. Admins who manage accounts hear about it a week before, and add 90 days with **Extend** under **People**. Nothing is deleted. Turned on again, the account gets another 90 days.

Whoever has the permission **Work with people from outside** can invite them, share pages with them and put them in groups. At first that is only for admins, and another role or group can get it under **People, Permissions**.

Versions before 1.36.0 do not know these accounts and would treat them as admins. Going back to one takes the backup from before the update, as always when an update changed the database.

Changing the role of a member to *External* closes everything that was only open to them as a member. It is not possible while they have something in Personal.

## Groups

Admins make groups under **People, Groups**, such as HR, and choose who is in them. A group can also hold other groups: whoever is in *Interns*, inside *Office*, is in *Office* too, with everything that it can open and do. A group can never be inside itself, also not through others. Under **Share** at the top of a page, choose **Only the groups and people below** and add the group with *Can read* or *Can edit*. The page is now locked: nobody else finds it, in the sidebar, search, links, databases, files or comments. The pages inside follow, so one page called HR with everything in it is enough.

- **Admins always have full access** to the workspace. No group or page setting takes that away.
- Someone who gets a page through several groups can do the least that one of them allows. Their own name on the page counts before all groups. What everyone in the workspace can do, they can do too.
- Joining or leaving a group takes effect at once, also on pages that are open.
- Someone who can only edit in a locked section cannot share a page in it with others, or move one out. That is up to whoever made the locked page, and to admins.
- Deleting a group deletes no pages, and pages that were locked to it stay locked.

## Links for people outside

Someone without an account can read a page of the workspace with a link. Make it under **Share** on the page: choose how long it works, from 7 days to a year or until it is turned off, and whether the pages inside are shared too, with those added later. At first only admins can make these links. Give a group or all members the [permission](#roles-and-permissions) to let them do it for the pages that they made. **Admin settings, People outside** can stop all links at once. It also lists every link, with when it was last opened, and turns off any of them.

- Visitors only read. They do not see comments, older versions, who worked on a page, or anything around it. A link to another page shows as not available, without its title.
- Pages inside that are only open to some stay closed, with everything in them. So do My work and Personal.
- Of a database, they get the rows that at least one of its views shows. A column that is hidden in one view is hidden from them in all, except that calendars do not count. What they do not get to see is not sent to their browser, nor what the filters are. Use **See what they see** before you pass the link on.
- People who are mentioned, or named in a column that is shown, are visible by name.
- While others can read along, **Share** has a globe on the page. Everyone who can open the page can see that.
- Anyone who gets the link can use it and pass it on. The address is a secret of its own, so it is also in the browser history of whoever opens it and in the log of a reverse proxy. Turning a link off works at once, but does not take back what someone copied.
- A link stays when the person who made it leaves. After putting back a backup, check the list: links that were turned off since then work again.

## Turning Personal off

Where all work has to stay with the workspace, an admin can turn Personal off under **Admin settings**, **Personal spaces**.

- Everyone gets notice first: 21 days, unless the admin chooses another number before starting. NotedEh shows it in the sidebar and above the pages, and tells people by [email](#email), Slack or Discord if one of those is set up. Until the end, people can open and change what is in Personal, but add no pages. The admin can call it off.
- When the time is up, pages that are not encrypted move to the My work of their owner, into a page called "From Personal", with older versions and what is in the trash. This includes accounts that are turned off.
- NotedEh cannot read encrypted spaces, so it cannot move them. They are closed: nobody can open, change or export them anymore. With the passphrase or the recovery words, their owner can move everything to My work, or delete the space without either.
- The owner of a closed space can ask to read it again. An admin allows it for 1 to 30 days, or refuses. It is for reading only: no export, no printing, no downloads of attached files. The admin does not see what is in it. Nothing can stop someone from copying text they can read, taking a screenshot, or saving a picture or PDF that their browser shows.
- Turned on again, everyone starts with an empty Personal. Closed spaces stay closed.

Admins see who still has something in Personal and how many pages or spaces, never what. A closed space is closed by the server and by NotedEh in the browser. To move a space, the browser of its owner has to get and decrypt it, so someone who changes that code could read their own pages at that moment. Nobody else can.

## Email

People see in their inbox who mentioned them, answered them, commented on a page they made or put their name in a database. With a mail server set up, they get the same by email when they are not in NotedEh.

1. Open **Admin settings, Notifications** and enter the server, the port, how it encrypts, and the user name and password of a mailbox or of your mail service. Port 587 goes with STARTTLS, 465 with TLS.
2. Enter the address to send from. Most servers only accept one that belongs to that mailbox.
3. Choose **Save and send me a test**. The settings are only saved once the server took that message.

Mail services often want a password made for apps instead of the one you sign in with, and Gmail always does. A server in your own network that takes mail without a password can be used without encryption. A server with a certificate that nobody else knows is refused.

- What someone reads in NotedEh within two minutes is not sent. After that everything waiting goes in one email, at most one in ten minutes.
- An email has names, page titles and links. Whether the text of comments is in it as well is up to the admin; the standard is no, because mailboxes are often somewhere else.
- It only goes to people who can open the page at that moment.
- Everyone chooses under their account what they get. News about their own Personal, such as that it is being turned off, is always sent.
- If the server cannot be reached, it is tried again every five minutes for a day. **Notifications** shows what went wrong.

## Slack and Discord

The same news can go to people as private messages from a bot in your own Slack workspace or Discord server. Nothing goes to a channel, because everyone there would see it. NotedEh only calls Slack and Discord, they never call it, so it can stay in your own network. The links in the messages only work for people who can reach it.

**Slack**

1. Open [your apps in Slack](https://api.slack.com/apps), choose **Create New App**, then **From a manifest**, and pick your workspace.
2. Paste the text from **Admin settings, Notifications, Slack** as JSON. It asks for three things: to write messages (`chat:write`), and to find a person by email address (`users:read`, `users:read.email`).
3. Install the app in your workspace. Copy the **Bot User OAuth Token** from **OAuth & Permissions** into NotedEh.

**Discord**

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create a new application.
2. Under **Bot**, reset the token and copy it into **Admin settings, Notifications, Discord**. The bot needs none of the options there.
3. Use the link that appears after saving to invite the bot to your server. It needs no permissions there, only to be in the same server as the people it writes to.

After that, each person connects their own account under **My account**, behind the profile button at the top right: they enter their email address in Slack or their user name in Discord, get a private message with a code, and enter that. The rules for what is sent and when are the same as for [email](#email). In Discord, someone who does not allow direct messages from members of the server cannot be reached.

Turning a bot off, or changing to another one, removes the connections that people made. A password reset removes those of that person.

## Sign in with Google

Optional, and next to email and password rather than in place of it. It needs a public `https://` address with a real domain name (`http://localhost:3000` also works, for a try). Google does not accept IP addresses or names that only exist in your own network.

1. In the [Google Cloud console](https://console.cloud.google.com/auth/clients), pick or create a project. Give the app a name and a contact address when asked.
2. Choose who may use it: **Internal** if your team is in one Google Workspace organization, otherwise **External**. NotedEh only asks for name and email address, which Google allows for everyone, without a list of test users.
3. Create a client of the type **Web application**. As authorized redirect URI, enter the address of NotedEh followed by `/api/sso/google/callback`, such as `https://notes.example.com/api/sso/google/callback`. It has to match exactly.
4. In NotedEh, open **Admin settings**, then **Sign-in**, and enter the client ID and the secret. Google shows the secret only once. NotedEh asks Google whether they are right before it saves them. A change at Google can take a few minutes, sometimes hours, to work.

`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env` work as well. What is entered in the app comes first.

A Google account does not let anyone in by itself. New people still need an invite link, and can choose Google there instead of a password. People who already have an account sign in with their password once and connect Google under **My account**, behind the profile button at the top right. NotedEh never connects accounts just because the email addresses are the same, since those of NotedEh accounts are not confirmed.

Google removes clients that nobody used for six months, after an email to you.

## Activity

Super Admins, and others with the permission, see under **Activity** who signed in, or failed to, who opened which page of the workspace, and who shared, moved, deleted, imported or exported something. Changes to accounts and settings are there as well. It can be narrowed down to a person, a page or a kind.

Everyone else has **My activity** instead, behind the profile button at the top right. It shows what they did themselves, reset links that an admin made for them, and failed attempts to sign in to their account. It never shows what others did.

- What is in Personal is never in it. For My work it says that something happened, without titles.
- Opening the same page again within an hour counts once. Text that turns up in a search, and single files, are not recorded.
- It goes back 90 days. Change that under **Admin settings**, to at least 30, or with `ACTIVITY_DAYS` in `.env`.
- Nobody can change or delete entries in the app. Whoever runs the server can.
- Everyone can read on their account page that this is kept. Check whether you also have to tell people about it yourself, because many places have rules for keeping track of what employees do.

## Version and system

The version is at the bottom of the sidebar. Click it for **About NotedEh**, where those with the permission also see since when it runs, the versions of Node and PostgreSQL, and how much space the database and the uploaded files take. NotedEh does not look for updates by itself.

## Locked out?

An admin can create a reset link for anyone who may not do more than the admin does. If no admin can sign in:

```sh
docker compose exec app node server/reset-password.ts you@example.com
```
