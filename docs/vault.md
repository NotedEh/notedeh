# How Personal is encrypted

The code is in `web/src/vault`; `server/vault.ts` stores what it makes. Only the browser's own Web Crypto is used.

## Keys

- The **master key** is 32 random bytes, made in the browser. It is stored on the server twice: locked with a key made from the passphrase, and with one made from the recovery words. Both use PBKDF2 with SHA-256, 600,000 rounds and a random salt, then AES-GCM.
- The **recovery words** are 12 random words from the BIP39 list, 132 bits.
- From the master key, HKDF makes the **data key**, which encrypts everything (AES-GCM, 256 bits), and a **proof**. The server keeps a hash of the proof and accepts a new passphrase or new words only with it, so being signed in is not enough to lock the owner out.
- The browser keeps the data key in IndexedDB until someone locks the space or signs out. It cannot be read out from there, only used.

New recovery words or a new passphrase replace a locked copy. The master key stays the same, so someone who had both an old copy of the database and the old passphrase could still open what was in it.

## Several spaces

Someone can have more than one (`vaults`), and each has a master key, words, entries and files of its own. The id of the first one is the id of the person. It is the only one that can be without encryption, and `users.first_space` says whether it is still there. The others get a random id. Names are readable for the server.

The browser has one `Personal` (`model.ts`) for each open space. `vault.ts` asks them one after another, and the server last. A page that moves from one to another is decrypted and encrypted again in the browser (`bring`), and is only removed from the old space once everything is stored in the new one.

## What is stored

Everything is in Yjs documents. One, the index, holds the tree, titles, columns, values, views, references and the list of versions. Each page has one for its text, and each older version is a document of its own. A change is encrypted and added to `vault_entries`; after 40 entries the browser replaces them by a single one. Files are encrypted one by one, and their names are in the text of the pages.

Each entry is tied to the space and the document, each file to its id. Swapped or changed ones do not open. The server could still leave out the newest entries or hand out an older state, as happens when a backup is put back.

`model.ts` answers the same `/api/` requests as the server for everything that is in Personal, so the rest of the app does not need to know where a page is.

## The size limit

`server/space-size.ts` adds up the encrypted entries and files, and refuses files that do not fit. It cannot tell a new page from other text, so the browser refuses new pages in a full space. Text gets 10 MB more than the limit, because refusing it would lose what someone just typed. After that the server refuses anything that makes the space larger. The smallest requests get another 10 MB, so that things can still be thrown away. Someone who changes their browser's code can use that room and no more. Encrypting a space that was readable before always fits.

## Turning it on, and moving out

The browser fetches the readable pages, stores them encrypted, and only then tells the server to delete them. A page that changed in between stays and is done again. Files get new ids, because backups keep one copy per id. Postgres and the disk may hold remains of deleted rows and files for a while, and older backups hold the pages until they are replaced.

A page that leaves Personal is decrypted in the browser and sent as an ordinary page, without its history.

## When Personal is turned off

`server/personal.ts` closes the spaces when the notice is over (`vaults.closed_at`). From then on the server takes no entries and files for them, and hands out what is in them only while `open_until` lasts, or when the browser says that it is about to move everything (`for=move`). The server cannot check that last part: it only knows that the owner asks. The app never shows anything on that way.

The first space of a person has their id, which has to be free for the empty one that they get when Personal is turned on again. So a closed first space gets a new id, and `vaults.sealed_as` keeps the old one, which everything in it is tied to.

`leave` in `model.ts` moves everything but the trash to My work, and changes nothing in the space. Only when the server has every page does `vault.ts` ask it to delete the space, with the proof. A try that was cut short can be repeated: pages that are there already are left out.

## What the server still knows

The names of the spaces, the number and size of documents and files, when they change, from which address, and which pages the browser turned from readable into encrypted.
