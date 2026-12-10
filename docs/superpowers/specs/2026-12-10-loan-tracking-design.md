# Loan tracking: design + plan

## Context

Today a loan is logged as income (Other Income → Loans) and repayments as spending (Debt Payments → …), but nothing links them. The app can't say what's still owed, when it's due, or what the loan cost. Also, borrowed money inflates that month's income, and repaying it inflates the next month's spending.

The user's loans: you receive money, the lender states the **amount payable** (principal + their charge), and it is **due one month later**.

The user wants:
- how much is still owed
- what's due and when
- what the loan really cost

Accounting treatment: the standard way, as the user asked:
- Borrowed money is not income.
- Repaying the amount borrowed is not spending.
- Only the extra (payable − received, the charge) counts as spending, in the month it is paid.
- Payments cover the charge first, then the amount borrowed, as lenders apply them.

## Approaches (user picked A)

- **A. On transactions (chosen).** The loan is the existing income entry, with two new fields. A repayment is a Debt Payments entry that points to it. Backups, import/merge, undo, encryption and sync carry the fields with no server change.
- **B. Separate loan records.** Cleaner if lending or installments come later. But it needs a new record type in backups, import/merge and sync, plus a migration of the live Supabase table, whose `kind` CHECK only allows four kinds. Several times the work.

## Design

**Data** (two optional fields on the transaction; `js/store.js` header comment updated):
- Loan entry: an `income` tx with `loan: { payable, dueDate }`. `amount` is what was received. `payable` is an integer in minor units, ≥ amount. `dueDate` is a real date ≥ `date`.
- Repayment: an `expense` tx with `loanId`, the id of the loan entry. Amount > 0.
- Category flags, following the `requiresNote`/`isSavings` pattern:
  - `isLoan` on the sub `inc.other.loans`
  - `repaysLoans` on the main `exp.debt`
  - Schema v2→v3 migration sets both on existing trees; `defaultCategories()` includes them; `sanitizeCategories`, `mergeCategories` and `resetToDefaults` keep them.
- Old Loans/Debt entries without these fields stay as they are and keep counting as income/spending, as agreed. Editing an old Loans entry and filling in the fields turns it into a tracked loan.

**Loan maths** (new pure module `js/loans.js`, testable in Node like `money.js`/`backup.js`):
- `buildLoans(transactions)` covers all live transactions. Each loan gets: received, payable, cost = payable − received, cost %, repayments sorted by date, paid, left = payable − paid, status (`paid` / `overdue` / `open`) and days to due (or days overdue), based on today's local date.
- Each repayment's cost share is charge-first: going through repayments in date order (then `createdAt`), `costShare_i = min(amount_i, cost − costCoveredSoFar)`. The rest of the repayment reduces the amount borrowed. Integer maths only, no rounding, and the shares add up exactly to `cost`.
  - Example: 500,000 received, 550,000 payable. Paying 275,000 → 50,000 charge + 225,000 borrowed amount; then paying 275,000 → 0 charge + 275,000 borrowed amount.
- Editing the payable, or a repayment's date or amount, re-runs this over the loan's repayments, so earlier months' figures follow the change.

**Totals** (`js/schema.js`):
- `bucketOf`: an income tx with `loan` → `'borrowed'`; an expense tx with `loanId` → `'repaid'`.
- `summarize(txs, cats, loans)`:
  - Adds `borrowed` and `repaid` figures.
  - A repayment's cost share goes to `spending`; the rest goes to `repaid`.
  - `net = income + borrowed − spending − savings − repaid`, so net still equals cash.
  - An orphaned repayment (its loan missing) has a cost share of 0.
- Every caller passes the loans: `app.js` ~502 (Month), ~878 (trends), and `insights.js` ~108.

**Insights** (`js/insights.js`):
- Spending by category and the top sub-categories include each repayment's cost share under Debt Payments, so they still add up to `totals.spending`.
- Repayments and loan entries are never flagged as unusual.
- No new AI fact lines (non-goal for now).

**Rules** (`store.js`; a `checkLoan()` runs alongside `checkCategory()` in add/update; `FIELDS` gains `loan` and `loanId`; `cleanTransaction` validates their shape only, because sync and import can deliver entries out of order):
- `loan` is only allowed on an `isLoan` sub; `loanId` only on a `repaysLoans` main, and must point to a live loan.
- A repayment can't exceed what's left (not counting itself when edited). Error: "That's more than the 275,000 left on this loan."
- A loan's payable can't be edited below what's already paid, and its loan fields/category can't be removed while live repayments exist.
- Deleting a loan that has live repayments is blocked ("Delete its 2 repayments first").
- `changeCurrency` rescales `loan.payable` too.
- Real-life cases need no extra feature:
  - **Paid off early for less:** edit payable down to what was paid, and the loan becomes paid.
  - **Penalty:** raise payable.
  - **Extension:** change the due date.

**UI** (`js/app.js`):
- **Add/Edit form** (`createTxForm`, ~225):
  - Choosing Income → Other Income → Loans shows **Amount payable** (parsed with `money.parseAmount`; required for new loans) and **Due date** (filled with date + 1 month; can be changed).
  - Choosing Expense → Debt Payments shows **Which loan?**: open loans plus "None (not a tracked loan)", default None.
  - The `zero` message in `amountMessage` becomes "The amount can't be zero."
- **Month screen** (~495): an **Open loans** card at the top whenever any loan is unpaid. Each loan shows:
  - its name (the note, or "Loan of X on date")
  - what's left of the payable
  - the due date with "in N days" / "due today" / "overdue by N days" (rose colour)
  - the cost and %
  - a **Record repayment** button. It opens the form in a dialog, pre-filled with expense / Debt Payments / Personal Loans / this loan / amount = what's left, and saves with `store.addTransaction`.
- **Month totals:** a Borrowed · Repaid row, shown only when the month has either.
- **Transaction list:** loan entries carry a small "Loan · X left" or "Loan · paid" tag.
- Privacy mode masks every new amount through the existing `amountHtml()`.

```
Open loans
  MoKash  275,000 of 550,000 left · due 10 Jan (in 31 days)
          cost 50,000 (10%)                [Record repayment]
```

**Non-goals:** lending to others, interest-rate calculations, multi-installment schedules, reminders/notifications (the app avoids them by design), CSV export columns, AI fact lines, linking old entries automatically.

**Known risk:** a device still running the old app drops the new fields if it edits a loan entry. After deploying, reload the app on every device.

## Steps

1. Write this design to `docs/superpowers/specs/2026-12-10-loan-tracking-design.md`.
2. `js/loans.js` + `tests/loans.test.mjs`: charge-first split (one payment; two payments where the first covers the charge; a first payment smaller than the charge; cost 0; same-day repayments ordered by `createdAt`), left/paid, status and day counts around the due date.
3. `js/schema.js`: flags in the tree, sanitize/merge/reset, `bucketOf`, `summarize`. `js/store.js`: v3 migration, `cleanTransaction`, `FIELDS`, `checkLoan`, the delete guard, `changeCurrency`. Tests in `tests/logic.test.mjs`: validation, overpayment, delete blocked, currency rescale, migration, totals with net = cash, backup round-trip keeps the fields.
4. `js/insights.js` + `tests/insights.test.mjs`: cost share in the breakdown; repayments never unusual.
5. `js/app.js`: form fields, the Open loans card, the Record repayment dialog, the totals row, list tags.
6. Update `README.md` (feature, test count) and `PROGRESS.md`.

## Verification

- `node --test tests/*.test.mjs`: all pass.
- `for f in js/*.js; do node -c "$f"; done`
- Run `python3 -m http.server 8000` and drive the app in the browser:
  1. Log a loan: 500,000 received, 550,000 payable. Check the due date defaults to +1 month.
  2. The card shows 550,000 left and cost 50,000 (10%). Month income is unchanged; Borrowed shows 500,000.
  3. Record a repayment of 275,000: the card shows 275,000 left. Spending rises by 50,000 (the whole charge); Repaid rises by 225,000; Net drops by 275,000. A second repayment of 275,000 adds 0 to Spending and 275,000 to Repaid.
  4. An overpayment is refused. Deleting the loan is blocked.
  5. Pay the rest: the loan leaves the card and the list tag reads "paid".
  6. Set a due date in the past: the card shows "overdue".
  7. Turn on privacy mode: every amount is masked.
  8. Export a JSON backup, then import it: the loan fields survive.
  9. Check the console has no errors.
