// Transaction search: what a query matches and in what order. No dependencies: run with
// `node --test tests/*.test.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';

const { searchTransactions } = await import('../js/search.js');
const schema = await import('../js/schema.js');

const cats = schema.defaultCategories();
let n = 0;

function tx(fields) {
  n += 1;
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  return {
    id, type: 'expense', amount: 10_000, currency: 'UGX', categoryId: 'exp.food', subCategoryId: 'exp.food.groceries',
    date: '2026-12-01', note: '', createdAt: `2026-12-01T00:00:${String(n % 60).padStart(2, '0')}.000Z`,
    updatedAt: '2026-12-01T00:00:00.000Z', deleted: false, ...fields,
  };
}

const ids = (list) => list.map((t) => t.id);
const find = (list, query, decimals = 0) => ids(searchTransactions(list, cats, query, decimals));

test('a blank query finds nothing', () => {
  const list = [tx({ note: 'anything' })];
  for (const q of ['', '   ', null, undefined]) assert.deepEqual(find(list, q), []);
});

test('notes match regardless of case and accents', () => {
  const cafe = tx({ note: 'Lunch at Café Javas' });
  const other = tx({ note: 'market' });
  assert.deepEqual(find([cafe, other], 'cafe'), [cafe.id]);
  assert.deepEqual(find([cafe, other], 'JAVAS'), [cafe.id]);
  assert.deepEqual(find([cafe, other], 'café'), [cafe.id]);
});

test('main and sub-category names match', () => {
  const gas = tx({ categoryId: 'exp.transport', subCategoryId: 'exp.transport.gas' });
  const food = tx({});
  const rent = tx({ type: 'income', categoryId: 'inc.other', subCategoryId: 'inc.other.rental-income' });
  assert.deepEqual(find([gas, food, rent], 'gas'), [gas.id]);
  assert.deepEqual(find([gas, food, rent], 'transportation'), [gas.id]);
  assert.deepEqual(find([gas, food, rent], 'rent'), [rent.id]);
  assert.deepEqual(find([gas, food, rent], 'groceries'), [food.id]);
});

test('every word must match, each anywhere in the note or the category', () => {
  const town = tx({ categoryId: 'exp.transport', subCategoryId: 'exp.transport.gas', note: 'boda to town' });
  const home = tx({ categoryId: 'exp.transport', subCategoryId: 'exp.transport.gas', note: 'boda home' });
  assert.deepEqual(find([town, home], 'gas town'), [town.id]);
  assert.deepEqual(find([town, home], 'town gas'), [town.id], 'order of words does not matter');
  assert.deepEqual(find([town, home], 'gas boda').sort(), [town.id, home.id].sort());
  assert.deepEqual(find([town, home], 'gas airport'), []);
});

test('an amount matches exactly, with or without thousands separators', () => {
  const a = tx({ amount: 30_000 });
  const b = tx({ amount: 300 });
  const c = tx({ amount: 130_000 });
  assert.deepEqual(find([a, b, c], '30000'), [a.id]);
  assert.deepEqual(find([a, b, c], '30,000'), [a.id]);
  assert.deepEqual(find([a, b, c], '300'), [b.id], 'not a partial match of 30,000 or 130,000');
  assert.deepEqual(find([a, b, c], 'groceries 30,000'), [a.id], 'combined with words');
});

test('a negative amount (a refund) matches its size', () => {
  const refund = tx({ amount: -5_000 });
  assert.deepEqual(find([refund], '5000'), [refund.id]);
  assert.deepEqual(find([refund], '-5000'), [refund.id]);
});

test('a number also matches text in the note', () => {
  const invoice = tx({ note: 'invoice 2024-17', amount: 99_000 });
  assert.deepEqual(find([invoice], '2024'), [invoice.id]);
});

test('amounts follow the currency decimals', () => {
  const usd = tx({ amount: 1250, currency: 'USD' }); // $12.50
  assert.deepEqual(find([usd], '12.50', 2), [usd.id]);
  assert.deepEqual(find([usd], '12.5', 2), [usd.id]);
  assert.deepEqual(find([usd], '1250', 2), [], '1250 dollars is not $12.50');
});

test('deleted entries are never found', () => {
  const gone = tx({ note: 'old phone', deleted: true });
  assert.deepEqual(find([gone], 'phone'), []);
});

test('entries in a hidden category are still found', () => {
  const hidden = cats.map((m) => (m.id === 'exp.food' ? { ...m, enabled: false } : m));
  const t = tx({ note: 'bread' });
  assert.deepEqual(ids(searchTransactions([t], hidden, 'groceries', 0)), [t.id]);
});

test('newest first: by date, then by when it was entered', () => {
  const old = tx({ date: '2026-10-05', note: 'gas', createdAt: '2026-10-05T09:00:00.000Z' });
  const early = tx({ date: '2026-12-03', note: 'gas', createdAt: '2026-12-03T08:00:00.000Z' });
  const late = tx({ date: '2026-12-03', note: 'gas', createdAt: '2026-12-03T18:00:00.000Z' });
  const mid = tx({ date: '2026-11-20', note: 'gas', createdAt: '2026-11-20T12:00:00.000Z' });
  assert.deepEqual(find([old, early, late, mid], 'gas'), [late.id, early.id, mid.id, old.id]);
});

test('the list passed in is left as it was', () => {
  const a = tx({ date: '2026-01-01', note: 'x' });
  const b = tx({ date: '2026-02-01', note: 'x' });
  const list = [a, b];
  searchTransactions(list, cats, 'x', 0);
  assert.deepEqual(ids(list), [a.id, b.id]);
});

/* ---------------------------------------------------------------- other currencies */

const findIn = (list, query) => ids(searchTransactions(list, cats, query, 0, 'UGX'));
const exchange = (gave, got, fields = {}) => tx({
  amount: gave, categoryId: 'exp.other', subCategoryId: 'exp.other.currency-exchange', exchange: { amount: got, currency: 'RWF' }, ...fields,
});

test('a currency code finds the entries in it and the exchanges that bought it', () => {
  const bought = exchange(350_000, 100_000, { date: '2026-12-18' });
  const lunch = tx({ amount: 5_000, currency: 'RWF', date: '2026-12-20' });
  const home = tx({ amount: 5_000, date: '2026-12-19' });
  assert.deepEqual(findIn([bought, lunch, home], 'rwf'), [lunch.id, bought.id]);
  assert.deepEqual(findIn([bought, lunch, home], 'ugx'), [], 'the main currency is not a filter');
});

test('an amount matches as entered, in the entry\'s own currency', () => {
  const lunch = tx({ amount: 5_000, currency: 'RWF' });
  const usd = tx({ amount: 1_250, currency: 'USD' });
  assert.deepEqual(findIn([lunch, usd], '5000'), [lunch.id]);
  assert.deepEqual(findIn([lunch, usd], '12.50'), [usd.id], 'read with USD\'s two decimals, not UGX\'s none');
});

test('an exchange is found by what it got as well as what it gave', () => {
  const bought = exchange(350_000, 100_000);
  assert.deepEqual(findIn([bought], '100,000'), [bought.id]);
  assert.deepEqual(findIn([bought], '350000'), [bought.id]);
});

test('income in another currency is found by its code, by what was received, and by what it counted as', () => {
  const pay = tx({ type: 'income', amount: 50_000, currency: 'RWF', worth: 175_000, categoryId: 'inc.employment', subCategoryId: 'inc.employment.bonuses' });
  const other = tx({ type: 'income', amount: 7_000, categoryId: 'inc.employment', subCategoryId: 'inc.employment.bonuses' });
  assert.deepEqual(findIn([pay, other], 'rwf'), [pay.id]);
  assert.deepEqual(findIn([pay, other], '50,000'), [pay.id]);
  assert.deepEqual(findIn([pay, other], '175000'), [pay.id]);
});
