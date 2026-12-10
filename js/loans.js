// loans.js — loans taken, and what has been paid back, worked out from the transactions.
//
// A loan is an INCOME transaction carrying `loan: { payable, dueDate }`. Its `amount` is what was
// received; `payable` is what the lender said must be paid back. A repayment is an EXPENSE
// transaction carrying `loanId`, the id of that income transaction.
//
// The standard accounting treatment:
//   • borrowed money is not income, and paying it back is not spending;
//   • only the cost (payable − received: the lender's charge) is an expense, counted when paid;
//   • each payment covers the charge first, then the amount borrowed — the order lenders use.
//
// Pure: no DOM, no storage. Integer minor units throughout, so nothing is rounded.

/** True for an income transaction that records a loan taken. */
export const isLoanEntry = (t) => t?.type === 'income' && t.loan != null;

/** True for an expense transaction that pays back a loan. */
export const isRepayment = (t) => t?.type === 'expense' && typeof t.loanId === 'string';

const pad = (n) => String(n).padStart(2, '0');
const parts = (s) => s.split('-').map(Number);

/** Today as a local 'YYYY-MM-DD'. */
export function localToday(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The same day next month, or that month's last day when it is shorter (31 Jan → 28/29 Feb). */
export function oneMonthAfter(dateStr) {
  const [y, m, d] = parts(dateStr);
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); // day 0 of the month after next
  const day = Math.min(d, lastDay);
  const next = new Date(Date.UTC(y, m, day)); // month index m is the NEXT month
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

/** Whole calendar days from one date to another (negative when `to` is earlier). */
export function daysBetween(from, to) {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

const byWhenLogged = (a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * Every live loan with its repayments, worked out as of `today`.
 *
 * → {
 *     list:  loans, unpaid first (soonest due first), then paid ones (most recent first),
 *     open:  just the unpaid ones,
 *     byId:  Map of loan id → loan,
 *     costShareOf(repaymentId): how much of that repayment is the loan's cost (0 if none),
 *   }
 * A loan: { id, tx, date, dueDate, note, received, payable, cost, paid, left, status, days, repayments }
 *   status: 'open' | 'overdue' | 'paid'; days: until the due date (negative once overdue).
 *   repayments: [{ id, tx, date, amount, cost, principal }] in the order they were paid.
 */
export function buildLoans(transactions, today = localToday()) {
  const live = transactions.filter((t) => !t.deleted);
  const byId = new Map();
  for (const t of live) {
    if (!isLoanEntry(t)) continue;
    byId.set(t.id, {
      id: t.id,
      tx: t,
      date: t.date,
      dueDate: t.loan.dueDate,
      note: t.note,
      received: t.amount,
      payable: t.loan.payable,
      cost: Math.max(0, t.loan.payable - t.amount),
      paid: 0,
      left: 0,
      status: 'open',
      days: 0,
      repayments: [],
      raw: [],
    });
  }
  for (const t of live) {
    if (isRepayment(t)) byId.get(t.loanId)?.raw.push(t);
  }

  const shares = new Map();
  for (const loan of byId.values()) {
    let costLeft = loan.cost;
    for (const r of loan.raw.sort(byWhenLogged)) {
      const cost = Math.max(0, Math.min(r.amount, costLeft));
      costLeft -= cost;
      loan.paid += r.amount;
      shares.set(r.id, cost);
      loan.repayments.push({ id: r.id, tx: r, date: r.date, amount: r.amount, cost, principal: r.amount - cost });
    }
    delete loan.raw;
    loan.left = loan.payable - loan.paid;
    loan.days = daysBetween(today, loan.dueDate);
    loan.status = loan.left <= 0 ? 'paid' : loan.days < 0 ? 'overdue' : 'open';
  }

  const unpaid = [...byId.values()].filter((l) => l.status !== 'paid')
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.date.localeCompare(b.date));
  const paid = [...byId.values()].filter((l) => l.status === 'paid')
    .sort((a, b) => b.date.localeCompare(a.date));

  return {
    list: [...unpaid, ...paid],
    open: unpaid,
    byId,
    costShareOf: (repaymentId) => shares.get(repaymentId) ?? 0,
  };
}
