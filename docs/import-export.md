# Import and export

## From Notion

1. In Notion, open **Settings, General, Export all workspace content**. For a part of it, open a page and choose **Export** in its menu.
2. Choose the format **HTML**, include subpages, and download the ZIP file.
3. In NotedEh, open **Import** at the bottom of the sidebar, choose where the pages go and add the ZIP file. Admins import into the workspace or My work. Members import into My work, and can move pages to the workspace from there, unless they get the [permission](admin.md#roles-and-permissions) for the workspace. Nothing can be imported into Personal, so that shared pages do not end up out of reach.

Pages keep their nesting, text, files and links to each other. Databases keep their rows, columns and references. Everything lands in one new page, *Imported from Notion*, which also lists what is different from Notion and on which pages. Move that page to the trash to take the import back.

What does not come along: comments, page history, sharing, cover pictures, and database views and filters. Formulas and rollups become the value they had. A date with a time or an end keeps those in a text column next to it. People are matched by name with the accounts in NotedEh, so invite your team first.

## From Outline

1. In Outline, open **Settings, Export** as an admin. For one collection, choose **Export** in its menu.
2. Choose the format **JSON**, include attachments, and download the ZIP file. Include private collections if you want those too.
3. Add the ZIP file in NotedEh, in the same place as one from Notion.

Every collection becomes a page, with its documents inside it in the same order. Text, tables, pictures, Mermaid diagrams, attached files, and links and mentions between documents come along. Each page says who made it in Outline and when ([more](using.md#about-a-page)). Everything lands in one new page, *Imported from Outline*, which also lists what is different and on which pages.

A private collection stays closed: in the workspace, only admins can open it until someone changes that under **Share**. The export does not say who it was shared with. A collection that others could only read stays that way. An import into My work is only open to whoever made it. Moving it to the workspace opens it to everyone there, private collections included, until you change that under **Share**.

What does not come along: comments, document history, templates, drafts and archived documents. Text in a Mermaid block that is not a diagram becomes a block of code. Outline shows nothing for it, so a page can hold text that you had not seen there. A drawn page icon becomes the emoji that is closest. A picture that Outline showed from an address, and is not in the export as a file, keeps loading from there, so look for it in the list of differences before you turn Outline off. Outline can export a single document only as Markdown or HTML, and those cannot be imported.

## Markdown and CSV

Many apps can save pages as Markdown, and keep notes as Markdown files to begin with. Under **Import**, add one Markdown (`.md`) or CSV file, or a ZIP file with a folder of them.

- Each Markdown file becomes a page. Its title is the heading at the top, or else the name of the file.
- Folders become pages with the files inside them. If there is a page with the name of the folder next to it, or a `README.md` or `index.md` in it, that is the page of the folder.
- Each CSV file becomes a database, with the first column as the name of each row. What the other columns hold is worked out from what is in them: numbers, dates, choices, checkboxes, links, people or text. You can change it in the menu of a column.
- Pictures and other files in the ZIP come along when a page shows them or links to them. The list of differences names the ones that were left out.
- Links between the files keep working, also those in double square brackets (`[[Page]]`) that Obsidian and others use. Callouts, equations, Mermaid diagrams, footnotes and checklists come along too.

An export from NotedEh can be imported the same way, for example to bring pages from one installation to another. It does not hold everything: colors, columns, tabs, toggles, comments, page history, sharing, and the views and filters of databases are not in it, and references between databases become text. To move a whole installation, use a backup.

If you come from Notion or Outline, use the exports described above, which keep much more than Markdown. A Markdown export from Notion is refused for that reason.

## Size of an import

A file can be up to 2 GB, and a single page of Markdown up to 10 MB; change that under **Admin settings**. A proxy in front of NotedEh needs to allow uploads of that size too. An import needs free disk space of up to about three times the ZIP file while it runs.

## Export

The download button at the top of a page gives a ZIP with the page and everything inside it: Markdown for pages, CSV for databases, and the uploaded files. The whole workspace, My work and Personal can be exported from **My account**, behind the profile button at the top right. At first only admins can export pages of the workspace and My work, which is a [permission](admin.md#roles-and-permissions). Everyone can export their own Personal. This keeps people from taking everything along in one go, but whoever can read a page can still copy its text, save its files or print it. The same button prints a page or saves it as PDF.

An export is for reading and for moving elsewhere. It does not hold everything, so to keep or move a whole installation use a [backup](backups.md).
