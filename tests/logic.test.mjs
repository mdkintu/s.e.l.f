// Logic tests for everything that is not the DOM. No dependencies: run with `node --test tests/`.
import test from 'node:test';
import assert from 'node:assert/strict';

// store.js only touches `localStorage`, so a Map-backed stand-in is enough.
class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
}
globalThis.localStorage = new MemoryStorage();
// Amounts follow the browser's locale, so pin one for stable expectations.
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['en-US'], language: 'en-US' }, configurable: true });

const money = await import('../js/money.js');
const schema = await import('../js/schema.js');
const store = await import('../js/store.js');
const { buildCsv } = await import('../js/backup.js');
const loans = await import('../js/loans.js');
const fx = await import('../js/fx.js');

const fresh = () => { localStorage.clear(); store.init(); };
const catOf = (name) => store.getCategories().flatMap((m) => [m, ...m.subs]).find((c) => c.name === name);
const mainOf = (name) => store.getCategories().find((m) => m.name === name);
const subOf = (main, name) => mainOf(main).subs.find((s) => s.name === name);

function add(mainName, subName, amount, extra = {}) {
  const main = mainOf(mainName);
  return store.addTransaction({
    type: main.type, amount, categoryId: main.id,
    subCategoryId: subName ? subOf(mainName, subName).id : null,
    date: '2026-09-15', note: '', ...extra,
  });
}

/* ---------------------------------------------------------------- money */

test('currency info comes from Intl, not manual input', () => {
  assert.equal(money.decimalsFor('UGX'), 0);
  assert.equal(money.decimalsFor('USD'), 2);
  assert.equal(money.decimalsFor('KWD'), 3);
  assert.equal(money.decimalsFor('JPY'), 0);
});

test('formatting uses Intl grouping and the local symbol', () => {
  assert.equal(money.formatMoney(50000, 'UGX').replace(/\s/g, ' '), 'USh 50,000');
  assert.equal(money.formatMoney(125000, 'USD'), '$1,250.00');
  assert.equal(money.formatMoney(-125000, 'USD').replace('−', '-'), '-$1,250.00');
  assert.equal(money.formatMoney(1, 'USD'), '$0.01');
  assert.equal(money.formatMoney(1234, 'KWD').replace(/\s/g, ' '), 'KWD 1.234');
});

test('parseAmount: whole-number currencies', () => {
  assert.deepEqual(money.parseAmount('50000', 0), { minor: 50000 });
  assert.deepEqual(money.parseAmount('50,000', 0), { minor: 50000 });
  assert.deepEqual(money.parseAmount('1 250 000', 0), { minor: 1250000 });
  assert.deepEqual(money.parseAmount('1.250', 0), { minor: 1250 }, 'three digits after a separator is grouping');
  assert.equal(money.parseAmount('12.5', 0).error, 'no-decimals');
  assert.equal(money.parseAmount('12,50', 0).error, 'no-decimals');
});

test('parseAmount: currencies with decimals never go through floats', () => {
  assert.deepEqual(money.parseAmount('1,250.50', 2), { minor: 125050 });
  assert.deepEqual(money.parseAmount('1.250,50', 2), { minor: 125050 });
  assert.deepEqual(money.parseAmount('12,50', 2), { minor: 1250 });
  assert.deepEqual(money.parseAmount('1250.5', 2), { minor: 125050 });
  assert.deepEqual(money.parseAmount('.5', 2), { minor: 50 });
  assert.deepEqual(money.parseAmount('1,250', 2), { minor: 125000 });
  assert.deepEqual(money.parseAmount('1,25,000', 2), { minor: 12500000 }, 'lakh grouping');
  assert.deepEqual(money.parseAmount('0.29', 2), { minor: 29 }, '0.29*100 is 28.999… in floats');
  assert.deepEqual(money.parseAmount('1.005', 3), { minor: 1005 });
  assert.equal(money.parseAmount('1.234', 2).error, undefined, 'three digits = grouping → 1234.00');
  assert.equal(money.parseAmount('1.2345', 2).error, 'too-many-decimals');
});

test('parseAmount: rejects rubbish', () => {
  assert.equal(money.parseAmount('', 2).error, 'empty');
  assert.equal(money.parseAmount('abc', 2).error, 'invalid');
  assert.equal(money.parseAmount('12a', 2).error, 'invalid');
  assert.equal(money.parseAmount('0', 2).error, 'zero');
  assert.equal(money.parseAmount('0.00', 2).error, 'zero');
  assert.equal(money.parseAmount('-0', 2).error, 'zero');
  assert.equal(money.parseAmount('-', 2).error, 'invalid');
  assert.equal(money.parseAmount('--5', 2).error, 'invalid');
  assert.equal(money.parseAmount('5-', 2).error, 'invalid');
  assert.equal(money.parseAmount('1.2,3.4', 2).error, 'invalid');
  assert.equal(money.parseAmount('999999999999999999', 0).error, 'too-large');
  assert.equal(money.parseAmount('-999999999999999999', 0).error, 'too-large');
});

test('parseAmount: a leading minus makes a negative amount (refunds, reversals)', () => {
  assert.deepEqual(money.parseAmount('-5', 2), { minor: -500 });
  assert.deepEqual(money.parseAmount('-1,250.50', 2), { minor: -125050 });
  assert.deepEqual(money.parseAmount('-50,000', 0), { minor: -50000 });
  assert.deepEqual(money.parseAmount(' -0.29 ', 2), { minor: -29 });
});

test('rescale keeps face value when decimals change', () => {
  assert.deepEqual(money.rescale(50000, 0, 2), { minor: 5000000, rounded: false });
  assert.deepEqual(money.rescale(5000000, 2, 0), { minor: 50000, rounded: false });
  assert.deepEqual(money.rescale(5050, 2, 0), { minor: 51, rounded: true }, 'half rounds up');
  assert.deepEqual(money.rescale(5049, 2, 0), { minor: 50, rounded: true });
  assert.deepEqual(money.rescale(7, 3, 3), { minor: 7, rounded: false });
});

test('currency list includes the pinned East African codes first', () => {
  const list = money.listCurrencies();
  assert.deepEqual(list.slice(0, 4).map((c) => c.code), ['UGX', 'KES', 'TZS', 'RWF']);
  assert.ok(list.some((c) => c.code === 'USD'));
  assert.deepEqual(money.searchCurrencies(list, 'shilling').map((c) => c.code).slice(0, 3), ['UGX', 'KES', 'TZS']);
});

/* --------------------------------------------------------------- schema */

test('default tree matches the spec exactly', () => {
  const cats = schema.defaultCategories();
  const shape = (type) => cats.filter((m) => m.type === type).map((m) => [m.name, m.subs.map((s) => s.name)]);
  assert.deepEqual(shape('income'), [
    ['Employment Income', ['Salary / Wages', 'Bonuses', 'Commissions']],
    ['Investment Income', ['Dividends', 'Interest', 'Capital Gains', 'Trading Income']],
    ['Other Income', ['From Previous Month', 'Rental Income', 'Loans', 'Other (Specify)']],
  ]);
  assert.deepEqual(shape('expense'), [
    ['Housing & Technology', ['Data', 'IT Stuff', 'Forex', 'Education']],
    ['Transportation', ['Public Transportation', 'Gas', 'Car Payments', 'Insurance']],
    ['Food', ['Dining Out', 'Groceries']],
    ['Healthcare', ['Medical Expenses', 'Life Insurance', 'Prescription Drugs']],
    ['Personal Expenses', ['Entertainment', 'Gifts', 'Clothing', 'Hobbies']],
    ['Savings & Investments', ['Investment Accounts', 'Savings Accounts', 'Retirement Contributions']],
    ['Debt Payments', ['Credit Card Payments', 'Personal Loans', 'Student Loans']],
    ['Other Expenses', ['Other (Specify)', 'Taxes', 'Church', 'Fees', 'Currency exchange']],
  ]);
  const ids = cats.flatMap((m) => [m.id, ...m.subs.map((s) => s.id)]);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  assert.deepEqual(cats.filter((m) => m.isSavings).map((m) => m.name), ['Savings & Investments']);
  const needNote = cats.flatMap((m) => m.subs.filter((s) => s.requiresNote).map((s) => `${m.name}/${s.name}`));
  assert.deepEqual(needNote, ['Other Income/Other (Specify)', 'Other Expenses/Other (Specify)']);
  const loanSubs = cats.flatMap((m) => m.subs.filter((s) => s.isLoan).map((s) => `${m.name}/${s.name}`));
  assert.deepEqual(loanSubs, ['Other Income/Loans'], 'the one place a loan taken is logged');
  assert.deepEqual(cats.filter((m) => m.repaysLoans).map((m) => m.name), ['Debt Payments']);
  const exchangeSubs = cats.flatMap((m) => m.subs.filter((s) => s.isExchange).map((s) => `${m.name}/${s.name}`));
  assert.deepEqual(exchangeSubs, ['Other Expenses/Currency exchange'], 'the one place currency bought is logged');
  assert.deepEqual(schema.sanitizeCategories(cats), cats, 'the defaults are valid under their own validator');
});

test('hiding a category removes it from the form but keeps its label for history', () => {
  let cats = schema.defaultCategories();
  const groceries = cats.find((m) => m.name === 'Food').subs.find((s) => s.name === 'Groceries');
  cats = schema.updateItem(cats, groceries.id, { enabled: false });
  const food = schema.visibleMains(cats, 'expense').find((m) => m.name === 'Food');
  assert.deepEqual(food.subs.map((s) => s.name), ['Dining Out']);
  assert.equal(schema.labelFor(cats, food.id, groceries.id).sub, 'Groceries', 'history still resolves the label');
  const kept = schema.visibleMains(cats, 'expense', { mainId: food.id, subId: groceries.id }).find((m) => m.name === 'Food');
  assert.deepEqual(kept.subs.map((s) => [s.name, s.hidden]), [['Dining Out', false], ['Groceries', true]]);
  cats = schema.updateItem(cats, food.id, { enabled: false });
  assert.ok(!schema.visibleMains(cats, 'expense').some((m) => m.name === 'Food'));
});

test('customizer: add, rename, reorder, duplicate names, delete rules', () => {
  let cats = schema.defaultCategories();
  const food = cats.find((m) => m.name === 'Food');
  cats = schema.addSub(cats, food.id, { name: '  Street   snacks ', emoji: '🌽 extra', color: '#F97316' });
  const snacks = schema.findMain(cats, food.id).subs.at(-1);
  assert.deepEqual([snacks.name, snacks.emoji, snacks.color, snacks.custom], ['Street snacks', '🌽', '#f97316', true]);
  assert.throws(() => schema.addSub(cats, food.id, { name: 'groceries' }), /already exists/);
  assert.throws(() => schema.addSub(cats, food.id, { name: '   ' }), /enter a name/);
  cats = schema.moveItem(cats, snacks.id, -1);
  assert.deepEqual(schema.findMain(cats, food.id).subs.map((s) => s.name), ['Dining Out', 'Street snacks', 'Groceries']);
  cats = schema.moveItem(cats, food.id, -1);
  assert.deepEqual(cats.filter((m) => m.type === 'expense').slice(0, 3).map((m) => m.name),
    ['Housing & Technology', 'Food', 'Transportation'], 'Food swapped with Transportation');
  assert.deepEqual(schema.positionOf(cats, food.id), { index: 1, count: 8 });
  assert.deepEqual(schema.positionOf(cats, snacks.id), { index: 1, count: 3 });
  cats = schema.updateItem(cats, snacks.id, { name: 'Roadside snacks' });
  assert.equal(schema.findSub(cats, food.id, snacks.id).name, 'Roadside snacks');

  cats = schema.addMain(cats, { type: 'expense', name: 'Pets', emoji: '🐕' });
  const pets = cats.find((m) => m.name === 'Pets');
  assert.equal(cats.lastIndexOf(pets), cats.length - 1, 'a new expense main goes after the last expense main');
  assert.throws(() => schema.addMain(cats, { type: 'expense', name: 'food' }), /already exists/);
  assert.doesNotThrow(() => schema.addMain(cats, { type: 'income', name: 'Food' }), 'same name is fine under the other type');

  const used = new Set([snacks.id, food.id]);
  assert.throws(() => schema.removeItem(cats, snacks.id, used), /has transactions/);
  assert.throws(() => schema.removeItem(cats, food.id, used), /built in/);
  const withoutPets = schema.removeItem(cats, pets.id, new Set());
  assert.ok(!withoutPets.some((m) => m.name === 'Pets'), 'an unused custom category can be deleted');
  const withoutSnacks = schema.removeItem(cats, snacks.id, new Set());
  assert.ok(!schema.findMain(withoutSnacks, food.id).subs.some((s) => s.id === snacks.id));
});

test('reset to defaults keeps custom categories that transactions still use, switched off', () => {
  let cats = schema.defaultCategories();
  cats = schema.addMain(cats, { type: 'expense', name: 'Pets' });
  cats = schema.addMain(cats, { type: 'expense', name: 'Unused' });
  const food = cats.find((m) => m.name === 'Food');
  cats = schema.addSub(cats, food.id, { name: 'Snacks' });
  cats = schema.addSub(cats, food.id, { name: 'Unused sub' });
  cats = schema.updateItem(cats, food.id, { name: 'Eats', enabled: false });
  const pets = cats.find((m) => m.name === 'Pets');
  const snacks = schema.findMain(cats, food.id).subs.find((s) => s.name === 'Snacks');

  const reset = schema.resetToDefaults(cats, new Set([pets.id, snacks.id, food.id]));
  assert.equal(reset.find((m) => m.id === food.id).name, 'Food', 'built-ins get their names and switches back');
  assert.equal(reset.find((m) => m.id === food.id).enabled, true);
  assert.equal(reset.find((m) => m.id === pets.id).enabled, false, 'used custom main survives, hidden');
  assert.ok(!reset.some((m) => m.name === 'Unused'), 'unused custom main is dropped');
  const foodSubs = reset.find((m) => m.id === food.id).subs;
  assert.equal(foodSubs.find((s) => s.id === snacks.id).enabled, false, 'used custom sub survives, hidden');
  assert.ok(!foodSubs.some((s) => s.name === 'Unused sub'));
  assert.equal(schema.labelFor(reset, pets.id, null).main, 'Pets', 'history still resolves');
});

test('sanitizeCategories rejects damaged trees', () => {
  assert.throws(() => schema.sanitizeCategories({}), /missing/);
  const dup = schema.defaultCategories();
  dup[1].id = dup[0].id;
  assert.throws(() => schema.sanitizeCategories(dup), /twice/);
  assert.throws(() => schema.sanitizeCategories([{ id: 'x', type: 'nope', name: 'X', subs: [] }]), /valid type/);
});

/* ---------------------------------------------------------------- store */

test('totals are correct after adding, editing and deleting (savings shown apart)', () => {
  fresh();
  const summary = () => {
    const month = store.getTransactions().filter((t) => !t.deleted && t.date.startsWith('2026-09'));
    return schema.summarize(month, store.getCategories());
  };
  assert.deepEqual(summary(), { income: 0, spending: 0, savings: 0, borrowed: 0, repaid: 0, loanCost: 0, exchanged: 0, net: 0, count: 0 });

  const salary = add('Employment Income', 'Salary / Wages', 2_000_000);
  const food = add('Food', 'Groceries', 150_000);
  const rent = add('Housing & Technology', 'Data', 50_000);
  const saved = add('Savings & Investments', 'Savings Accounts', 300_000);
  assert.deepEqual(summary(), { income: 2_000_000, spending: 200_000, savings: 300_000, borrowed: 0, repaid: 0, loanCost: 0, exchanged: 0, net: 1_500_000, count: 4 });

  store.updateTransaction(food.id, { amount: 175_000 });
  assert.deepEqual(summary(), { income: 2_000_000, spending: 225_000, savings: 300_000, borrowed: 0, repaid: 0, loanCost: 0, exchanged: 0, net: 1_475_000, count: 4 });

  store.updateTransaction(saved.id, { categoryId: mainOf('Food').id, subCategoryId: subOf('Food', 'Dining Out').id });
  assert.deepEqual(summary(), { income: 2_000_000, spending: 525_000, savings: 0, borrowed: 0, repaid: 0, loanCost: 0, exchanged: 0, net: 1_475_000, count: 4 },
    're-categorising moves the amount between spending and savings');

  store.deleteTransaction(rent.id);
  assert.deepEqual(summary(), { income: 2_000_000, spending: 475_000, savings: 0, borrowed: 0, repaid: 0, loanCost: 0, exchanged: 0, net: 1_525_000, count: 3 });
  store.restoreTransaction(rent.id);
  assert.equal(summary().spending, 525_000);

  assert.equal(salary.currency, 'UGX', 'currency is saved inside every transaction');
  const later = add('Food', null, 1000, { date: '2026-10-01' });
  assert.equal(summary().count, 4, 'other months are not counted');
  assert.equal(later.subCategoryId, null, 'a sub-category is optional');
});

test('every transaction carries a UUID, timestamps and a soft-delete flag', () => {
  fresh();
  const tx = add('Food', 'Groceries', 5000);
  assert.match(tx.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(tx.deleted, false);
  assert.ok(!Number.isNaN(Date.parse(tx.createdAt)) && tx.createdAt === tx.updatedAt);
  store.deleteTransaction(tx.id);
  const gone = store.getTransactions().find((t) => t.id === tx.id);
  assert.equal(gone.deleted, true, 'soft delete keeps the record');
  assert.ok(gone.updatedAt >= tx.updatedAt);
  assert.throws(() => store.updateTransaction(tx.id, { amount: 1 }), /no longer exists/);
});

test('validation: no floats, no bad dates, note required for "Other (Specify)"', () => {
  fresh();
  const food = mainOf('Food');
  const base = { type: 'expense', categoryId: food.id, date: '2026-09-15' };
  assert.throws(() => store.addTransaction({ ...base, amount: 12.5 }), /whole number/);
  assert.throws(() => store.addTransaction({ ...base, amount: 0 }), /not zero/);
  assert.equal(store.addTransaction({ ...base, amount: -500 }).amount, -500, 'negative amounts are allowed');
  assert.throws(() => store.addTransaction({ ...base, amount: 100, date: '2026-02-30' }), /bad date/);
  assert.throws(() => store.addTransaction({ ...base, amount: 100, categoryId: 'nope' }), /Choose a category/);
  assert.throws(() => store.addTransaction({ ...base, amount: 100, subCategoryId: subOf('Debt Payments', 'Student Loans').id }),
    /does not belong/);
  const other = mainOf('Other Expenses');
  const otherSub = subOf('Other Expenses', 'Other (Specify)');
  const spec = { type: 'expense', amount: 100, categoryId: other.id, subCategoryId: otherSub.id, date: '2026-09-15' };
  assert.throws(() => store.addTransaction({ ...spec, note: '   ' }), /needs a description/);
  assert.equal(store.addTransaction({ ...spec, note: 'Passport photos' }).note, 'Passport photos');
  const taxes = store.addTransaction({ ...spec, subCategoryId: subOf('Other Expenses', 'Taxes').id });
  assert.throws(() => store.updateTransaction(taxes.id, { subCategoryId: otherSub.id }), /needs a description/);
});

test('persistence: data survives a reload; nothing is written until the first change', () => {
  localStorage.clear();
  store.init();
  assert.equal(localStorage.getItem('self.data'), null);
  add('Food', 'Groceries', 5000);
  const saved = JSON.parse(localStorage.getItem('self.data'));
  assert.equal(saved.schemaVersion, store.SCHEMA_VERSION);
  assert.deepEqual(Object.keys(saved).sort(),
    ['categories', 'schemaUpdatedAt', 'schemaVersion', 'settings', 'settingsUpdatedAt', 'sync', 'transactions']);
  store.init();
  assert.equal(store.getTransactions().length, 1);
});

test('storage failures are reported and the in-memory state is not corrupted', () => {
  fresh();
  add('Food', 'Groceries', 5000);
  const real = localStorage.setItem.bind(localStorage);
  localStorage.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  assert.throws(() => add('Food', 'Groceries', 7000), /storage is full/);
  localStorage.setItem = real;
  assert.equal(store.getTransactions().length, 1, 'the failed write did not leak into memory');
});

test('unreadable or newer data is parked, not destroyed', () => {
  localStorage.clear();
  localStorage.setItem('self.data', '{not json');
  assert.equal(store.init().recovered !== null, true);
  assert.equal(localStorage.getItem('self.data.corrupt'), '{not json');
  assert.equal(store.getTransactions().length, 0);

  localStorage.clear();
  localStorage.setItem('self.data', JSON.stringify({ schemaVersion: 99, transactions: [] }));
  const boot = store.init();
  assert.match(boot.recovered, /newer version/);
  assert.ok(localStorage.getItem('self.data.corrupt'));
});

test('migration: unversioned data is upgraded to the current schema', () => {
  const old = { transactions: [{ id: 'aaaaaaaa-1', type: 'expense', amount: 500, currency: 'UGX', categoryId: 'exp.food', date: '2026-01-02' }] };
  const migrated = store.migrate(old);
  assert.equal(migrated.schemaVersion, store.SCHEMA_VERSION);
  assert.equal(migrated.transactions[0].deleted, false);
  assert.throws(() => store.migrate({ schemaVersion: store.SCHEMA_VERSION + 1 }), /newer version/);
  assert.throws(() => store.migrate('nope'), /not S\.E\.L\.F/);
});

test('changing currency relabels without converting, and adjusts for decimals', () => {
  fresh();
  const a = add('Food', 'Groceries', 50_000);
  const b = add('Employment Income', 'Bonuses', 1_200_000);
  const preview = store.previewCurrencyChange('USD');
  assert.deepEqual(preview, { count: 2, rounded: 0, fromDecimals: 0, toDecimals: 2, others: [] });

  store.changeCurrency('USD');
  const byId = (id) => store.getTransactions().find((t) => t.id === id);
  assert.equal(byId(a.id).amount, 5_000_000, '50,000 UGX → 50,000.00 USD, not 500.00');
  assert.equal(money.formatMoney(byId(a.id).amount, 'USD'), '$50,000.00');
  assert.equal(byId(b.id).currency, 'USD');
  assert.equal(store.getSettings().currency, 'USD');
  assert.ok(byId(a.id).updatedAt >= a.updatedAt);

  add('Food', 'Dining Out', 1_299); // $12.99
  assert.equal(store.previewCurrencyChange('UGX').rounded, 1, 'cents that cannot survive in UGX are counted');
  store.changeCurrency('UGX');
  assert.deepEqual(store.getTransactions().map((t) => t.amount), [50_000, 1_200_000, 13]);
  assert.ok(store.getTransactions().every((t) => t.currency === 'UGX'));
});

test('soft-deleted transactions are relabelled too, so a restore never mixes currencies', () => {
  fresh();
  const tx = add('Food', 'Groceries', 1000);
  store.deleteTransaction(tx.id);
  assert.equal(store.previewCurrencyChange('USD').count, 0);
  store.changeCurrency('USD');
  store.restoreTransaction(tx.id);
  assert.deepEqual(store.getTransactions().map((t) => [t.currency, t.amount]), [['USD', 100000]]);
});

test('moving a sub-category takes its transactions with it: label, totals, edits and the sync queue', () => {
  fresh();
  const tx = add('Food', 'Dining Out', 5_000);
  const gone = add('Food', 'Dining Out', 700);
  store.deleteTransaction(gone.id);
  const dining = subOf('Food', 'Dining Out');
  const personal = mainOf('Personal Expenses');
  store.saveCategories(schema.moveSubcategoryToParent(store.getCategories(), dining.id, personal.id));

  const now = (id) => store.getTransactions().find((t) => t.id === id);
  assert.equal(now(tx.id).categoryId, personal.id);
  assert.equal(now(gone.id).categoryId, personal.id, 'deleted ones too, so a restore lands in the right place');
  assert.equal(schema.labelFor(store.getCategories(), now(tx.id).categoryId, now(tx.id).subCategoryId).sub, 'Dining Out');
  assert.equal(store.updateTransaction(tx.id, { note: 'still editable' }).note, 'still editable');
  assert.ok(now(gone.id).updatedAt > gone.updatedAt, 'a move is an edit, so it syncs');
  assert.ok(store.getSyncState().dirty.includes(gone.id));
  assert.ok(store.getSyncState().dirty.includes('schema'));
  const insightsByMain = store.getTransactions().filter((t) => !t.deleted && t.categoryId === mainOf('Food').id);
  assert.equal(insightsByMain.length, 0, 'nothing is left counting under Food');
});

test('transactions left behind by an earlier move are repaired on load, keeping their edit time', () => {
  fresh();
  const cats = schema.defaultCategories();
  const food = cats.find((m) => m.name === 'Food');
  const dining = food.subs.find((x) => x.name === 'Dining Out');
  const personal = cats.find((m) => m.name === 'Personal Expenses');
  const moved = schema.moveSubcategoryToParent(cats, dining.id, personal.id);
  const stranded = {
    id: 'bbbbbbbb-0000-4000-8000-000000000001', type: 'expense', amount: 5000, currency: 'UGX',
    categoryId: food.id, subCategoryId: dining.id, date: '2026-09-20', note: '',
    createdAt: '2026-09-20T10:00:00.000Z', updatedAt: '2026-09-20T10:00:00.000Z', deleted: false,
  };
  localStorage.setItem('self.data', JSON.stringify({
    schemaVersion: store.SCHEMA_VERSION, settings: { currency: 'UGX' }, categories: moved, transactions: [stranded],
  }));
  store.init();
  const [now] = store.getTransactions();
  assert.equal(now.categoryId, personal.id);
  assert.equal(now.updatedAt, stranded.updatedAt, 'a repair is not an edit: it must not beat newer copies elsewhere');
  assert.equal(store.updateTransaction(now.id, { note: 'fixed' }).note, 'fixed');
});

test('a backup made before a move merges into the moved tree', () => {
  fresh();
  const older = add('Food', 'Dining Out', 5_000);
  const file = JSON.stringify(store.exportBackup());
  localStorage.clear();
  store.init();
  store.saveCategories(schema.moveSubcategoryToParent(store.getCategories(), subOf('Food', 'Dining Out').id, mainOf('Personal Expenses').id));
  store.applyImport(store.parseBackup(file), 'merge');
  const now = store.getTransactions().find((t) => t.id === older.id);
  assert.equal(now.categoryId, mainOf('Personal Expenses').id);
  assert.equal(now.updatedAt, older.updatedAt);
});

/* ---------------------------------------------------------------- loans */

const takeLoan = (received, payable, extra = {}) =>
  add('Other Income', 'Loans', received, { loan: { payable, dueDate: '2026-10-15' }, ...extra });
const repayLoan = (loanTx, amount, extra = {}) =>
  add('Debt Payments', 'Personal Loans', amount, { loanId: loanTx.id, ...extra });
const totalsFor = (month) => {
  const all = store.getTransactions();
  const live = all.filter((t) => !t.deleted && t.date.startsWith(month));
  return schema.summarize(live, store.getCategories(), loans.buildLoans(all));
};

test('loans: borrowed money is not income; only the charge is spending, paid first; net still equals cash', () => {
  fresh();
  add('Employment Income', 'Salary / Wages', 1_000_000);
  const loan = takeLoan(500_000, 550_000);
  assert.deepEqual(loan.loan, { payable: 550_000, dueDate: '2026-10-15' });
  repayLoan(loan, 275_000, { date: '2026-09-25' });
  repayLoan(loan, 275_000, { date: '2026-10-08' });

  assert.deepEqual(totalsFor('2026-09'),
    { income: 1_000_000, spending: 50_000, savings: 0, borrowed: 500_000, repaid: 225_000, loanCost: 50_000, exchanged: 0, net: 1_225_000, count: 3 });
  assert.deepEqual(totalsFor('2026-10'),
    { income: 0, spending: 0, savings: 0, borrowed: 0, repaid: 275_000, loanCost: 0, exchanged: 0, net: -275_000, count: 1 });
});

test('loans: a payment smaller than the charge is all cost, and loanCost shows it was paid', () => {
  fresh();
  const loan = takeLoan(345_800, 376_922);
  repayLoan(loan, 28_287);
  // The whole payment is the lender's charge: an expense, not borrowed money paid back.
  assert.deepEqual(totalsFor('2026-09'),
    { income: 0, spending: 28_287, savings: 0, borrowed: 345_800, repaid: 0, loanCost: 28_287, exchanged: 0, net: 317_513, count: 2 });
  assert.equal(loans.buildLoans(store.getTransactions()).byId.get(loan.id).left, 348_635);
});

test('loans: old entries without loan details count as before (income, and spending)', () => {
  fresh();
  const old = add('Other Income', 'Loans', 300_000);
  const paid = add('Debt Payments', 'Personal Loans', 320_000);
  assert.equal('loan' in old, false, 'no loan field unless one was given');
  assert.equal('loanId' in paid, false);
  assert.deepEqual(totalsFor('2026-09'),
    { income: 300_000, spending: 320_000, savings: 0, borrowed: 0, repaid: 0, loanCost: 0, exchanged: 0, net: -20_000, count: 2 });
  const upgraded = store.updateTransaction(old.id, { loan: { payable: 320_000, dueDate: '2026-10-15' } });
  assert.deepEqual(upgraded.loan, { payable: 320_000, dueDate: '2026-10-15' }, 'editing an old entry can make it a tracked loan');
  assert.equal(totalsFor('2026-09').borrowed, 300_000);
});

test('loans: validation of the loan, the link, and the amounts', () => {
  fresh();
  const due = '2026-10-15';
  assert.throws(() => add('Employment Income', 'Salary / Wages', 500_000, { loan: { payable: 550_000, dueDate: due } }), /Loans/);
  assert.throws(() => takeLoan(500_000, 450_000), /can't be less than the amount received/);
  assert.throws(() => takeLoan(500_000, 550_000.5), /payable/);
  assert.throws(() => takeLoan(-500_000, 550_000), /above zero/);
  assert.throws(() => add('Other Income', 'Loans', 500_000, { loan: { payable: 550_000, dueDate: '2026-09-01' } }), /due date/);
  assert.throws(() => add('Other Income', 'Loans', 500_000, { loan: { payable: 550_000, dueDate: '2026-02-30' } }), /due date/);

  const loan = takeLoan(500_000, 550_000);
  assert.throws(() => add('Food', 'Groceries', 10_000, { loanId: loan.id }), /Debt Payments/);
  assert.throws(() => repayLoan({ id: 'aaaaaaaa-0000-4000-8000-000000000000' }, 10_000), /no longer exists/);
  assert.throws(() => repayLoan(loan, -10_000), /above zero/);
  assert.throws(() => repayLoan(loan, 550_001), /more than the .*550,000 left/);

  const first = repayLoan(loan, 500_000);
  assert.throws(() => repayLoan(loan, 50_001), /more than the .*50,000 left/);
  assert.equal(store.updateTransaction(first.id, { amount: 550_000 }).amount, 550_000, 'an edit does not count itself against what is left');
  assert.throws(() => store.updateTransaction(first.id, { amount: 550_001 }), /more than/);
});

test("loans: a loan with repayments can't be deleted or emptied, and payable can't drop below what is paid", () => {
  fresh();
  const loan = takeLoan(500_000, 550_000);
  const r = repayLoan(loan, 520_000);
  assert.throws(() => store.deleteTransaction(loan.id), /Delete its 1 repayment first/);
  assert.throws(() => store.updateTransaction(loan.id, { loan: null }), /1 repayment/);
  assert.throws(() => store.updateTransaction(loan.id, { loan: { payable: 510_000, dueDate: '2026-10-15' } }), /already been repaid/);

  // Settled early for less: payable comes down to what was paid, and the loan is done.
  store.updateTransaction(loan.id, { loan: { payable: 520_000, dueDate: '2026-10-15' } });
  const book = loans.buildLoans(store.getTransactions());
  assert.equal(book.byId.get(loan.id).status, 'paid');
  assert.equal(book.costShareOf(r.id), 20_000, 'the cost is what was actually paid over the amount received');

  store.deleteTransaction(r.id);
  store.deleteTransaction(loan.id);
  assert.equal(loans.buildLoans(store.getTransactions()).byId.size, 0);
});

test('loans: changing currency rescales the amount payable too', () => {
  fresh();
  const loan = takeLoan(500_000, 550_000);
  store.changeCurrency('USD');
  const now = store.getTransactions().find((t) => t.id === loan.id);
  assert.deepEqual([now.amount, now.loan.payable], [50_000_000, 55_000_000]);
});

test('loans: version 2 data gets the loan flags on the built-in categories', () => {
  const v2Tree = schema.defaultCategories().map((m) => ({
    ...m, repaysLoans: undefined, subs: m.subs.map((s) => ({ ...s, isLoan: undefined })),
  }));
  const migrated = store.migrate({ schemaVersion: 2, categories: v2Tree, transactions: [] });
  const cats = schema.sanitizeCategories(migrated.categories);
  assert.equal(schema.findSub(cats, 'inc.other', 'inc.other.loans').isLoan, true);
  assert.equal(schema.findMain(cats, 'exp.debt').repaysLoans, true);
  assert.equal(cats.flatMap((m) => m.subs).filter((s) => s.isLoan).length, 1);
  assert.deepEqual(store.migrate({ schemaVersion: 2, transactions: [] }).categories, undefined, 'no tree, nothing to flag');
});

test('loans: a backup round trip keeps the loan and its repayments', () => {
  fresh();
  const loan = takeLoan(500_000, 550_000, { note: 'MoKash' });
  repayLoan(loan, 100_000);
  const before = store.getState().transactions;
  const file = JSON.stringify(store.exportBackup());
  localStorage.clear();
  store.init();
  store.applyImport(store.parseBackup(file), 'replace');
  assert.deepEqual(store.getState().transactions, before);
});

/* --------------------------------------------------------------- backup */

test('export → clear storage → import restores everything exactly', () => {
  fresh();
  store.updateSettings({ currency: 'UGX', currencyConfirmed: true, privacyMode: true, theme: 'dark' });
  let cats = store.getCategories();
  const food = mainOf('Food');
  cats = schema.addSub(cats, food.id, { name: 'Street snacks', emoji: '🌽', color: '#f97316' });
  cats = schema.updateItem(cats, subOf('Food', 'Groceries').id, { enabled: false });
  cats = schema.addMain(cats, { type: 'income', name: 'Side hustle', emoji: '🛠️' });
  store.saveCategories(cats);
  add('Food', 'Groceries', 50_000, { note: 'Naalya, "market" — café, x,y' });
  const gone = add('Food', 'Dining Out', 9_000);
  store.deleteTransaction(gone.id);
  add('Other Income', 'Other (Specify)', 1_000_000, { note: 'Refund', date: '2026-08-31' });

  const before = store.getState();
  const file = JSON.stringify(store.exportBackup());

  localStorage.clear();
  store.init();
  assert.equal(store.getTransactions().length, 0, 'storage really is empty');

  const parsed = store.parseBackup(file);
  const report = store.previewImport(parsed);
  assert.equal(report.found, 2, 'the preview counts live transactions');
  assert.equal(report.removed, 1);
  assert.equal(report.added, 3);
  assert.equal(report.customCategories, 2);
  assert.equal(report.mergeBlocked, false);
  store.applyImport(parsed, 'replace');

  const after = store.getState();
  assert.deepEqual(after.settings, { ...before.settings, currencyConfirmed: true });
  assert.deepEqual(after.categories, before.categories);
  assert.deepEqual(after.transactions, before.transactions);
  assert.equal(after.schemaUpdatedAt, before.schemaUpdatedAt, 'the tree keeps its edit time');
  // copied before sorting: getState() hands back the live document, and sorting it in place
  // would quietly reorder what the next assertion re-reads from storage
  assert.deepEqual([...after.sync.dirty].sort(), [...before.transactions.map((t) => t.id), 'schema', 'settings'].sort(),
    'and the restored ledger is queued for upload');
  store.init(); // and it persisted
  assert.deepEqual(store.getState(), after);
});

test('merge is by UUID; the newer updatedAt wins; nothing is duplicated', () => {
  fresh();
  const a = add('Food', 'Groceries', 1000);
  const b = add('Food', 'Groceries', 2000);
  const backupText = JSON.stringify(store.exportBackup());

  store.updateTransaction(a.id, { amount: 1111 });          // local is newer than the backup
  const backup = JSON.parse(backupText);
  backup.transactions.find((t) => t.id === b.id).amount = 2222;
  backup.transactions.find((t) => t.id === b.id).updatedAt = new Date(Date.now() + 60_000).toISOString(); // backup newer
  const extra = { ...backup.transactions[0], id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', amount: 3333 };
  backup.transactions.push(extra);

  const parsed = store.parseBackup(JSON.stringify(backup));
  const report = store.previewImport(parsed);
  assert.deepEqual([report.added, report.updated, report.same], [1, 1, 1]);
  store.applyImport(parsed, 'merge');

  const amounts = Object.fromEntries(store.getTransactions().map((t) => [t.id, t.amount]));
  assert.deepEqual(amounts, { [a.id]: 1111, [b.id]: 2222, [extra.id]: 3333 });
  store.applyImport(parsed, 'merge');
  assert.equal(store.getTransactions().length, 3, 're-importing the same file adds nothing');
});

test('merge brings in custom categories the backup needs', () => {
  fresh();
  const cats = schema.addMain(store.getCategories(), { type: 'expense', name: 'Pets' });
  store.saveCategories(cats);
  const pets = cats.find((m) => m.name === 'Pets');
  store.addTransaction({ type: 'expense', amount: 5000, categoryId: pets.id, date: '2026-09-01' });
  const file = JSON.stringify(store.exportBackup());

  fresh(); // a second device that has never heard of "Pets"
  store.applyImport(store.parseBackup(file), 'merge');
  assert.equal(schema.labelFor(store.getCategories(), pets.id, null).main, 'Pets');
  assert.equal(store.getTransactions().length, 1);
});

test('merge refuses to mix currencies; an empty device adopts the backup currency', () => {
  fresh();
  store.changeCurrency('USD');
  add('Food', 'Groceries', 1000);
  const usdFile = JSON.stringify(store.exportBackup());

  fresh();
  add('Food', 'Groceries', 5000); // UGX data on this device
  const parsed = store.parseBackup(usdFile);
  const report = store.previewImport(parsed);
  assert.equal(report.mergeBlocked, true);
  assert.throws(() => store.applyImport(parsed, 'merge'), /uses UGX/);
  store.applyImport(parsed, 'replace');
  assert.equal(store.getSettings().currency, 'USD');

  fresh(); // empty device
  store.applyImport(parsed, 'merge');
  assert.equal(store.getSettings().currency, 'USD');
});

test('import validation: bad files are refused, bad records are skipped and counted', () => {
  fresh();
  assert.throws(() => store.parseBackup('nope'), /not valid JSON/);
  assert.throws(() => store.parseBackup('[]'), /does not look like/);
  assert.throws(() => store.parseBackup('{"transactions":{}}'), /does not look like/);
  assert.throws(() => store.parseBackup('{"app":"Other","transactions":[]}'), /different app/);
  assert.throws(() => store.parseBackup(JSON.stringify({ schemaVersion: store.SCHEMA_VERSION + 1, transactions: [] })), /newer version/);
  assert.throws(() => store.parseBackup(JSON.stringify({ transactions: [], categories: [{ id: 'x', type: 'bad' }] })), /damaged/);

  const good = add('Food', 'Groceries', 1000);
  const file = store.exportBackup();
  file.transactions.push(
    { ...good, id: 'bbbbbbbb-1', amount: 12.5 },
    { ...good, id: 'bbbbbbbb-2', date: '2026-13-01' },
    { ...good, id: 'bbbbbbbb-3', type: 'income', categoryId: 'inc.employment', subCategoryId: null, currency: 'EUR' },
    { ...good },
    'junk',
  );
  const parsed = store.parseBackup(JSON.stringify(file));
  assert.equal(parsed.backup.transactions.length, 1);
  assert.equal(parsed.skipped.length, 5);
  assert.equal(store.previewImport(parsed).skipped, 5);
});

test('CSV export: the six columns, plain amounts, escaping, and formula defusing', () => {
  fresh();
  add('Food', 'Groceries', 50_000, { note: 'Milk, "fresh"\nand bread', date: '2026-09-02' });
  add('Employment Income', 'Salary / Wages', 2_000_000, { date: '2026-09-01' });
  add('Other Expenses', 'Other (Specify)', 7_000, { note: '=HYPERLINK("http://x")', date: '2026-09-03' });
  const gone = add('Food', 'Dining Out', 1, { date: '2026-09-04' });
  store.deleteTransaction(gone.id);

  const csv = buildCsv(store.getState());
  assert.ok(csv.startsWith('﻿date,type,main category,sub-category,amount,currency,amount in UGX,got,note\r\n'));
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[1], '2026-09-01,Income,Employment Income,Salary / Wages,2000000,UGX,2000000,,');
  assert.equal(lines[2], '2026-09-02,Expense,Food,Groceries,50000,UGX,50000,,"Milk, ""fresh""\nand bread"');
  assert.equal(lines[3], `2026-09-03,Expense,Other Expenses,Other (Specify),7000,UGX,7000,,"'=HYPERLINK(""http://x"")"`);
  assert.ok(!csv.includes('Dining Out'), 'deleted transactions are not exported');

  store.changeCurrency('USD');
  assert.ok(buildCsv(store.getState()).includes('2026-09-01,Income,Employment Income,Salary / Wages,2000000.00,USD,2000000.00,,'));
});

/* ---------------------------------------------------------------- currency exchange */

const buyRwf = (gave, got, extra = {}) =>
  add('Other Expenses', 'Currency exchange', gave, { exchange: { amount: got, currency: 'RWF' }, date: '2026-09-18', ...extra });
const spendRwf = (mainName, subName, amount, extra = {}) => add(mainName, subName, amount, { currency: 'RWF', date: '2026-09-20', ...extra });
const cashTotals = (month = '2026-09') => {
  const all = store.getTransactions();
  const cash = fx.buildCash(all, store.getSettings().currency);
  const live = all.filter((t) => !t.deleted && t.date.startsWith(month)).map(cash.inMain);
  return schema.summarize(live, store.getCategories(), loans.buildLoans(all));
};

test('exchange: the flag stays on an expense sub-category only', () => {
  const cats = schema.defaultCategories();
  assert.equal(schema.isExchangeCategory(cats, 'exp.other', 'exp.other.currency-exchange'), true);
  assert.equal(schema.isExchangeCategory(cats, 'exp.other', 'exp.other.fees'), false);
  const sub = schema.findSub(cats, 'exp.other', 'exp.other.currency-exchange');
  const onIncome = cats.map((m) => (m.id === 'inc.other' ? { ...m, subs: [...m.subs, { ...sub, id: 'inc.other.x' }] } : m));
  assert.equal(schema.findSub(schema.sanitizeCategories(onIncome), 'inc.other', 'inc.other.x').isExchange, false, 'income can\'t buy currency');
});

test('exchange: not income or spending; a franc expense counts at what the francs cost', () => {
  fresh();
  add('Employment Income', 'Salary / Wages', 1_000_000);
  const ex = buyRwf(350_000, 100_000);
  const lunch = spendRwf('Food', 'Dining Out', 5_000);
  assert.deepEqual([ex.currency, ex.amount, ex.exchange], ['UGX', 350_000, { amount: 100_000, currency: 'RWF' }]);
  assert.deepEqual([lunch.currency, lunch.amount], ['RWF', 5_000]);
  assert.equal(schema.bucketOf(store.getCategories(), ex), 'exchanged');
  const t = cashTotals();
  assert.deepEqual([t.income, t.spending, t.exchanged, t.net], [1_000_000, 17_500, 350_000, 982_500]);
});

test('exchange: spending more than is left is refused, saying what is left', () => {
  fresh();
  buyRwf(350_000, 100_000);
  spendRwf('Food', 'Dining Out', 13_000);
  assert.throws(() => spendRwf('Food', 'Groceries', 87_001), /more than the RF\s87,000 you have left\. Record the exchange first\./);
  spendRwf('Food', 'Groceries', 87_000);
  assert.throws(() => spendRwf('Food', 'Groceries', 1), /You have no RWF left\. Record the exchange first\./);
});

test('exchange: savings, repayments and amounts at or below zero stay in the main currency', () => {
  fresh();
  buyRwf(350_000, 100_000);
  assert.throws(() => spendRwf('Savings & Investments', 'Savings Accounts', 5_000), /Savings stay in USh\. Only spending can be in RWF\./);
  assert.throws(() => spendRwf('Food', 'Dining Out', -500), /An amount in RWF must be above zero\./);
  const loan = takeLoan(100_000, 110_000);
  assert.throws(() => spendRwf('Debt Payments', 'Personal Loans', 5_000, { loanId: loan.id }), /A loan repayment stays in USh\./);
});

test('exchange: the category and the fields must agree', () => {
  fresh();
  assert.throws(() => add('Other Expenses', 'Fees', 5_000, { exchange: { amount: 1_000, currency: 'RWF' } }), /Only a Currency exchange expense can record currency bought\./);
  assert.throws(() => add('Other Expenses', 'Currency exchange', 5_000), /Enter what you got for this exchange\./);
  assert.throws(() => buyRwf(5_000, 1_000, { exchange: { amount: 1_000, currency: 'UGX' } }), /already in UGX/);
  assert.throws(() => buyRwf(5_000, 0), /what you got must be a whole number above zero/);
});

test('exchange: one whose francs are spent cannot be deleted, shrunk or recategorised', () => {
  fresh();
  const ex = buyRwf(350_000, 100_000);
  const lunch = spendRwf('Food', 'Dining Out', 13_000);
  assert.throws(() => store.deleteTransaction(ex.id), /RF\s13,000 of your RWF spending came from this exchange\. Delete those expenses first\./);
  assert.throws(() => store.updateTransaction(ex.id, { exchange: { amount: 10_000, currency: 'RWF' } }),
    /RF\s13,000 of your RWF spending came from this exchange, so it can't get less than RF\s13,000\./);
  store.updateTransaction(ex.id, { exchange: { amount: 13_000, currency: 'RWF' } });
  assert.throws(() => store.updateTransaction(ex.id, { subCategoryId: subOf('Other Expenses', 'Fees').id, exchange: null }), /came from this exchange/);
  store.deleteTransaction(lunch.id);
  store.deleteTransaction(ex.id);
  assert.equal(store.getTransactions().filter((t) => !t.deleted).length, 0);
});

test('exchange: editing a franc expense counts its own francs as available', () => {
  fresh();
  buyRwf(350_000, 100_000);
  const gift = spendRwf('Personal Expenses', 'Gifts', 60_000);
  store.updateTransaction(gift.id, { amount: 100_000 });
  assert.throws(() => store.updateTransaction(gift.id, { amount: 100_001 }), /more than the RF\s100,000 you have left/);
});

test('exchange: restoring a deleted franc expense is checked like a new one', () => {
  fresh();
  buyRwf(350_000, 100_000);
  const first = spendRwf('Food', 'Groceries', 60_000);
  store.deleteTransaction(first.id);
  spendRwf('Food', 'Groceries', 50_000);
  assert.throws(() => store.restoreTransaction(first.id), /more than the RF\s50,000 you have left/);
});

test('exchange: entries in another currency survive a reload and a backup round trip', () => {
  fresh();
  buyRwf(350_000, 100_000);
  spendRwf('Food', 'Dining Out', 5_000);
  const before = cashTotals();
  store.init();
  assert.equal(store.getTransactions().length, 2, 'nothing skipped as "different currency"');
  const parsed = store.parseBackup(JSON.stringify(store.exportBackup()));
  assert.equal(parsed.skipped.length, 0);
  store.applyImport(parsed, 'replace');
  assert.deepEqual(cashTotals(), before);
});

test('exchange: the main currency cannot change while money in another currency is recorded', () => {
  fresh();
  buyRwf(350_000, 100_000);
  assert.throws(() => store.changeCurrency('USD'), /RWF/);
  assert.equal(store.getSettings().currency, 'UGX');
});

test('exchange: version 3 data gets the Currency exchange sub-category', () => {
  const v3Tree = schema.defaultCategories().map((m) => ({ ...m, subs: m.subs.filter((s) => s.id !== 'exp.other.currency-exchange') }));
  const migrated = store.migrate({ schemaVersion: 3, categories: v3Tree, transactions: [] });
  const cats = schema.sanitizeCategories(migrated.categories);
  assert.equal(schema.isExchangeCategory(cats, 'exp.other', 'exp.other.currency-exchange'), true);
  assert.equal(cats.flatMap((m) => m.subs).filter((s) => s.isExchange).length, 1);
  const again = store.migrate({ schemaVersion: 3, categories: migrated.categories, transactions: [] });
  assert.equal(again.categories.flatMap((m) => m.subs).filter((s) => s.id === 'exp.other.currency-exchange').length, 1, 'never added twice');
  assert.deepEqual(store.migrate({ schemaVersion: 3, transactions: [] }).categories, undefined, 'no tree, nothing to add');
});

test('exchange: a backup keeps a foreign expense, skips foreign income with nothing it counts as', () => {
  fresh();
  buyRwf(350_000, 100_000);
  const lunch = spendRwf('Food', 'Dining Out', 5_000);
  const file = store.exportBackup();
  file.transactions.push({ ...lunch, id: 'cccccccc-1', type: 'income', categoryId: 'inc.employment', subCategoryId: null });
  const parsed = store.parseBackup(JSON.stringify(file));
  assert.equal(parsed.backup.transactions.length, 2);
  assert.equal(parsed.skipped.length, 1);
});

test('exchange: the CSV says what each line counted as, and what an exchange got', () => {
  fresh();
  buyRwf(350_000, 100_000);
  spendRwf('Food', 'Dining Out', 5_000, { note: 'Lunch' });
  const lines = buildCsv(store.getState()).slice(1).split('\r\n');
  assert.equal(lines[1], '2026-09-18,Exchange,Other Expenses,Currency exchange,350000,UGX,,100000 RWF,');
  assert.equal(lines[2], '2026-09-20,Expense,Food,Dining Out,5000,RWF,17500,,Lunch');
});

/* ---------------------------------------------------------------- income received in another currency */

const earnRwf = (amount, worth, extra = {}) =>
  add('Employment Income', 'Bonuses', amount, { currency: 'RWF', worth, date: '2026-09-28', ...extra });

test('foreign income: counts at what it was worth on the day, and joins the cash after older francs', () => {
  fresh();
  buyRwf(350_000, 100_000);
  spendRwf('Food', 'Groceries', 95_000);
  const pay = earnRwf(50_000, 180_000);
  assert.deepEqual([pay.type, pay.currency, pay.amount, pay.worth], ['income', 'RWF', 50_000, 180_000]);
  assert.equal(schema.bucketOf(store.getCategories(), pay), 'income');
  assert.throws(() => spendRwf('Food', 'Dining Out', 55_001, { date: '2026-09-29' }), /more than the RF\s55,000 you have left/);
  const later = spendRwf('Food', 'Dining Out', 20_000, { date: '2026-09-29' });
  const cash = fx.buildCash(store.getTransactions(), 'UGX');
  assert.equal(cash.valueOf(later.id), 71_500, 'RF 5,000 old francs at 3.5, then RF 15,000 of the pay at 3.6');
  assert.equal(cash.byCurrency.get('RWF').left, 35_000);
  const t = cashTotals();
  assert.deepEqual([t.income, t.spending, t.exchanged, t.net], [180_000, 404_000, 350_000, -224_000]);
});

test('foreign income: refused at or below zero, as a loan, or without what it counts as', () => {
  fresh();
  assert.throws(() => add('Employment Income', 'Bonuses', 5_000, { currency: 'RWF' }), /Enter what this income counts as in USh\./);
  assert.throws(() => earnRwf(5_000, 0), /what it counts as must be a whole number above zero/);
  assert.throws(() => earnRwf(5_000, 17.5), /what it counts as must be a whole number above zero/);
  assert.throws(() => earnRwf(-500, 1_750), /An amount in RWF must be above zero\./);
  assert.throws(() => add('Other Income', 'Loans', 50_000, { currency: 'RWF', worth: 175_000, loan: { payable: 55_000, dueDate: '2026-10-15' } }), /A loan stays in USh\./);
  assert.throws(() => add('Other Income', 'Loans', 50_000, { currency: 'RWF', worth: 175_000 }), /A loan stays in USh\./);
  assert.throws(() => add('Employment Income', 'Bonuses', 5_000, { worth: 5_000 }), /Only income in another currency has a counted-as value\./);
  assert.throws(() => spendRwf('Food', 'Dining Out', 5_000, { worth: 17_500 }), /only income can have a counted-as value/);
  assert.equal(store.getTransactions().length, 0);
});

test('foreign income: one whose francs are spent cannot be deleted or lowered', () => {
  fresh();
  const pay = earnRwf(50_000, 175_000);
  const lunch = spendRwf('Food', 'Dining Out', 30_000, { date: '2026-09-29' });
  assert.throws(() => store.deleteTransaction(pay.id), /RF\s30,000 of your RWF spending came from this income\. Delete those expenses first\./);
  assert.throws(() => store.updateTransaction(pay.id, { amount: 29_999 }),
    /RF\s30,000 of your RWF spending came from this income, so it can't be less than RF\s30,000\./);
  assert.throws(() => store.updateTransaction(pay.id, { currency: 'UGX', worth: null }), /came from this income/);
  store.updateTransaction(pay.id, { amount: 30_000, worth: 105_000 });
  assert.equal(fx.buildCash(store.getTransactions(), 'UGX').valueOf(lunch.id), 105_000, 'what was spent from it follows its new value');
  store.deleteTransaction(lunch.id);
  store.deleteTransaction(pay.id);
  assert.equal(store.getTransactions().filter((t) => !t.deleted).length, 0);
});

test('foreign income: survives a reload and a backup round trip, and the CSV says what it counted as', () => {
  fresh();
  earnRwf(50_000, 175_000, { note: 'Consulting' });
  spendRwf('Food', 'Dining Out', 5_000, { date: '2026-09-29' });
  const before = cashTotals();
  store.init();
  assert.equal(store.getTransactions().length, 2, 'nothing skipped as "different currency"');
  const parsed = store.parseBackup(JSON.stringify(store.exportBackup()));
  assert.equal(parsed.skipped.length, 0);
  store.applyImport(parsed, 'replace');
  assert.deepEqual(cashTotals(), before);
  assert.equal(store.getTransactions().find((t) => t.type === 'income').worth, 175_000);
  const lines = buildCsv(store.getState()).slice(1).split('\r\n');
  assert.equal(lines[1], '2026-09-28,Income,Employment Income,Bonuses,50000,RWF,175000,,Consulting');
  assert.equal(lines[2], '2026-09-29,Expense,Food,Dining Out,5000,RWF,17500,,');
});

test('foreign income: the main currency cannot change while it is recorded', () => {
  fresh();
  earnRwf(50_000, 175_000);
  assert.deepEqual(store.otherCurrencies(), ['RWF']);
  assert.throws(() => store.changeCurrency('USD'), /RWF/);
  assert.equal(store.getSettings().currency, 'UGX');
});

test('foreign income: version 4 data moves to version 5 unchanged', () => {
  assert.equal(store.SCHEMA_VERSION, 5);
  const doc = { schemaVersion: 4, settings: { currency: 'UGX' }, categories: schema.defaultCategories(), transactions: [] };
  const migrated = store.migrate(doc);
  assert.equal(migrated.schemaVersion, 5);
  assert.deepEqual(migrated.categories, doc.categories);
  assert.deepEqual(migrated.transactions, []);
});

test('foreign income: with an exchange too, a refusal names only the spending that needs the entry', () => {
  fresh();
  const ex = buyRwf(350_000, 100_000);
  const pay = earnRwf(50_000, 175_000);
  spendRwf('Food', 'Groceries', 115_000, { date: '2026-09-29' });
  assert.throws(() => store.deleteTransaction(pay.id), /RF\s15,000 of your RWF spending came from this income\./);
  assert.throws(() => store.deleteTransaction(ex.id), /RF\s65,000 of your RWF spending came from this exchange\./);
  assert.throws(() => store.updateTransaction(pay.id, { amount: 14_999 }), /so it can't be less than RF\s15,000\./);
  store.updateTransaction(pay.id, { amount: 15_000, worth: 52_500 });
});
