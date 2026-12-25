// fx.js — cash in another currency, worked out from the transactions.
//
// An EXCHANGE is an expense in "Other Expenses › Currency exchange" carrying
// `exchange: { amount, currency }`: its `amount` (in the main currency) is what was given,
// `exchange.amount` is what was got. A FOREIGN expense is an expense whose `currency` is not the
// main currency: spending paid from that cash. A FOREIGN INCOME is income received in another
// currency, carrying `worth`: what it counted as in the main currency on the day it came in.
//
// The standard accounting treatment:
//   • an exchange is not income or spending: money moves between your own pockets at what it cost;
//   • foreign income counts in the main currency at its rate on the day it was received (`worth`,
//     fixed when saved), and the units received join the cash at that value;
//   • a foreign expense counts in the main currency at what those units cost or were worth, oldest
//     first (FIFO) across exchanges and income, so a later trip spends the francs left from the
//     last one first, at their rate;
//   • what is left is still yours, worth what it cost.
// The rate is never stored: it is always gave / got, or worth / amount.
//
// Pure: no DOM, no storage. Integer minor units throughout. The main-currency value of the first
// k units got in an exchange is round(k × gave / got), half up, in BigInt; each expense gets the
// difference between running values, so a fully spent exchange adds up to exactly what was given.

/** True for an expense that records currency bought. */
export const isExchange = (t) => t?.type === 'expense' && t.exchange != null;

/** True for spending paid in a currency other than the main one. */
export const isForeign = (t, main) => t?.type === 'expense' && !isExchange(t) && t.currency !== main;

/** True for income received in a currency other than the main one, with what it counted as. */
export const isForeignIncome = (t, main) => t?.type === 'income' && t.currency !== main && t.worth != null;

/** Main-currency value of the first `k` units of an exchange that gave `gave` for `got`. */
const valueOfFirst = (k, gave, got) => Number((2n * BigInt(k) * BigInt(gave) + BigInt(got)) / (2n * BigInt(got)));

/** What `amount` units are worth at the rate `gave` for `got`, rounded half up: e.g. a suggestion. */
export const valueAt = (amount, gave, got) => valueOfFirst(amount, gave, got);

const byWhenLogged = (a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * Every currency held or spent, from all the transactions given (deleted ones are skipped).
 *
 * → {
 *     byCurrency: Map of code → { code, got, gave, spent, spentValue, left, leftValue, exchanges },
 *     valueOf(id): a foreign expense's or income's value in the main currency (0 if unknown),
 *     inMain(t):   t with `amount`/`currency` in the main currency if it is foreign, else t itself,
 *   }
 * got/spent/left are in that currency; gave/spentValue/leftValue in the main one. `left` is below 0
 * only when more was spent than came in (sync or import): the rest is valued at the latest rate,
 * or at 0 when there is no source at all. exchanges: every source of that cash, oldest first —
 * [{ kind: 'exchange' | 'income', id, tx, date, gave, got, used }]; for income, gave is its worth.
 */
export function buildCash(transactions, main) {
  const live = transactions.filter((t) => !t.deleted);
  const byCurrency = new Map();
  const values = new Map();
  const entry = (code) => {
    if (!byCurrency.has(code)) {
      byCurrency.set(code, { code, got: 0, gave: 0, spent: 0, spentValue: 0, left: 0, leftValue: 0, exchanges: [] });
    }
    return byCurrency.get(code);
  };

  const sources = live.filter((t) => isExchange(t) || isForeignIncome(t, main)).sort(byWhenLogged);
  for (const t of sources) {
    const exchange = isExchange(t);
    const code = exchange ? t.exchange.currency : t.currency;
    const got = exchange ? t.exchange.amount : t.amount;
    const gave = exchange ? t.amount : t.worth;
    const c = entry(code);
    c.got += got;
    c.gave += gave;
    c.exchanges.push({ kind: exchange ? 'exchange' : 'income', id: t.id, tx: t, date: t.date, gave, got, used: 0 });
    if (!exchange) values.set(t.id, gave);
  }

  for (const t of live.filter((x) => isForeign(x, main)).sort(byWhenLogged)) {
    const c = entry(t.currency);
    let need = t.amount;
    let value = 0;
    for (const e of c.exchanges) {
      if (need <= 0) break;
      const take = Math.min(e.got - e.used, need);
      if (take <= 0) continue;
      const before = valueOfFirst(e.used, e.gave, e.got);
      e.used += take;
      value += valueOfFirst(e.used, e.gave, e.got) - before;
      need -= take;
    }
    const latest = c.exchanges.at(-1);
    if (need > 0 && latest) value += valueOfFirst(need, latest.gave, latest.got);
    c.spent += t.amount;
    c.spentValue += value;
    values.set(t.id, value);
  }

  for (const c of byCurrency.values()) {
    c.left = c.got - c.spent;
    c.leftValue = c.exchanges.reduce((n, e) => n + e.gave - valueOfFirst(e.used, e.gave, e.got), 0);
  }

  return {
    byCurrency,
    valueOf: (id) => values.get(id) ?? 0,
    inMain: (t) => (isForeign(t, main) || isForeignIncome(t, main) ? { ...t, amount: values.get(t.id) ?? 0, currency: main } : t),
  };
}

/**
 * What one unit got cost, as a plain decimal string with up to 4 places: 350000 UGX for
 * 100000 RWF → "3.5". `gaveDecimals`/`gotDecimals` are the two currencies' decimal places, so the
 * rate is per whole unit even when one side counts cents. No grouping: the caller formats it.
 */
export function rateText(gave, got, gaveDecimals = 0, gotDecimals = 0) {
  const num = BigInt(gave) * 10n ** BigInt(gotDecimals) * 10000n;
  const den = BigInt(got) * 10n ** BigInt(gaveDecimals);
  const scaled = (2n * num + den) / (2n * den);
  const frac = (scaled % 10000n).toString().padStart(4, '0').replace(/0+$/, '');
  return `${scaled / 10000n}${frac ? `.${frac}` : ''}`;
}
