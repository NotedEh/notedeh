# Adding and translating text

NotedEh speaks English (Canada, United States, United Kingdom), French (Canada), Spanish (Latin America) and German. That goes for everything the app says itself: menus, buttons, messages, notifications and emails. What people write is never translated.

There are no made-up names for texts to keep track of. You write the American English text in the code, right where it is used. The same text is the key in the lists in `shared/i18n`, one file for each language:

```tsx
<button type="button">{t('Keep offline')}</button>
```

```ts
// shared/i18n/de.ts
"Keep offline": "Offline behalten",
```

## Add a text or a menu item

1. **Write it in English in the code**, inside one of the functions [below](#which-function). In a component, `import { t } from './i18n.ts'`.
2. **Ask what is missing**, once for each of the three languages. What it prints is ready to be pasted and filled in:

   ```sh
   node scripts/texts.ts de
   node scripts/texts.ts es-419
   node scripts/texts.ts fr-CA
   ```

3. **Fill them in** in `shared/i18n/de.ts`, `es-419.ts` and `fr-CA.ts`, next to related texts. Everything in braces such as `{name}` and every tag such as `<a>` has to be in the translation too, in any order.
4. **Add British and Canadian spelling** to `en-GB.ts` and `en-CA.ts`, only when it differs from the American: color and colour, license and licence.
5. **Check it.** Without a language, this looks at all of them, and also finds texts that were written without a function and translations that nothing uses any more:

   ```sh
   node scripts/texts.ts
   ```

   `npm test` does the same check, so a missing translation does not get into `main`.
6. **Look at it in the app.** Choose the language under **My account**. German and French are often a third longer than English, so see whether buttons and menus still fit.

When you change an English text, its key changes too. Change it in every list, and look at whether the translations still say the same.

If you don't speak a language, don't leave its text out. Put in your best try, and ask someone who speaks it to look at that line in the pull request.

## Which function

| For | Write |
|---|---|
| A text | `t('Settings')` |
| A text with something in it | `t('Move to {name}', { name })` |
| A number that changes the words | `tn(count, '1 page', '{count} pages')` |
| A sentence with a link or bold words in it | `rich('Change it under <a>My account</a>.', { a: (inside) => <a href="/settings">{inside}</a> })` |
| The same with a number | `richN(count, '<b>1 page</b>', '<b>{count} pages</b>', { b: … })` |
| A list of names | `listOf(names)`, which gives "a, b and c" in each language |
| A text in a list outside of a component | `say('The largest file')` marks it, and `t()` around it translates it where it is shown |
| An error from the server | `throw new HttpError(400, 'Use the ports {ports}.', { values: { ports } })`, in English: the browser translates it |
| Anything else that the server writes, such as an email | `speakerOf(person).t('…')`, in the language of whoever reads it |

- **Never put a sentence together from pieces.** `t('Moved by') + name` cannot be translated, because other languages have another order. Use one text with `{name}` in it.
- **Write whole texts, not variables.** `t(kind)` works only if every text it can be is marked with `say()` somewhere, or the check does not find it.
- **The same word with two meanings** gets a note behind two bars: `t('Open||a verb')`. People only see what is before the bars, and each meaning has its own line in the lists.
- **Dates and numbers** follow the language by themselves when they go through these functions, or through `Intl` with `language()`.

## Correct a translation

Look for the words in the file of the language, such as `shared/i18n/fr-CA.ts`, and change what is after the colon. Where two texts are in brackets, the first is for one and the second for more:

```ts
"{count} pages": ["{count} page", "{count} pages"],
```

Claude wrote the French, Spanish and German texts, and nobody who grew up with these languages has read through all of them yet. The tone they have in common:

| Language | People are addressed as | Watch out for |
|---|---|---|
| French (Canada) | « vous » | No space before ? and !, but one that does not break before : and inside « ». "Courriel", not "e-mail" |
| Spanish (Latin America) | «tú», and "ustedes" for several people | Words that are used in all of Latin America |
| German | „du“ | Wording that leaves nobody out, where that reads well |

Pick the words that the list already uses for things such as *workspace*, *page* and *My work*, so that they have the same name everywhere.

## Add a language

1. Add it to `LANGUAGES` in `shared/i18n.ts`, with its name in the language itself.
2. Make its file in `shared/i18n`, starting from one that exists.
3. Add that file to the lists in `web/src/i18n.ts` and `server/language.ts`.
4. The menus that come with the editor have words of their own. Add a file in `web/src/editor/words` and its line in `web/src/editor/words.ts`. The names of the groups of blocks have to be the same as in `shared/i18n`.
5. Run `node scripts/texts.ts` with the new language until nothing is missing.

A language with more than two forms for numbers, such as Polish, or one that is written from right to left, needs changes in the code first.

## What stays in English

The log of the server, the words that find an emoji, and the recovery words of Personal.
