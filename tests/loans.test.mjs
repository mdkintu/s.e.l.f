// Loan maths: what is owed, when it is due, and what it cost. No dependencies: run with
// `node --test tests/*.test.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';

const loans = await import('../js/loans.js');

let n = 0;
const nextId = () => { n += 1; return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`; };
const stamp = (i) => `2026-12-01T00:00:${String(i).padStart(2, '0')}.000Z`;

function loan(received, payable, date = '2026-12-10', dueDate = '2027-01-10', extra = {}) {
  return {
    id: nextId(), type: 'income', amount: received, currency: 'UGX', categoryId: 'inc.other', subCategoryId: 'inc.other.loans',
    date, note: '', createdAt: stamp(0), updatedAt: stamp(0), deleted: false, loan: { payable, dueDate }, ...extra,
  };
}

function repay(of, amount, date, extra = {}) {
  return {
    id: nextId(), type: 'expense', amount, currency: 'UGX', categoryId: 'exp.debt', subCategoryId: 'exp.debt.personal-loans',
    date, note: '', createdAt: stamp(1), updatedAt: stamp(1), deleted: false, loanId: of.id, ...extra,
  };
}

const TODAY = '2026-12-20';

test('a loan and its repayments are recognised by their fields', () => {
  const l = loan(500_000, 550_000);
  const r = repay(l, 100_000, '2026-12-15');
  assert.equal(loans.isLoanEntry(l), true);
  assert.equal(loans.isRepayment(r), true);
  assert.equal(loans.isLoanEntry({ ...l, loan: undefined }), false, 'an old Loans entry is plain income');
  assert.equal(loans.isRepayment({ ...r, loanId: undefined }), false, 'an unlinked Debt Payment is plain spending');
});

test('one payment in full: the whole charge is the cost, the rest repays what was borrowed', () => {
  const l = loan(500_000, 550_000);
  const r = repay(l, 550_000, '2027-01-08');
  const book = loans.buildLoans([l, r], TODAY);
  const got = book.byId.get(l.id);
  assert.equal(got.received, 500_000);
  assert.equal(got.payable, 550_000);
  assert.equal(got.cost, 50_000);
  assert.equal(got.paid, 550_000);
  assert.equal(got.left, 0);
  assert.equal(got.status, 'paid');
  assert.deepEqual(got.repayments.map((x) => [x.cost, x.principal]), [[50_000, 500_000]]);
  assert.equal(book.costShareOf(r.id), 50_000);
});

test('charge first: the first payment covers the charge, the next only the amount borrowed', () => {
  const l = loan(500_000, 550_000);
  const a = repay(l, 275_000, '2026-12-25');
  const b = repay(l, 275_000, '2027-01-08');
  const book = loans.buildLoans([l, b, a], TODAY); // out of order on purpose
  assert.deepEqual(book.byId.get(l.id).repayments.map((x) => [x.id, x.cost, x.principal]),
    [[a.id, 50_000, 225_000], [b.id, 0, 275_000]]);
  assert.equal(book.costShareOf(a.id), 50_000);
  assert.equal(book.costShareOf(b.id), 0);
});

test('a first payment smaller than the charge is all charge; the rest of the charge comes next', () => {
  const l = loan(500_000, 550_000);
  const a = repay(l, 30_000, '2026-12-12');
  const b = repay(l, 520_000, '2027-01-05');
  const book = loans.buildLoans([l, a, b], TODAY);
  assert.deepEqual(book.byId.get(l.id).repayments.map((x) => [x.cost, x.principal]), [[30_000, 0], [20_000, 500_000]]);
  const totalCost = book.byId.get(l.id).repayments.reduce((s, x) => s + x.cost, 0);
  assert.equal(totalCost, 50_000, 'the shares add up exactly to the cost');
});

test('an interest-free loan costs nothing', () => {
  const l = loan(200_000, 200_000);
  const r = repay(l, 200_000, '2026-12-30');
  const book = loans.buildLoans([l, r], TODAY);
  assert.equal(book.byId.get(l.id).cost, 0);
  assert.equal(book.costShareOf(r.id), 0);
});

test('same-day repayments are taken in the order they were logged', () => {
  const l = loan(100_000, 110_000);
  const later = repay(l, 50_000, '2026-12-15', { createdAt: stamp(9) });
  const earlier = repay(l, 50_000, '2026-12-15', { createdAt: stamp(3) });
  const book = loans.buildLoans([l, later, earlier], TODAY);
  assert.equal(book.costShareOf(earlier.id), 10_000);
  assert.equal(book.costShareOf(later.id), 0);
});

test('deleted entries and repayments to a missing loan never count', () => {
  const l = loan(500_000, 550_000);
  const gone = repay(l, 100_000, '2026-12-11', { deleted: true });
  const kept = repay(l, 100_000, '2026-12-12');
  const orphan = repay({ id: '99999999-0000-4000-8000-000000000000' }, 70_000, '2026-12-13');
  const deletedLoan = loan(10_000, 12_000, '2026-12-01', '2027-01-01', { deleted: true });
  const book = loans.buildLoans([l, gone, kept, orphan, deletedLoan], TODAY);
  assert.equal(book.byId.size, 1);
  assert.equal(book.byId.get(l.id).paid, 100_000);
  assert.equal(book.costShareOf(kept.id), 50_000);
  assert.equal(book.costShareOf(orphan.id), 0, 'no loan, no cost share');
  assert.equal(book.costShareOf(gone.id), 0);
});

test('status and days: open until the due date, overdue after it, paid when nothing is left', () => {
  const l = loan(500_000, 550_000, '2026-12-10', '2027-01-10');
  const at = (today) => loans.buildLoans([l], today).byId.get(l.id);
  assert.deepEqual([at('2026-12-20').status, at('2026-12-20').days], ['open', 21]);
  assert.deepEqual([at('2027-01-10').status, at('2027-01-10').days], ['open', 0], 'due today is not overdue yet');
  assert.deepEqual([at('2027-01-13').status, at('2027-01-13').days], ['overdue', -3]);
  const paid = loans.buildLoans([l, repay(l, 550_000, '2027-01-20')], '2027-02-01').byId.get(l.id);
  assert.equal(paid.status, 'paid', 'paid late is still paid');
});

test('overpaid (only possible through sync or import): it is paid and the cost is still exact', () => {
  const l = loan(500_000, 550_000);
  const a = repay(l, 400_000, '2026-12-12');
  const b = repay(l, 400_000, '2026-12-13');
  const got = loans.buildLoans([l, a, b], TODAY).byId.get(l.id);
  assert.equal(got.left, -250_000);
  assert.equal(got.status, 'paid');
  assert.equal(got.repayments.reduce((s, x) => s + x.cost, 0), 50_000);
});

test('the list puts unpaid loans first, soonest due first, then paid ones', () => {
  const late = loan(100_000, 110_000, '2026-12-01', '2027-02-01');
  const soon = loan(100_000, 110_000, '2026-12-02', '2027-01-01');
  const done = loan(100_000, 110_000, '2026-11-01', '2026-12-01');
  const book = loans.buildLoans([late, done, soon, repay(done, 110_000, '2026-11-20')], TODAY);
  assert.deepEqual(book.list.map((x) => x.id), [soon.id, late.id, done.id]);
  assert.deepEqual(book.open.map((x) => x.id), [soon.id, late.id]);
});

test('oneMonthAfter keeps the day, or the last day of a shorter month', () => {
  assert.equal(loans.oneMonthAfter('2026-12-10'), '2027-01-10');
  assert.equal(loans.oneMonthAfter('2027-01-31'), '2027-02-28');
  assert.equal(loans.oneMonthAfter('2028-01-31'), '2028-02-29');
  assert.equal(loans.oneMonthAfter('2026-03-31'), '2026-04-30');
});

test('daysBetween counts calendar days, ignoring clock changes', () => {
  assert.equal(loans.daysBetween('2026-12-20', '2027-01-10'), 21);
  assert.equal(loans.daysBetween('2027-01-10', '2027-01-10'), 0);
  assert.equal(loans.daysBetween('2026-03-28', '2026-03-30'), 2, 'across a DST change');
  assert.equal(loans.daysBetween('2027-01-13', '2027-01-10'), -3);
});
