# Transaction search: design

## Context

Today the Month screen shows one month at a time, filtered only by Type and Category. To find an older entry you have to page month by month and scan the list.

The user wants a search bar for all three of these (their answers):
- **Find an entry to fix:** results need the usual edit and delete buttons.
- **Total what matches:** for example, how much went on fuel.
- **See when it happened:** results grouped by month and day, newest first.

Decisions:
- **Where:** a search box on the **Month screen**. It searches **all months**. Clearing it goes back to the month you were on. (The other options were "this month only" and "a new Search tab".)
- **What it matches:** **notes**, **category and sub-category names**, and **amounts**.

## Design

**Matching** (new pure module `js/search.js`, testable in Node like `loans.js` / `money.js`):
- `searchTransactions(transactions, cats, query, decimals)` returns the live (not deleted) matches, newest first (date, then `createdAt`). An empty or blank query returns `[]`.
- Normalising: the query and the text are lower-cased and accents are dropped (`normalize('NFD')`, combining marks removed), so "cafe" finds "Café".
- The query splits on spaces, and **every word must match** (AND). For example, "fuel town" finds Transport › Fuel entries with "boda to town" in the note.
- A word matches if:
  - it appears inside note + main name + sub name (from `schema.labelFor`), **or**
  - it parses as an amount (`money.parseAmount(word, decimals)`: "30000", "30,000", "1,250.50") that **exactly** equals the transaction's amount, ignoring sign (refunds are negative).
- Numbers still match note text too, so "invoice 2024" works.
- Hidden categories are still searched (their entries still exist).

**Month screen** (`js/app.js`):
- The search box sits at the top of Month, above Open loans:
  - an `<input type="search">` in a `<form role="search">`, with a search icon and our own ✕ clear button;
  - Tailwind's arbitrary variant hides the browser's built-in ✕, so `index.html` isn't touched;
  - placeholder "Search notes, categories, amounts"; `enterkeyhint="search"`, `autocomplete/autocapitalize/spellcheck` off.
- **The box is never re-rendered while you type** (that would lose the cursor and break phone keyboards mid-word):
  - `renderMonth()` draws a shell once (search form + `#month-body`), then re-renders only `#month-body` inside `withFocus`.
  - Typing sets `ui.query`, and the body re-renders after a 150 ms pause.
  - Enter blurs the box (closes the phone keyboard) instead of submitting.
  - Escape or ✕ clears it and returns to the month view.
- **While searching**, the body replaces the month nav, tiles, filters and Open loans with:
  - `<h2 id="h-month">Search results</h2>` (keeps the section's label), and a live line: "12 matches in 4 months", or "No transactions match "xyz"."
  - **Totals of the matches**: `schema.summarize(matches, cats, book)` with the loan book built from *all* live transactions, so loans follow the standard treatment (only a repayment's cost share is spending). These are shown with `tileHtml`, but only for non-zero figures: Income, Expenses (excl. savings), Savings & investments, Borrowed, Repaid. No net balance.
  - The list is grouped **month heading → day heading → rows**, using the same `rowHtml` (category, loan tag, note, amount, edit, delete). The day markup moves into a shared `dayListHtml(items, cats, book)` that `monthHtml()` uses too.
  - Lists are capped at the newest **200** rows. Above that: "Showing the newest 200 of 1,234 matches. Add another word to narrow it down. The totals cover all of them."
- **Existing wiring is reused:** `wireMonth`'s click handler already handles `edit-tx` / `delete-tx` / Undo. After an edit or delete, `renderAll → renderMonth` redraws the results with the search still active.
- **Kept and cleared:**
  - `ui.query` lives in memory only and survives switching tabs.
  - `teardownLedger()` clears it on lock, because a query can hold private text.
  - Privacy Mode masks every amount and total through the existing `amountHtml()`. Amount search still works there, because you typed the amount yourself (my call).
- New icons in `ICONS`: `search`, `x`.

**Non-goals:** date search, exporting the results, saved searches, combining the search with the Type and Category filters (they are hidden while searching; typing a category name covers it), fuzzy or partial-amount matching.

## Approaches

- **Month screen, all months (chosen).** One search box where the list already lives; results span every month, with totals.
- **Month screen, this month only.** Cheapest, but finding an old entry still means paging month by month.
- **A new Search tab.** Same results, but a fifth tab in the bottom bar for something the Month screen can hold.

## Status

Approved 2026-12-12.
