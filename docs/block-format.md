# Block format

A page's content is a JSON list of blocks in `pages.content`. For live editing the same content is also kept as a [Yjs](https://yjs.dev) document in `pages.ydoc`, which is the one that counts once it exists; `content` is then a readable copy, refreshed on every save. Anything that writes this format can create pages the editor will open: leave `ydoc` empty and it is made from `content` when the page is first opened.

```json
{
  "id": "any string that is unique within the page",
  "type": "paragraph",
  "props": {},
  "content": [{ "type": "text", "text": "Hello", "styles": { "bold": true } }],
  "children": []
}
```

`children` holds nested blocks. Server and editor share the definition of NotedEh's own types in `shared/schema.ts`. Types they do not know cannot be converted. Raise `SCHEMA_VERSION` there whenever a block or inline type changes, so that tabs running the older app are asked to reload instead of damaging pages.

## Block types

| Type | Props | Content |
|---|---|---|
| `paragraph` | | inline |
| `heading` | `level` 1 to 6, `isToggleable` | inline |
| `bulletListItem`, `toggleListItem` | | inline |
| `numberedListItem` | `start` | inline |
| `checkListItem` | `checked` | inline |
| `quote` | | inline |
| `callout` | `kind`: `info`, `warning` or `important`; `icon`, an emoji from before there were kinds (`shared/callout.ts`) | inline |
| `codeBlock` | `language` | plain text |
| `divider` | | none |
| `table` | | `{ "type": "tableContent", "columnWidths": [120, null], "headerRows": 1, "headerCols": 1, "rows": [{ "cells": [cell, ...] }] }`. A cell is inline content, or `{ "type": "tableCell", "content": inline, "props": { "colspan", "rowspan", "textAlignment" } }`. As in HTML, a row leaves out the places that a merged cell covers |
| `image` | `url`, `name`, `caption`, `showPreview`, `previewWidth`, `textAlignment`; `beside` puts the text after it next to it | none |
| `file` | `url`, `name`, `caption` | none |
| `video`, `audio` | `url`, `name`, `caption`, `showPreview`; video also `previewWidth` | none |
| `pdf` | `url`, `name`, `height` | none |
| `bookmark` | `url`, `title`, `description`, `image`, `icon` | none |
| `embed` | `url` (as the person gave it), `height` | none |
| `equation` | | TeX |
| `diagram` | | the source of a Mermaid diagram |
| `tableOfContents`, `breadcrumb` | | none |
| `columns` | | none; holds two or more `column` blocks |
| `column` | `width`, relative to the others | none; holds blocks |
| `tabs` | | none; holds `tab` blocks |
| `tab` | `title` | none; holds blocks |
| `synced` | `pageId` (see below) | none |
| `pageLink` | `pageId` | none |
| `database` | `databaseId`, `viewId` (the view to show first, or empty) | none |

Text blocks also take `textColor`, `backgroundColor` and `textAlignment`.

## Inline content

- Text: `{ "type": "text", "text": "...", "styles": { } }`, with the styles `bold`, `italic`, `underline`, `strike`, `code`, `textColor` and `backgroundColor`
- Link: `{ "type": "link", "href": "...", "content": [text, ...] }`
- Person: `{ "type": "person", "props": { "userId": "...", "name": "..." } }`; `name` is shown when the account no longer exists
- Page mention: `{ "type": "pageMention", "props": { "pageId": "..." } }`
- Equation: `{ "type": "math", "content": [text] }`, holding TeX
- Date: `{ "type": "date", "props": { "date": "2027-01-05" } }`

## Synced blocks

The text of a synced block is a page of its own with `kind = 'synced'`, inside the page it was made on. Every copy is a `synced` block with that page's id. Rights, live editing and history come from the page around it. These pages are left out of the page tree and cannot be moved or deleted by themselves.

## Where a page is from

`pages.origin` says who made an imported page and when: `{ "from": "Outline", "by": "...", "at": "...", "changed": "..." }`. `pages.origin_user` is that person's account here, if the export had its email address. Both are only shown.

## Search and export

`pages.body` holds the words of a page (`shared/text.ts`) and is refreshed on every save. Search uses `search_text`, which Postgres makes from it. Anything that writes `content` directly should fill in `body` too. `shared/markdown.ts` turns blocks into Markdown. A new block type needs a line there, and in `server/content.ts`.

## Files

Uploaded files have the URL `/files/<id>/<name>` and a row in the `files` table. The file itself is at `<DATA_DIR>/files/<first two characters of id>/<id>`.

## Imports

`server/import/` holds the imports from Notion and Outline, and of Markdown and CSV files. `import.ts` takes the file, finds out where it is from, runs the import and saves everything in one transaction. `notion.ts`, `outline.ts` and `markdown.ts` work out the pages and their nesting, and hand over a plan (`plan.ts`). `notion-blocks.ts`, `outline-blocks.ts` and `markdown-blocks.ts` turn the text of a page into blocks. The Outline import was written from the shape of its export, and holds none of Outline's code. The ZIP, HTML and date readers next to them know nothing of Notion's pages, so another import can use them too. `csv.ts` works out the kind of a column from its values. Exports of NotedEh say what they are in the comment at the end of the ZIP file (`EXPORT_MARK`), and then keep their order and leave marks of other apps alone. `test/markdown-import.test.ts` exports pages and imports them again, so a new block type belongs in there.

## Comments

Comments are not part of a page's content, because people who can only view a page can write them too. They are in the tables `comment_threads` and `comments`. A thread about certain words has an `anchor`, two [relative positions](https://docs.yjs.dev/api/relative-positions) in the live document, and a `quote`, the words as they were. The editor marks the words by their anchor. If that no longer leads anywhere, for example after a line became a heading or an older version was restored, it looks for the quote instead. In the text of a comment, a person is `@[user id]`.
