# Using NotedEh

## Who can see what

The sidebar has three sections. Clicking a page opens it, and also folds or unfolds the pages inside it. The arrow next to it does that without opening the page.

**Workspace** is shared: new pages there are open to everyone. **Share** at the top of a page limits it to reading, or to certain people; pages inside it follow along unless they have settings of their own. The person who made a page and admins can change this. Admins can always open every page in the workspace.

People from outside the team have *External* next to their name. They only open pages that were shared with them by name or through a group, and such a page says "People from outside can open this page" under its title. How to invite them is in the [guide for admins](admin.md#people-from-outside).

**My work** is for work that is not ready to share. Colleagues and admins cannot open it, but it belongs to the workspace. An admin who turns off the account is asked whether to move these pages to their own My work, where they arrive in a page called "Work of" and the name. It can also be done later, as long as the account is turned off. Admins see how many pages there are, not which. When the account is turned on again, pages that were taken over stay with that admin.

**Personal** is only for its owner, who can also [encrypt it](personal.md). Admins cannot open, list or recover those pages in NotedEh, and turning off an account does not hand them over. Only when an admin [turns Personal off](admin.md#turning-personal-off) for everyone, after a notice, does this change. Pages can move out of Personal, but nothing moves from the workspace or My work into it, so shared pages cannot be taken out of a handover that way. This does not stop anyone from copying text or exporting pages they can open.

A page that moves from Personal to the workspace is not shared by that. It lands at the top level, with what is inside it, and only the person who moved it and admins can open it. The page and the sidebar say "Moved from Personal by" and the name, until that person or an admin shares it under **Share**. Admins can read it right away, and are told about it once per move, also outside the app if they want.

Two limits apply to both private sections. An admin can create a password reset link for an account and sign in with it (its owner would be signed out everywhere, and neither their old password nor a connected Google account would work any more). And whoever runs the server can read the database, because pages are not encrypted.

## Blocks

Type `/` on a page for everything it can hold. **Info**, **Warning** and **Important** make text stand out, each in a color of its own. Click its icon to change one into another. Columns and tabs are added there too. A **synced block** shows the same text in several places, and can be edited in each of them. It belongs to the page it was made on, so only people who can open that page see it elsewhere.

A picture can be added from a link as well: to the picture itself, to the page it is on, or straight from Google's or Bing's search for pictures. NotedEh saves a copy, so it stays when the original goes away. If the site does not give it to NotedEh, the picture is shown from there, or the link becomes a bookmark.

Bookmarks ask the linked site for its title and picture, from the server and only at public addresses. Turn this off under **Admin settings** to keep NotedEh from contacting other sites, also for pictures. Embeds load from their own site in the browser of whoever looks at the page. A site that refuses to be embedded becomes a bookmark instead. With link previews off NotedEh cannot tell, and then the frame stays empty or shows an error.

## Databases

Make one with the table button next to a section in the sidebar, or type `/database` on a page. Every row is a page of its own. Rows are not listed in the sidebar. Columns can hold text, numbers, choices, tags, dates, people, checkboxes, links, files, and references to rows of another database (or the same one). A reference adds a matching column on the other side.

The **+** next to the views adds a table, board, list, gallery or calendar. A calendar places rows by a date column; drag a row to another day, or in from the ones without a date below. A gallery shows the first picture on each row's page, or one from a file column. Choose which under **Columns**.

Views, with their filters and sorting, are shared by everyone who can open the database. **History** at the top of a row shows what its columns held before and can set a value back. A deleted column keeps what it held and can be brought back from the **Columns** menu. Changing the type of a column leaves a deleted copy there with the old values.

## Templates and copies

**Duplicate**, under the dots of a page, copies it with everything inside: pages, databases, files. Links between them lead to the copies. Comments and history stay with the original, and a closed page stays closed.

**Use as template**, in the same menu, offers a page on every new, empty page, to everyone who can open it. To keep a template to some people, share it like any page. Starting from one is only possible while a page is empty, so it never overwrites anything.

A database has templates of its own under **From template**: rows with their values and what is on their page. They are not shown among the rows. Templates in Personal are only offered in that same Personal.

## Page width

Text keeps to a comfortable reading width. For pages with wide tables or columns, the arrows at the top of the page use the whole window. The choice belongs to the page, so everyone who opens it sees the same. Databases always use the whole window.

## Search

**Search** in the sidebar, or Ctrl+K (⌘K on a Mac), looks through titles, text and database columns. It only shows what you can open.

## Links to other pages

Links to pages of NotedEh show the icon and the title of the page, and look different from links to other sites. Pasting the address of a page makes one. With words selected, those words become the link.

## Backlinks

**Linked from**, under the title of a page, lists the pages that lead to it: with a link, a mention, a database or a synced block, or by its address. Everyone only sees the pages that they can open, and is not told that there are others. What an encrypted Personal links to is worked out in the browser and never reaches the server.

## Page addresses

A page in the workspace has its title in its address, such as `/page/holiday-plan-7k3x9q2mf`. Only the code at the end counts. When the page gets another title or moves, links that were shared or typed before keep working, and the address bar shows the new one. Older addresses with a long id work too.

Pages in My work and Personal only have the code, because addresses end up in the log of a reverse proxy. An address does not let anyone in: whoever opens it has to sign in and be allowed to see the page.

## Comments and the inbox

Select words on a page and choose **Comment**, or press Ctrl+Shift+M (⌘⇧M). The button at the top of a page or database shows all its comments and takes comments about the whole page. Whoever can open a page can comment on it, unless their [permissions](admin.md#roles-and-permissions) say otherwise, answer and resolve, also with view-only access. People change only their own comments. Whoever made the page and admins can delete those of others, but no admin sees anything of someone's My work or Personal.

A comment stays with its words while people edit around them. Once the words are gone, the comment stays in the list and says so.

The **Inbox** tells you when someone mentions you on a page or in a comment, answers in a conversation you are part of, comments on a page you made, or puts your name in a person column. It can also show these on your device while NotedEh is open in a tab, if you use NotedEh over `https://` or on `localhost`. Email and private messages in Slack or Discord come on top of that, when an admin [set them up](admin.md#email). Choose which ones you get under **My account**. News older than 90 days goes away.

## Working offline

NotedEh keeps working without a connection, on an airplane for example. This needs `https://` (see [behind a reverse proxy](reverse-proxy.md)) or `localhost`, and the browser has to have opened NotedEh once before.

On the device are the last 50 pages that someone opened there, the names of all pages in the sidebar, and pages marked with **Keep offline** in the menu at the top of the page, with everything inside them. The text of an unlocked encrypted Personal is there too, still encrypted. Its pictures and files are not. **My account, Working offline** shows what is kept and how much room it takes, and takes it off again.

Without a connection you can read and change these pages, write in databases, make, move and delete pages, add pictures and comments. All of it is kept on the device, also when the browser is closed, and is sent when the connection is back. Not possible offline: new databases, columns and views, sharing, exports, and everything in the settings.

When others changed the same page meanwhile, NotedEh puts both together and asks only where it has to:

| | Fits together by itself | You decide |
|---|---|---|
| Text | Different paragraphs | Both changed the same paragraph, or one changed what the other deleted |
| Pictures and files | New ones | Both replaced the same one, or one replaced what the other deleted |
| Databases | Different cells, the same value twice, added people, tags and pages | Two different values in one cell |
| Pages | New ones, a title or place that only one side changed | Both changed the title or place, or one deleted what the other changed |
| Comments | Always | Never |

The questions wait under **Changes to look at**, for as long as you like. Until then, the page shows what the others wrote. For a paragraph you see who changed which words, read it with the text before and after it, and can still change it before it goes on the page. The version you wrote offline is always in the history of the page. If your answer changes what someone else wrote, they find a note in their inbox.

If the device is full, the page says **Offline, not kept yet** at the top. Leave the tab open then, and make some room. A file that the server does not accept, for example because it is too large, also waits under **Changes to look at**, where you can save it.

Copies are deleted when you log out, and when the device had no connection for 14 days. Pages that were closed to you meanwhile go away at the next connection, and what you had written on them can be put on a new page. Who may keep copies is a [permission](admin.md#roles-and-permissions).

## About a page

Under the title is who made the page and who changed it last. The small **i** next to it has the exact times. An imported page has a note on top instead: where it is from, who imported it and when, and who made it there if the export says so. Anyone who can edit the page can put that note away, for everyone. The same stays under the title.

## Profiles

Click someone's name, in the information about a page, in a comment or where they are mentioned, to see their profile: what they wrote about themselves, what time it is where they are, and the pages they worked on. Your own is under **My profile**, behind the profile button at the top right, where you can write up to 500 characters about yourself and choose a time zone. Both can stay empty.

- The list of pages only has pages in the workspace that the one who looks can open, newest first. My work and Personal are never in it. Pages that someone only imported are not in it either.
- Everyone on the team sees the email address. [People from outside](admin.md#people-from-outside) see only the names of those they work with. The list of all people is only for those who manage accounts or groups.

## Languages

NotedEh speaks English (Canada, United States, United Kingdom), French (Canada), Spanish (Latin America) and German: menus, messages, notifications, emails, and how dates and numbers are written. What people write is never translated.

- **Admin settings, General** has the language of the workspace. Everyone sees NotedEh in it, also on the sign-in page and in emails. Whoever sets NotedEh up in a browser that speaks another language than Canadian English chooses that one with it.
- Everyone can choose another one for themselves under **My account**.
- As long as nobody chose one for the workspace, the language of the browser counts if NotedEh has it, or one close to it, such as French (Canada) for French from France. Emails are in Canadian English then.
- Words that go into pages, such as the first column of a new database or "(copy)", are in the language of whoever made it. They are normal text from then on.
- The log of the server, the words that find an emoji and the recovery words of Personal are English in every language.

If a text sounds wrong in your language, [the guide to translations](translations.md) shows how to change it.
