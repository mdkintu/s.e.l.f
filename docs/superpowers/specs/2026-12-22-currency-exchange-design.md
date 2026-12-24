# Currency exchange and cash in another currency: design

## Context

The user is spending Rwandan francs for a while. UGX stays the ledger's main currency, the old entries stay in UGX, and none of them is in RWF. They changed shillings into francs (at 3.5 UGX per franc) and will record a few RWF expenses paid from that money. They want the app to show **the amount exchanged, then the expenses paid from it**. Leftover francs are **kept for the next trip**, not changed back.

Today a ledger has exactly one currency. Settings → Currency only relabels (it keeps every number and swaps the label), and loading, sync and import all drop any entry whose currency isn't the ledger's (`normalize()`, `applyRemoteItems()` in `js/store.js`).

A clickable simulation was built first and checked (private artifact "Currency exchange simulation"). The user asked for no changes, so this design builds what it shows, with the same wording.

## Accounting treatment (standard, as the user asked for money features)

- **An exchange is not income or spending.** Money moves from the UGX pocket to the RWF pocket at what it cost. Give USh 350,000 and get RF 100,000: 1 RWF = USh 3.5. Income, Expenses and Net don't move.
- **A foreign expense counts at what those francs cost**, oldest exchange first (FIFO). RF 5,000 for lunch counts as USh 17,500 in Expenses, Insights and every total.
- **Francs left are still the user's.** RF 92,000 left after RF 8,000 spent cost USh 322,000. A later trip spends them first, at their old rate.
- Integers only: the UGX value of the first *k* francs of an exchange is `round(k × gave / got)` (half up, BigInt). Each expense gets the difference between running values, so a fully spent exchange adds up to exactly what was given.

## Approaches (user picked A)

- **A. Exchange entry + foreign cash (chosen).** Record the exchange once. Foreign expenses are entered in francs and valued at what the francs cost. A card shows the francs left. It is built the way loans are: a flagged category plus a pure module.
- **B. A rate on each expense.** No exchange entry: the app multiplies an RWF amount by a remembered rate and stores UGX. This is less work, but there's no record of the exchange and no "francs left".

## Design

**Data** (optional fields, as for loans; the `js/store.js` header comment is updated):
- Exchange: an `expense` in the flagged sub-category `Other Expenses › Currency exchange` (`exp.other.currency-exchange`, `isExchange: true`). Its `amount`/`currency` are what was given, in the main currency. `exchange: { amount, currency }` is what was got (> 0, not the main currency).
- Foreign expense: an `expense` whose `currency` is not the main currency. It must be above zero, and it can't be an exchange, a loan repayment or savings.
- The rate is never stored. It is always gave / got.
- Schema v3 → v4: the migration adds the sub under `exp.other` when missing. `defaultCategories()` has it, and `sanitizeCategories`, `mergeCategories` and reset keep the flag.

**Maths** (new pure module `js/fx.js`, like `js/loans.js`):
- `buildCash(transactions, main)` covers all live transactions. Per currency it gives got, gave, spent, spentValue (in main), left, leftValue (the cost of what's left), and the exchanges in FIFO order with what's used of each. `valueOf(id)` gives a foreign expense's value in main. `inMain(t)` returns a copy with `amount` in main for foreign expenses, and returns any other transaction unchanged.
- An expense beyond the francs held (possible only through sync or import) is valued at the latest exchange's rate. With no exchange at all its value is 0. It never throws.
- `rateText(gave, got)` → "3.5" (up to 4 decimals).
- `schema.bucketOf()` → `'exchanged'` for an exchange. `summarize()` adds `totals.exchanged`, which is not part of `net`. Every caller that adds money up passes `inMain()` copies.

**Rules** (store, next to `checkLoan()`):
- Spending more francs than are left is refused: "That's more than the RF 87,000 you have left. Record the exchange first." With none left: "You have no RWF left. Record the exchange first."
- RWF income is refused ("Only spending can be in RWF. Income stays in USh."). So is RWF savings ("Savings stay in USh. Only spending can be in RWF."), an RWF loan repayment, and RWF at zero or below.
- An exchange whose francs are spent can't be deleted ("RF 13,000 of these francs is already spent. Delete those expenses first."). It can't be edited below what's spent, or into another category ("… so this exchange can't get less than RF 13,000.").
- The main currency can't be changed while foreign entries or exchanges exist.
- Load, import and sync keep foreign expenses and exchanges instead of skipping them as "different currency".

**Screens** (as in the simulation):
- Add form:
  - Currency exchange relabels Amount to "You gave" and shows "You got" (currency + amount) with "1 RWF = USh 3.5".
  - For other expenses, while the user holds a foreign currency (or when editing such an entry), a UGX | RWF switch appears next to Amount. It goes back to the main currency after every save. The hint shows "≈ USh 17,500 at what these francs cost you · RF 87,000 left after this".
- Month:
  - A **Cash in other currencies** card next to Open loans, shown while francs are left. It shows the francs left and their cost, each exchange (its rate, how much is left, "spent first"), and the total spent and what it counted as. It has a **Record exchange** button.
  - In months with an exchange, a "Currency exchange · not income or an expense" line.
  - Row tags: "≈ USh 17,500 at what these francs cost" and "Exchange · got RF 100,000 · 1 RWF = USh 3.5".
- Insights and search totals use main-currency values. A search word equal to a currency code matches entries in it.
- CSV gains a currency column, a value-in-main column, and what an exchange got.
- Privacy mode hides every one of these amounts (`amountHtml()` takes the currency).

## Not in this build

Changing francs back (and the gain or loss on that), foreign income or loans, live exchange rates (the app stays offline), and changing the main currency while foreign entries exist.
