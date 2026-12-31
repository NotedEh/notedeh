# Databases

A database is a page with `kind = 'database'`, and its rows are the pages directly inside it. That is why sharing, history, trash, files, private spaces and links work for rows without extra code. An import can create a database by adding pages and filling in the tables below.

| Table | Holds |
|---|---|
| `database_columns` | Name, type, order, and the options of select and tag columns |
| `pages.cells` | What a row holds: `{ "<column id>": value }`. Empty cells are absent |
| `row_links` | References |
| `database_views` | Tables, boards, lists, galleries and calendars, with filters, sorting, hidden columns and widths |
| `row_changes` | What cells held before, who changed them and when |

## Values

| Column type | Value |
|---|---|
| `text`, `link` | Text |
| `number` | Number |
| `checkbox` | `true`, or absent |
| `date` | `"2027-01-05"` |
| `select` | The id of an option |
| `multiselect` | A list of option ids |
| `person` | A list of user ids |
| `file` | A list of `{ "url": "/files/...", "name": "..." }` |

`shared/database.ts` checks these on the server and is the place to add a type.

## References

A reference is a pair of columns, one in each database, that share a `relation_id`. The one with `side = 'a'` reads `row_links` from `a` to `b`, the other one from `b` to `a`. So there is one record of each link, and the two sides cannot disagree. Linked pages that a person may not open are left out of what they are sent, and their edits do not remove those links.

## History and deleted columns

Every change to a cell adds an entry to `row_changes`. Changes by one person to the same cell within 10 minutes become one entry, and one that ends where it started is removed. Entries also keep the value as text, so that they stay readable after an option or column is gone. A reference is recorded on both sides. Pages that the reader may not open are left out.

Deleting a column only sets `deleted_at`; its values stay in `cells` and `row_links` until someone deletes it for good. Changing its type leaves a deleted copy with the old values, marked with `converted_to`. Code that reads columns must leave out the ones with `deleted_at`.

## Views

`config` holds the same settings for every type (`ViewConfig` in `shared/database.ts`); each type uses the ones it knows. A calendar places rows by the date column in `dateBy`. A gallery takes its pictures from the file column in `cover`, or from the first image on each page. Rows do not carry that image, so galleries ask `/api/databases/<id>/pictures` for the ones on screen.

## Live updates

A database has its own live channel, under its page id. The server sends the ids of rows that changed, never their content, and each tab then fetches those rows with its own user's rights. Rows are kept out of the page tree, which every tab loads in full. Tabs look up the ones they show with `/api/lookup`.
