# Income received in another currency: design

## Context

Currency exchange is live (see `2026-12-22-currency-exchange-design.md`). UGX is the main currency, francs come only from a **Currency exchange**, and RWF can only be spent. The user now wants to record **income received in RWF** too. Today the app refuses it: "Only spending can be in RWF. Income stays in USh." (`checkCurrency()` in `js/store.js`).

The goal is to record the income, count it properly in USh, and spend from it afterwards like exchanged francs.

## Accounting treatment (standard, as the user asks for money features)

- **Income in another currency counts in the main currency at the rate on the day it is received.** This is the standard treatment for a foreign-currency transaction. The USh value is fixed when the entry is saved and stored with it, so a later exchange at a different rate never changes past income.
- **The francs received join the RWF cash at that value.** Spending takes the oldest francs first (FIFO), whether they came from an exchange or from income.
- **Worked example:**
  - Exchange USh 350,000 for RF 100,000 (3.5). RF 5,000 of it is left.
  - Paid **RF 50,000** on Dec 28. The form suggests USh 175,000 (the last rate, 3.5), and the user can change it. Income goes up by **USh 175,000**, and the cash shows RF 55,000 left.
  - Spend **RF 20,000**. RF 5,000 old francs at 3.5 (USh 17,500), then RF 15,000 of the income at 3.5 (USh 52,500): Expenses go up by USh 70,000.
- **Refused:**
  - foreign income of zero or below (no foreign refunds)
  - foreign loans (the Loans sub-category stays in the main currency)
  - a missing or zero USh value
  - deleting or lowering a foreign income below what has been spent from it (the same rule as for exchanges)
- **Unchanged:** the main currency can't change while foreign entries exist. Foreign income counts as one.

## Approaches (one sensible way; the user approved it)

- **Chosen: a source of francs.** Foreign income is a lot in the cash pool next to exchanges, with `gave` = its stored USh value, so FIFO and the exact BigInt rounding are unchanged.
- **Rejected: value it at the latest exchange rate when drawing.** Past income would change whenever an exchange is recorded, which isn't standard.
- **Rejected: income plus a separate exchange.** Two entries for one payment.

## Design

**Data.** A foreign income is an `income` whose `currency` isn't the main one. It carries `worth`: a whole number above zero, in the main currency's minor units. `amount` is what was received, in that currency. The rate is never stored; it is always worth / amount. `SCHEMA_VERSION` goes to 5 with a no-op migration, so an older app refuses a newer backup instead of silently dropping foreign income.

**fx.js.**
- `isForeignIncome(t, main)`.
- `isForeign` means foreign spending only.
- `buildCash` adds each foreign income as a lot `{ kind: 'income', gave: worth, got: amount }` among the exchanges, sorted by date, createdAt, then id.
- `inMain(t)` maps foreign income to `worth`.

**store.js.**
- `cleanTransaction` validates `worth`: it is only allowed on foreign income.
- `FIELDS` gains `worth`.
- `checkCurrency` allows income in another currency with `worth`, amount above zero, and not the Loans sub-category.
- `cashIn` counts income as francs got. The "can't go below what's spent" check covers editing and deleting foreign income.
- `fitsLedger` and `otherCurrencies` include foreign income.

**What the user sees.**
- **Add → Income:** a UGX/RWF switch beside Amount, shown once the ledger has used another currency (any exchange or foreign entry). The main currency is the default every time. Choosing RWF shows a **"Counted as (USh)"** box prefilled with amount × the latest rate for that currency, plus a live "1 RWF = USh 3.5" line. With no rate known, the box is empty and required.
- **Month row:** "+RF 50,000", tagged "Counted as USh 175,000 · 1 RWF = USh 3.5".
- **Cash card:** income is listed among the sources ("received RF 50,000, counted as USh 175,000 · RF 45,000 left"). The summary reads "Counted at USh X, what they cost or were worth when you got them."
- **Totals, Insights, search, CSV:** these use the USh value. The currency code ("rwf") matches foreign income. The CSV `amount in UGX` column is the stored value. Privacy mode hides every figure; the rate stays, as now.

## Not in this build

Changing francs back to UGX, foreign loans or refunds, and live exchange rates.
