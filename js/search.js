// S.E.L.F — transaction search. Pure: no DOM, no storage.
//
// A query is split on spaces and every word must match (so "gas town" narrows, never widens).
// A word matches a transaction when it appears in the note or the main / sub-category name,
// ignoring case and accents, or when it reads as an amount that equals the transaction's
// amount exactly (ignoring the sign, so a refund is found by its size). Numbers still match
// note text too: "2024" finds "invoice 2024-17".

import { labelFor } from './schema.js';
import { parseAmount } from './money.js';

/** Lower case, accents dropped: "Café" → "cafe". */
const fold = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The words of a query, folded. Empty for a blank query. */
export const searchWords = (query) => fold(query ?? '').split(/\s+/).filter(Boolean);

/**
 * Live transactions matching every word of `query`, newest first (date, then entry time).
 * `decimals` is the currency's decimal places, for reading amounts ("12.50" → 1250 in USD).
 */
export function searchTransactions(transactions, cats, query, decimals) {
  const words = searchWords(query);
  if (!words.length) return [];
  const amounts = words.map((w) => {
    const read = parseAmount(w, decimals);
    return 'minor' in read ? Math.abs(read.minor) : null;
  });

  const textOf = new Map(); // one label lookup per category pair, not per transaction
  const haystack = (t) => {
    const key = `${t.categoryId}\u0000${t.subCategoryId ?? ''}`;
    if (!textOf.has(key)) {
      const label = labelFor(cats, t.categoryId, t.subCategoryId);
      textOf.set(key, fold([label.main, label.sub].filter(Boolean).join(' ')));
    }
    return `${fold(t.note ?? '')} ${textOf.get(key)}`;
  };

  return transactions
    .filter((t) => {
      if (t.deleted) return false;
      const text = haystack(t);
      const size = Math.abs(t.amount);
      return words.every((w, i) => text.includes(w) || amounts[i] === size);
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
}
