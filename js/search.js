// S.E.L.F — transaction search. Pure: no DOM, no storage.
//
// A query is split on spaces and every word must match (so "gas town" narrows, never widens).
// A word matches a transaction when it appears in the note or the main / sub-category name,
// ignoring case and accents, or when it reads as an amount that equals the transaction's
// amount exactly (ignoring the sign, so a refund is found by its size). Numbers still match
// note text too: "2024" finds "invoice 2024-17". Amounts are read in each entry's own currency.
// An entry in another currency is also found by that currency's code ("rwf"), and so is an
// exchange that bought it, which is found by what it got as well as what it gave. Income received
// in another currency is found by what it counted as in the main currency, too.

import { labelFor } from './schema.js';
import { parseAmount, decimalsFor } from './money.js';

/** Lower case, accents dropped: "Café" → "cafe". */
const fold = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The words of a query, folded. Empty for a blank query. */
export const searchWords = (query) => fold(query ?? '').split(/\s+/).filter(Boolean);

/**
 * Live transactions matching every word of `query`, newest first (date, then entry time).
 * `decimals` is the main currency's decimal places, for reading amounts ("12.50" → 1250 in USD);
 * `main` is its code, so entries in other currencies are read with their own decimal places.
 */
export function searchTransactions(transactions, cats, query, decimals, main = null) {
  const words = searchWords(query);
  if (!words.length) return [];
  const readAs = new Map(); // decimal places → each word read as an amount (or null)
  const amountsIn = (places) => {
    if (!readAs.has(places)) {
      readAs.set(places, words.map((w) => {
        const read = parseAmount(w, places);
        return 'minor' in read ? Math.abs(read.minor) : null;
      }));
    }
    return readAs.get(places);
  };
  const placesOf = (code) => (main == null || code === main ? decimals : decimalsFor(code));
  const otherCode = (t) => {
    const code = t.exchange?.currency ?? t.currency;
    return main != null && code !== main ? fold(code) : '';
  };

  const textOf = new Map(); // one label lookup per category pair, not per transaction
  const haystack = (t) => {
    const key = `${t.categoryId}\u0000${t.subCategoryId ?? ''}`;
    if (!textOf.has(key)) {
      const label = labelFor(cats, t.categoryId, t.subCategoryId);
      textOf.set(key, fold([label.main, label.sub].filter(Boolean).join(' ')));
    }
    return `${fold(t.note ?? '')} ${textOf.get(key)} ${otherCode(t)}`;
  };

  return transactions
    .filter((t) => {
      if (t.deleted) return false;
      const text = haystack(t);
      const size = Math.abs(t.amount);
      const amounts = amountsIn(placesOf(t.currency));
      const got = t.exchange ? amountsIn(placesOf(t.exchange.currency)) : null;
      // Income received in another currency is also found by what it counted as, in the main one.
      const worth = t.worth != null ? amountsIn(decimals) : null;
      return words.every((w, i) => text.includes(w) || amounts[i] === size
        || (got !== null && got[i] === t.exchange.amount) || (worth !== null && worth[i] === t.worth));
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
}
