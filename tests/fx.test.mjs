// Foreign cash: exchanges, what each foreign expense cost in the main currency, what is left.
// No dependencies: run with `node --test tests/*.test.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';

const fx = await import('../js/fx.js');

let n = 0;
const nextId = () => { n += 1; return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`; };
const stamp = (i) => `2026-12-01T00:00:${String(i).padStart(2, '0')}.000Z`;

/** Gave `gave` UGX, got `got` of `currency`. */
function exchange(gave, got, date = '2026-12-18', extra = {}) {
  return {
    id: nextId(), type: 'expense', amount: gave, currency: 'UGX', categoryId: 'exp.other', subCategoryId: 'exp.other.currency-exchange',
    date, note: '', createdAt: stamp(0), updatedAt: stamp(0), deleted: false, exchange: { amount: got, currency: 'RWF' }, ...extra,
  };
}

function spend(amount, date = '2026-12-20', extra = {}) {
  return {
    id: nextId(), type: 'expense', amount, currency: 'RWF', categoryId: 'exp.food', subCategoryId: 'exp.food.dining-out',
    date, note: '', createdAt: stamp(1), updatedAt: stamp(1), deleted: false, ...extra,
  };
}

function ugx(amount, date = '2026-12-05') {
  return {
    id: nextId(), type: 'expense', amount, currency: 'UGX', categoryId: 'exp.food', subCategoryId: 'exp.food.groceries',
    date, note: '', createdAt: stamp(2), updatedAt: stamp(2), deleted: false,
  };
}

test('an exchange and a foreign expense are recognised by their fields', () => {
  const e = exchange(350000, 100000);
  const s = spend(5000);
  assert.equal(fx.isExchange(e), true);
  assert.equal(fx.isExchange(s), false);
  assert.equal(fx.isForeign(s, 'UGX'), true);
  assert.equal(fx.isForeign(e, 'UGX'), false, 'an exchange is given in the main currency');
  assert.equal(fx.isForeign(ugx(1000), 'UGX'), false);
});

test('a foreign expense counts at the rate paid for the francs', () => {
  const e = exchange(350000, 100000);
  const lunch = spend(5000);
  const bus = spend(3000, '2026-12-19');
  const cash = fx.buildCash([e, lunch, bus, ugx(120000)], 'UGX');
  assert.equal(cash.valueOf(lunch.id), 17500);
  assert.equal(cash.valueOf(bus.id), 10500);
  const rwf = cash.byCurrency.get('RWF');
  assert.equal(rwf.got, 100000);
  assert.equal(rwf.gave, 350000);
  assert.equal(rwf.spent, 8000);
  assert.equal(rwf.spentValue, 28000);
  assert.equal(rwf.left, 92000);
  assert.equal(rwf.leftValue, 322000);
  assert.equal(cash.byCurrency.has('UGX'), false, 'the main currency is not foreign cash');
});

test('rounding is exact: a fully spent exchange adds up to what was given', () => {
  const e = exchange(1000, 3); // 333.33… each
  const a = spend(1, '2026-12-19');
  const b = spend(1, '2026-12-20');
  const c = spend(1, '2026-12-21');
  const cash = fx.buildCash([e, a, b, c], 'UGX');
  assert.deepEqual([a, b, c].map((t) => cash.valueOf(t.id)), [333, 334, 333]);
  const rwf = cash.byCurrency.get('RWF');
  assert.equal(rwf.spentValue, 1000);
  assert.equal(rwf.left, 0);
  assert.equal(rwf.leftValue, 0);
});

test('oldest francs first: an expense can draw from two exchanges at different rates', () => {
  const dec = exchange(350000, 100000, '2026-12-18');
  const jan = exchange(360000, 100000, '2027-01-22');
  const early = spend(13000, '2026-12-20');
  const gift = spend(90000, '2027-01-22');
  const cash = fx.buildCash([gift, jan, early, dec], 'UGX'); // order given doesn't matter
  assert.equal(cash.valueOf(early.id), 45500);
  assert.equal(cash.valueOf(gift.id), 315300, '87,000 at 3.5 plus 3,000 at 3.6');
  const rwf = cash.byCurrency.get('RWF');
  assert.equal(rwf.left, 97000);
  assert.equal(rwf.leftValue, 349200);
  assert.deepEqual(rwf.exchanges.map((x) => [x.id, x.used]), [[dec.id, 100000], [jan.id, 3000]]);
});

test('francs kept for the next trip are spent before newer ones', () => {
  const dec = exchange(350000, 100000, '2026-12-18');
  const jan = exchange(400000, 100000, '2027-01-22');
  const later = spend(10000, '2027-01-25');
  const cash = fx.buildCash([dec, jan, later], 'UGX');
  assert.equal(cash.valueOf(later.id), 35000, 'at December\'s 3.5, not January\'s 4');
});

test('same-day expenses are taken in the order they were logged', () => {
  const e = exchange(1000, 3);
  const second = spend(1, '2026-12-20', { createdAt: stamp(9) });
  const first = spend(1, '2026-12-20', { createdAt: stamp(5) });
  const cash = fx.buildCash([e, second, first], 'UGX');
  assert.equal(cash.valueOf(first.id), 333);
  assert.equal(cash.valueOf(second.id), 334);
});

test('more spent than was bought (only through sync or import): the rest is valued at the latest rate', () => {
  const e = exchange(350000, 100000);
  const big = spend(110000);
  const cash = fx.buildCash([e, big], 'UGX');
  assert.equal(cash.valueOf(big.id), 385000);
  assert.equal(cash.byCurrency.get('RWF').left, -10000);
});

test('a foreign expense with no exchange at all is worth 0 and never throws', () => {
  const lone = spend(5000);
  const cash = fx.buildCash([lone], 'UGX');
  assert.equal(cash.valueOf(lone.id), 0);
  assert.equal(cash.byCurrency.get('RWF').left, -5000);
});

test('deleted exchanges and expenses never count', () => {
  const e = exchange(350000, 100000);
  const gone = exchange(999999, 100000, '2026-12-17', { deleted: true });
  const lunch = spend(5000);
  const undone = spend(7000, '2026-12-21', { deleted: true });
  const rwf = fx.buildCash([e, gone, lunch, undone], 'UGX').byCurrency.get('RWF');
  assert.equal(rwf.got, 100000);
  assert.equal(rwf.spent, 5000);
  assert.equal(rwf.spentValue, 17500);
});

test('inMain gives a foreign expense its main-currency value and leaves the rest alone', () => {
  const e = exchange(350000, 100000);
  const lunch = spend(5000);
  const groceries = ugx(120000);
  const cash = fx.buildCash([e, lunch, groceries], 'UGX');
  assert.deepEqual(cash.inMain(lunch), { ...lunch, amount: 17500, currency: 'UGX' });
  assert.equal(lunch.amount, 5000, 'the original is not changed');
  assert.equal(cash.inMain(groceries), groceries);
  assert.equal(cash.inMain(e), e);
});

test('rateText: what one unit got cost, up to 4 decimals, with no grouping', () => {
  assert.equal(fx.rateText(350000, 100000), '3.5');
  assert.equal(fx.rateText(360000, 100000), '3.6');
  assert.equal(fx.rateText(1000, 3), '333.3333');
  assert.equal(fx.rateText(370000, 100), '3700');
  assert.equal(fx.rateText(370000, 10000, 0, 2), '3700', 'USD 100.00 is 10000 minor units');
  assert.equal(fx.rateText(2, 3), '0.6667');
});

/* ---------------------------------------------------------------- income received in another currency */

/** Received `amount` RWF, counted as `worth` UGX on the day. */
function income(amount, worth, date = '2026-12-28', extra = {}) {
  return {
    id: nextId(), type: 'income', amount, currency: 'RWF', categoryId: 'inc.employment', subCategoryId: 'inc.employment.bonuses',
    date, note: '', createdAt: stamp(3), updatedAt: stamp(3), deleted: false, worth, ...extra,
  };
}

test('foreign income is recognised by its currency and its counted-as value, and is not spending', () => {
  const pay = income(50000, 175000);
  assert.equal(fx.isForeignIncome(pay, 'UGX'), true);
  assert.equal(fx.isForeign(pay, 'UGX'), false, 'income is not spending paid from that cash');
  assert.equal(fx.isForeignIncome(spend(5000), 'UGX'), false);
  assert.equal(fx.isForeignIncome({ ...pay, currency: 'UGX' }, 'UGX'), false, 'income in the main currency');
});

test('foreign income adds to the cash at its own value, and is spent after older francs', () => {
  const e = exchange(350000, 100000, '2026-12-18');
  const first = spend(95000, '2026-12-20');
  const pay = income(50000, 180000, '2026-12-28'); // 3.6 on the day
  const later = spend(20000, '2026-12-29');
  const cash = fx.buildCash([later, pay, first, e], 'UGX');
  const rwf = cash.byCurrency.get('RWF');
  assert.equal(cash.valueOf(first.id), 332500);
  assert.equal(cash.valueOf(later.id), 71500, 'RF 5,000 old francs at 3.5, then RF 15,000 of the pay at 3.6');
  assert.deepEqual([rwf.got, rwf.gave, rwf.spent, rwf.left], [150000, 530000, 115000, 35000]);
  assert.equal(rwf.leftValue, 126000, 'RF 35,000 of the pay, at 3.6');
  assert.deepEqual(rwf.exchanges.map((x) => [x.kind, x.got, x.gave, x.used]), [['exchange', 100000, 350000, 100000], ['income', 50000, 180000, 15000]]);
});

test('foreign income received before an exchange is spent first', () => {
  const pay = income(10000, 36000, '2026-12-10');
  const e = exchange(350000, 100000, '2026-12-18');
  const lunch = spend(12000, '2026-12-20');
  const cash = fx.buildCash([e, lunch, pay], 'UGX');
  assert.equal(cash.valueOf(lunch.id), 43000, 'all RF 10,000 of the pay (USh 36,000), then RF 2,000 at 3.5');
});

test('foreign income alone is cash to spend, with no exchange at all', () => {
  const pay = income(50000, 175000);
  const lunch = spend(10000, '2026-12-29');
  const cash = fx.buildCash([pay, lunch], 'UGX');
  assert.equal(cash.valueOf(lunch.id), 35000);
  assert.equal(cash.byCurrency.get('RWF').left, 40000);
});

test('inMain counts foreign income at its stored value', () => {
  const pay = income(50000, 175000);
  const cash = fx.buildCash([pay], 'UGX');
  assert.deepEqual(cash.inMain(pay), { ...pay, amount: 175000, currency: 'UGX' });
  assert.equal(pay.amount, 50000, 'the original is not changed');
  assert.equal(cash.valueOf(pay.id), 175000);
});

test('valueAt: what an amount is worth at a rate given as two amounts, rounded half up', () => {
  assert.equal(fx.valueAt(50000, 350000, 100000), 175000);
  assert.equal(fx.valueAt(1, 1000, 3), 333, '333.33 rounds down');
  assert.equal(fx.valueAt(2, 1000, 3), 667, '666.67 rounds up');
  assert.equal(fx.valueAt(1, 1, 2), 1, 'a half rounds up');
});
