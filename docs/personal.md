# Encrypted Personal spaces

Until someone turns it on, Personal is private inside NotedEh, but whoever runs the server can read it in the database. **Encrypt now** under Personal in the sidebar changes that: from then on the browser encrypts titles, text, databases, history and files before they are sent, and the key never reaches the server. This needs `https://` (see [behind a reverse proxy](reverse-proxy.md)).

You choose a passphrase and get 12 recovery words. The passphrase opens Personal in a new browser, where it stays open until you lock it or sign out. The words open it when you forgot the passphrase. **Without both, the pages are gone.** No admin, password reset or backup brings them back.

What is different in an encrypted Personal:

- No comments. Those that were there become text at the end of the page.
- Search and export happen in the browser. The words you search for still go to the server, which looks through the other pages.
- A bookmark still asks the server for the title and picture of the linked site.
- A page that moves to My work or the workspace is no longer encrypted. Only its current version moves. Its history is deleted.

## Several Personal spaces

An admin can let each person have up to five, under **Admin settings**. The standard is one. People add theirs on their account page. Each added space has a name, a passphrase and recovery words of its own, and is encrypted from the start. Names are not encrypted, so that you can tell locked spaces apart.

- Lost the passphrase and the words? Keep the locked space in case they turn up, and go on in a new one.
- Pages move between your open spaces with their history. The browser encrypts them again with the key of the other space.
- A lower limit later takes no space away from anyone.

## How large a Personal space can get

Each can hold 50 MB: text, history and files together. An admin can change that under **Admin settings**, for everyone at once and from 10 MB. People see on their account page how much theirs holds.

- A full space takes no new pages and files. What is there can still be read, changed, moved out and deleted. While it is full, it keeps no new versions in the history.
- Nothing is ever deleted because of the limit, also when a space was larger before. It only cannot grow.
- There is room again after pages are deleted from the trash for good, or moved to My work or the workspace.

## Delete a Personal space

**Delete this space** on the account page removes a space with all its pages, files and history. Only its owner can, with the password they sign in with and the name of the space. It works without the passphrase. Nothing brings the pages back, except an older backup of the whole installation. Whoever deletes their only space gets a new, empty one.

What it does not hide: how much there is, how large it is and when it changed. Backups made before still hold the pages as they were, until newer ones replace them. And whoever runs the server could change NotedEh itself to pass on a passphrase as it is typed. [How it works](vault.md) has the details.
