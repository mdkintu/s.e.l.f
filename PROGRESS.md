# S.E.L.F System State Summary

**Last Updated:** 2026-12-17 (loan repayments shown in full on the Month screen, not yet deployed; schema version 3)

## Tech Stack
- **Language:** Vanilla JavaScript, ES modules, no build step
- **Storage:** localStorage only (the encrypted vault is stored there too). No IndexedDB.
- **Crypto:** PBKDF2-SHA256 (key derivation) + AES-GCM-256 (encryption). Needs https or localhost.
- **Optional Sync:** Supabase (Row Level Security, E2E encrypted, runs in `sync-worker.js`)
- **Optional AI:** on-device summary with Transformers.js (vendored), model downloaded from Hugging Face only after the user agrees (`ai-worker.js`)
- **UI:** Tailwind via pinned CDN (3.4.17), styles inline in `index.html`. Light/dark/system themes.
- **Architecture:** Local-first; core works with no network after first load

## Completed Features (v1.0)

### Core Transactions
✅ Add income/expense with categories + subcategories + notes + dates  
✅ Edit a transaction: pencil button → dialog (`editTransaction()` → `store.updateTransaction()`)  
✅ Delete with soft-delete + Undo toast  
✅ Negative amounts (`-500` for refunds/reversals)  
✅ Amounts stored as whole numbers in minor units; any non-zero value, positive or negative

### Loans (standard accounting treatment)
✅ Log a loan under Income → Other Income → Loans with **amount payable** and **due date** (defaults to one month later)  
✅ Repay it from Expense → Debt Payments ("Which loan?") or the **Record repayment** button  
✅ Borrowed money is not income; repaying it is not spending; only the cost (payable − received) is spending, charge first  
✅ Month screen: **Open loans** card (left, paid so far, due/overdue, cost) and a Borrowed · Repaid row  
✅ **Repaid** is everything paid to lenders that month, with a line for the part that was the loan's cost (already in Expenses). Before 2026-12-17 it showed only the borrowed money paid back, so a payment that was all cost showed as Repaid 0 (`summarize()` → `loanCost`)  
✅ A loan with repayments can't be deleted; payable can't drop below what's paid; overpayment refused  
✅ Old Loans/Debt entries (before this) still count as income/spending; edit one to make it a tracked loan  
Design: `docs/superpowers/specs/2026-12-10-loan-tracking-design.md`

### Categories & Organization
✅ Hierarchical categories (main + subcategories with emoji, color)  
✅ Built-in defaults + custom categories  
✅ Hide/show categories (hidden ones leave the entry form but keep their label in history)  
✅ Move subcategories between parents (`schema.moveSubcategoryToParent()`); their transactions move too (`schema.alignToTree()`), and ones stranded by earlier moves are repaired on load, sync and import  
✅ Delete custom categories (only when no transaction uses them)  
✅ Reset categories to defaults

### Views
✅ **Add:** Transaction entry form  
✅ **Month:** previous/next month, totals (income, expenses excl. savings, savings & investments, net), filter by type and main category. No calendar.  
✅ **Search (Month screen):** every month at once; notes, category names, exact amounts; every word must match; results by month and day with edit/delete and totals of the matches (`js/search.js`)  
✅ **Insights:** Income vs. expenses, trends, unusual transactions, top categories, charts, optional on-device AI summary  
✅ **Settings:** Currency, privacy mode, theme, categories, encryption, auto-lock, sync, data management

### Data Management
✅ Delete transactions by period (last 1/3/6/12/24 months or ALL) (`resetDataFlow()`), confirmed with the app's own dialog  
✅ Export: JSON (unencrypted), CSV (unencrypted, opens in Excel), .self (encrypted, only when encryption is on)  
✅ Import: JSON or .self backup, merge or replace  
✅ Undo: restore a soft-deleted transaction from the toast

### Security & Privacy
✅ End-to-end encryption with user passphrase  
✅ Privacy mode: hides all amounts on screen  
✅ Auto-lock after inactivity (1/5/15/30 min or never)  
✅ Change passphrase  
✅ Lock/unlock manually

## Critical Files

| File | Purpose |
|------|---------|
| `js/app.js` | UI, event handlers, forms, dialogs (2430 lines) |
| `js/store.js` | Data persistence, validation, backup import/export (1068 lines) |
| `js/schema.js` | Category tree, move/add/remove categories (417 lines) |
| `js/money.js` | Amount parsing, formatting, currency handling (189 lines) |
| `js/insights.js` | Analytics, trends, unusual detection, AI prompt (776 lines) |
| `js/charts.js` | SVG chart rendering (130 lines) |
| `js/crypto.js` | Key derivation, sealing/unsealing the vault (270 lines) |
| `js/backup.js` | CSV builder + file download helper (55 lines) |
| `js/loans.js` | Loan maths: left, due/overdue, cost, charge-first cost shares (pure) |
| `js/search.js` | Which transactions match a search query, newest first (pure) |
| `js/sync.js`, `js/sync-worker.js`, `js/sync-config.js` | Supabase sync (config points at a real project) |
| `js/ai-worker.js` | On-device AI model, with its own network guard |
| `index.html` | Page structure, CSP meta tag, Tailwind styles (172 lines) |
| `.htaccess`, `_headers`, `vercel.json` | Per-worker CSP headers (Namecheap/LiteSpeed, Netlify, Vercel); `tests/headers.test.mjs` keeps them identical. `.htaccess` also sends `Cache-Control: no-cache` for html/js/mjs/wasm |
| `tests/*.test.mjs` | 209 Node tests, all passing: logic, crypto, insights, sync, SQL, loans, search, headers |

## Recent Changes (2026-09-21 to 22)

### Bug Fixes
- Fixed hide/show toggle not persisting (added `renderSettings()` call to toggle-item handler)
- Fixed delete button appearing enabled when category has transactions (added `disabled` attr)

### New Features
1. **Move Subcategory** (`schema.moveSubcategoryToParent()`) - consolidate duplicates
2. **Delete by period** (`resetDataFlow()`) - Settings → Data Management
3. **Negative Amounts** - sign parsing + store validation + display handling
   - `money.js`: `parseAmount()` accepts `^-?[\d.,]+$`
   - `store.js`: validation rejects only `amount === 0`
   - `app.js`: `amountHtml()` drops the +/- prefix when the amount is already negative
   - `tests/logic.test.mjs`: updated for negative amounts (2026-12-10)

## Next Sprint

### High Priority
1. **Multi-month Excel Import**: only September verified so far; 21 months to bring in
   - There is no Excel import code in this repo. Record where the September import was done.
   - Map every Excel category name to an app category
   - Test: every month imports with the right totals

### Medium Priority (Polish)
2. Recurring transactions (daily/weekly/monthly)
3. Budget setting + alerts
4. Native Excel (.xlsx) export (CSV export already exists)
5. Filtering by date range (text search across months exists; type/category filters work within a month)
6. Mobile responsiveness improvements

### Low Priority (Nice-to-Have)
7. Cloud sync: code, unit tests and SQL tests exist; still needs an end-to-end test against the live Supabase project
8. Multiple currencies in one ledger
9. Tax report generation
10. Investment tracking (buy/sell/dividend)

## Known Issues

| Issue | Status | Workaround |
|-------|--------|-----------|
| Excel import incomplete (21 months) | ⏳ In progress | Only use September verified |
| No recurring transactions | ⏳ TODO | Add each by hand |
| A device still running the old app drops loan details if it edits a loan entry | Deployed 2026-12-11 | Hard-refresh every device; check Loans shows "Amount payable" |
| `sync.test.mjs` "the server only ever receives ciphertext" timed out once under full-suite load | Flaky (timing) | Rerun |

## Deployment

- **Current:** `self.tergym.com` (Namecheap via FTP, served by LiteSpeed). Upload `index.html`, `.htaccess` (hidden file, goes in the main folder next to `index.html`, not in `js/`), `js/`, `vendor/`, `supabase/`.
- **Check headers after upload:** `curl -sI https://self.tergym.com/js/sync-worker.js | grep -i content-security-policy` (on since 2026-12-11)
- **Last Deploy:** 2026-12-12, commit `9bc7bc8` (transaction search, `.htaccess` cache rule). Every live JS file matches the repo; `Cache-Control: no-cache` on the page, `js/` and `vendor/`, and unchanged files answer 304 (0 bytes).
- **Previous:** 2026-12-11, commit `2818b57` (loan tracking, moved sub-category fix, delete-by-date dialog, worker CSP headers)
- **Changed since then, upload next:** `js/schema.js`, then `js/app.js` (Repaid shows the whole payment; loan card shows what's paid)
- **Deploy tips:**
  - Upload a new module (e.g. `js/loans.js`) before the files that import it, and `js/app.js` last.
  - The FTP client can skip a file that already exists (`js/schema.js` was skipped once). Choose overwrite and compare sizes.
  - The cache rule is live (2026-12-12), so a normal reload picks up a deploy. A device last loaded before then may need one hard refresh (Ctrl+Shift+R; on phones clear cached files only, never site data).
  - Check it: `curl -sI https://self.tergym.com/ | grep -i cache-control` should print `no-cache` (check `/`, not just `js/`: a `.htaccess` in the wrong folder only covers that folder; one in `js/` would also keep old worker rules if the main one changes).

## Quick Commands

```bash
# Syntax-check (node -c checks only one file per call)
for f in js/*.js; do node -c "$f" || echo "FAIL: $f"; done

# Run all tests
node --test tests/*.test.mjs

# Run locally (ES modules don't load from file://)
python3 -m http.server 8000   # then open http://localhost:8000
```

---
**Context Window Saver:** This file is optimized for feeding to a fresh Claude session. It contains the complete system state in ~1,000 words, preserving critical decision points and file locations.
