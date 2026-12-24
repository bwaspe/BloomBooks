// Rearranging the cost dashboard, and sorting the invoice list.
//
// Both are DOM features in a project with no test framework and no jsdom, so
// this stands up just enough of a DOM for the ordering logic to run against --
// children, insertBefore, dataset, a class list. The drag itself needs eyes;
// what is checked here is everything a wrong answer would be invisible in: which
// blocks exist, what order they end up in, that the saved order survives a
// block being added or removed, and that the sort is stable.
//
// The block keys are read out of index.html itself, so CT_DASH_DEFAULT cannot
// quietly drift from the markup it is supposed to mirror.
const F = require('./fixtures');
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync(F.APP + '/cost-tracker.js', 'utf8');
const html = fs.readFileSync(F.APP + '/index.html', 'utf8');

const markupKeys = [...html.matchAll(/data-ct-block="([\w-]+)"/g)].map(m => m[1]);
const markupTitles = [...html.matchAll(/data-ct-block="[\w-]+" data-ct-title="([^"]+)"/g)]
  .map(m => m[1]);

// --- the smallest DOM that can hold an ordered list of blocks ---
class El {
  constructor(tag) {
    this.tagName = (tag || 'div').toUpperCase();
    this.children = []; this.dataset = {}; this.parentNode = null;
    this._class = new Set(); this.innerHTML = ''; this.style = {};
    Object.defineProperty(this, 'className', {
      get: () => [...this._class].join(' '),
      set: v => { this._class = new Set(String(v).split(/\s+/).filter(Boolean)); },
    });
    this.classList = {
      add: c => this._class.add(c),
      remove: c => this._class.delete(c),
      contains: c => this._class.has(c),
      toggle: (c, on) => { if (on === undefined) on = !this._class.has(c);
                           if (on) this._class.add(c); else this._class.delete(c); return on; },
    };
  }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return this.parentNode.children[i + 1] || null;
  }
  _detach(n) { const i = this.children.indexOf(n); if (i >= 0) this.children.splice(i, 1); }
  appendChild(n) {
    if (n.parentNode) n.parentNode._detach(n);
    n.parentNode = this; this.children.push(n); return n;
  }
  insertBefore(n, ref) {
    if (n.parentNode) n.parentNode._detach(n);
    n.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(n); else this.children.splice(i, 0, n);
    return n;
  }
  querySelector(sel) {
    if (sel === ':scope > .ct-block-bar') {
      return this.children.find(c => c._class.has('ct-block-bar')) || null;
    }
    return null;
  }
  getBoundingClientRect() { return { top: 0, bottom: 0, height: 0 }; }
  addEventListener() {}
}

const stack = new El('div');
markupKeys.forEach((k, i) => {
  const b = new El('div');
  b._class.add('ct-block');
  b.dataset.ctBlock = k;
  b.dataset.ctTitle = markupTitles[i] || k;
  stack.appendChild(b);
});
const arrange = new El('div'), sortBar = new El('div');
const byId = { 'ct-dash-stack': stack, 'ct-dash-arrange': arrange, 'ct-invoice-sort': sortBar };

const saved = [];
const sb = {
  appData: { transactions: {} }, console, escHtml: String,
  fmt: n => '$' + Number(n).toFixed(2), notify: () => {}, confirm: () => true,
  Chart: function () { return { destroy() {} }; },
  document: {
    getElementById: id => byId[id] || null,
    createElement: t => new El(t),
    querySelector: () => null, querySelectorAll: () => [],
  },
  localStorage: { store: {}, getItem(k) { return this.store[k] || null; },
                  setItem(k, v) { this.store[k] = v; } },
  __SAVED__: () => saved.push(1),
};
sb.window = sb;
let out = null;
sb.__OUT__ = o => { out = o; };

// Invented invoices, deliberately shaped to catch a sort that is not stable:
// two from one supplier on one day with no number between them.
sb.__INV__ = [
  { id: 'a', supplier: 'Northfield Supply', date: '2026-10-05', deliveryDate: '2026-10-05',
    invoiceNumber: 'B-200', total: 50, items: [{}, {}, {}] },
  { id: 'b', supplier: 'Harbour Greens', date: '2026-10-09', deliveryDate: '2026-10-11',
    invoiceNumber: 'A-100', total: 300, items: [{}] },
  { id: 'c', supplier: 'Harbour Greens', date: '2026-10-09', deliveryDate: '2026-10-11',
    invoiceNumber: '', total: 300, items: [{}, {}] },
  { id: 'd', supplier: 'Abbey Sundries', date: '2026-10-01', deliveryDate: '',
    invoiceNumber: 'C-300', total: 125.5, items: [] },
];

const TAIL = [
  ';(function(){',
  '  ctData.invoices = __INV__;',
  '  ctSave = function () { __SAVED__(); };',   // no storage in this harness
  '  var R = {};',
  '  var keys = function () { return ctDashBlocks().map(function (e) {',
  '      return e.dataset.ctBlock; }); };',
  '  R.markupOrder = keys();',
  '  R.defaults = CT_DASH_DEFAULT.slice();',
  // no saved order yet -> the markup's own order, untouched
  '  ctApplyDashOrder();',
  '  R.untouched = keys();',
  // a saved order is honoured
  '  ctData.dashOrder = ["history", "missing"];',
  '  ctApplyDashOrder();',
  '  R.partial = keys();',
  // a block the saved order has never heard of is appended, never dropped
  '  ctData.dashOrder = CT_DASH_DEFAULT.slice().reverse().filter(function (k) {',
  '      return k !== "alerts"; });',
  '  ctApplyDashOrder();',
  '  R.withNewBlock = keys();',
  // and one it names that no longer exists is simply skipped
  '  ctData.dashOrder = ["history", "gone-away", "missing"];',
  '  R.resolved = ctDashOrder();',
  // moving by the arrows, and saving
  '  ctDashResetOrder();',
  '  ctRenderRearrangeBars();',
  '  ctDashMove("history", -1);',
  '  R.movedUp = keys();',
  '  ctDashMove(keys()[0], -1);',
  '  R.cannotLeaveTheTop = keys();',
  '  ctDashMove(keys()[keys().length - 1], 1);',
  '  R.cannotLeaveTheBottom = keys();',
  '  R.savedOrder = (ctData.dashOrder || []).slice();',
  // the bars
  '  R.bar = (ctDashBlocks()[0].querySelector(":scope > .ct-block-bar") || {}).innerHTML || "";',
  '  R.lastBar = (ctDashBlocks()[ctDashBlocks().length - 1]',
  '      .querySelector(":scope > .ct-block-bar") || {}).innerHTML || "";',
  '  R.barCount = ctDashBlocks().filter(function (e) {',
  '      return !!e.querySelector(":scope > .ct-block-bar"); }).length;',
  '  ctRenderRearrangeBars();',
  '  R.barCountAgain = ctDashBlocks().filter(function (e) {',
  '      return !!e.querySelector(":scope > .ct-block-bar"); }).length;',
  '  R.childCount = ctDashBlocks()[0].children.length;',
  // reset
  '  ctDashResetOrder();',
  '  R.afterReset = keys();',
  // --- the invoice list ---
  '  var ids = function (l) { return l.map(function (i) { return i.id; }).join(""); };',
  '  ctData.invoiceSort = null;',
  '  R.sortDefault = ctInvoiceSort();',
  '  R.byDate = ids(ctSortInvoices(__INV__));',
  '  ctSetInvoiceSort("total");   R.byTotal = ids(ctSortInvoices(__INV__));',
  '  ctSetInvoiceSort("total");   R.byTotalAsc = ids(ctSortInvoices(__INV__));',
  '  R.totalDir = ctInvoiceSort().dir;',
  '  ctSetInvoiceSort("supplier"); R.bySupplier = ids(ctSortInvoices(__INV__));',
  '  R.supplierDir = ctInvoiceSort().dir;',
  '  ctSetInvoiceSort("items");   R.byItems = ids(ctSortInvoices(__INV__));',
  '  ctSetInvoiceSort("number");  R.byNumber = ids(ctSortInvoices(__INV__));',
  '  ctSetInvoiceSort("number");  R.byNumberDesc = ids(ctSortInvoices(__INV__));',
  '  ctSetInvoiceSort("number");',
  '  R.stable = ids(ctSortInvoices(__INV__)) === ids(ctSortInvoices(__INV__.slice().reverse()));',
  '  ctData.invoiceSort = { key: "nonsense", dir: "sideways" };',
  '  R.nonsense = ctInvoiceSort();',
  '  ctData.invoiceSort = { key: "date", dir: "desc" };',
  '  ctInvoiceSortHtml();',
  '  R.sortHtml = __SORTBAR__().innerHTML;',
  '  var keep = ctData.invoices; ctData.invoices = [];',
  '  ctInvoiceSortHtml();',
  '  R.sortHtmlEmpty = __SORTBAR__().innerHTML;',
  '  ctData.invoices = keep;',
  '  R.saves = __SAVES__();',
  '  __OUT__(R);',
  '})();',
].join('\n');
sb.__SORTBAR__ = () => sortBar;
sb.__SAVES__ = () => saved.length;

vm.runInNewContext(src + TAIL, sb, { filename: 'cost-tracker.js' });

const fail = [];
const t = (l, c, d) => { if (!c) fail.push(l); console.log(`  ${c ? 'PASS' : 'FAIL'}  ${l}${d !== undefined ? '  [' + d + ']' : ''}`); };

console.log('the markup and the default order are the same list');
t('index.html carries eleven reorderable blocks', markupKeys.length === 11, markupKeys.length);
t('every one of them has a title', markupTitles.length === markupKeys.length,
  markupTitles.length);
t('CT_DASH_DEFAULT names exactly those blocks, in that order',
  out.defaults.join() === out.markupOrder.join(),
  out.defaults.join() + '  vs  ' + out.markupOrder.join());

console.log('\napplying a saved order');
t('with nothing saved the page is left exactly as written',
  out.untouched.join() === out.markupOrder.join(), out.untouched.join());
t('a partial order puts those two first and keeps the rest behind',
  out.partial.slice(0, 2).join() === 'history,missing' && out.partial.length === 11,
  out.partial.join());
t('and keeps every block', [...out.partial].sort().join() === [...out.markupOrder].sort().join());
t('a block the saved order never heard of is appended, not lost',
  out.withNewBlock.indexOf('alerts') === out.withNewBlock.length - 1,
  out.withNewBlock.join());
t('a block it names that no longer exists is skipped',
  out.resolved.indexOf('gone-away') < 0 && out.resolved.length === 11,
  out.resolved.join());

console.log('\nthe arrows');
t('a block moves up one place',
  out.movedUp.indexOf('history') === out.markupOrder.indexOf('history') - 1,
  out.movedUp.join());
t('the top block cannot be pushed off the top',
  out.cannotLeaveTheTop.join() === out.movedUp.join());
t('nor the bottom one off the bottom',
  out.cannotLeaveTheBottom.join() === out.movedUp.join());
t('the new order is saved', out.savedOrder.join() === out.movedUp.join(), out.savedOrder.join());
t('and saving actually wrote something', out.saves > 0, out.saves);

console.log('\nthe bars shown while rearranging');
t('every block gets one', out.barCount === 11, out.barCount);
t('rendering twice does not give it two', out.barCountAgain === 11, out.barCountAgain);
t('nor leave the block with a second child', out.childCount === 1, out.childCount);
t('a bar carries a grip', /ct-grip/.test(out.bar));
t('and the block name from the markup',
  markupTitles.some(x => out.bar.indexOf(x) >= 0), out.bar.slice(0, 120));
const btns = h => [...String(h).matchAll(/<button([^>]*)>\s*([↑↓])\s*<\/button>/g)]
  .map(m => ({ arrow: m[2], off: /disabled/.test(m[1]) }));
t('a bar offers both arrows', btns(out.bar).length === 2, JSON.stringify(btns(out.bar)));
t('the first block cannot be moved up',
  btns(out.bar).find(b => b.arrow === '↑').off === true);
t('but can be moved down',
  btns(out.bar).find(b => b.arrow === '↓').off === false);
t('the last block cannot be moved down',
  btns(out.lastBar).find(b => b.arrow === '↓').off === true);
t('but can be moved up',
  btns(out.lastBar).find(b => b.arrow === '↑').off === false);

console.log('\nputting it back');
t('reset restores the order index.html was written in',
  out.afterReset.join() === out.markupOrder.join(), out.afterReset.join());

console.log('\nsorting the invoice list');
t('it starts newest first, as it always did',
  out.sortDefault.key === 'date' && out.sortDefault.dir === 'desc',
  JSON.stringify(out.sortDefault));
t('by date: the two from the 11th, then the 5th, then the undated one',
  out.byDate === 'bcad', out.byDate);
t('by total, biggest first', out.byTotal === 'bcda', out.byTotal);
t('clicking the same column again turns it round', out.byTotalAsc === 'adbc', out.byTotalAsc);
t('and the direction is remembered as ascending', out.totalDir === 'asc', out.totalDir);
t('a new column starts in the direction that column is wanted in',
  out.supplierDir === 'asc', out.supplierDir);
t('by supplier, A to Z', out.bySupplier === 'dbca', out.bySupplier);
t('by line count, most lines first', out.byItems === 'acbd', out.byItems);
t('by invoice number, A to Z', out.byNumber === 'badc', out.byNumber);
t('with the one that never had a number last, not first',
  out.byNumber[3] === 'c', out.byNumber);
t('and still last when the column is reversed', out.byNumberDesc[3] === 'c', out.byNumberDesc);
t('the order does not depend on the order it was given in', out.stable === true);
t('a saved sort nobody recognises falls back to date, newest first',
  out.nonsense.key === 'date' && out.nonsense.dir === 'desc', JSON.stringify(out.nonsense));

console.log('\nthe sort bar');
t('it offers all five columns', (out.sortHtml.match(/<button/g) || []).length === 5,
  (out.sortHtml.match(/<button/g) || []).length);
t('and marks the one in use', /class="on"/.test(out.sortHtml));
t('with the direction shown', /↓/.test(out.sortHtml));
t('with no invoices at all it offers nothing', out.sortHtmlEmpty === '',
  JSON.stringify(out.sortHtmlEmpty));

console.log(fail.length ? `\n${fail.length} FAILURES:\n` + fail.join('\n') : '\nall assertions passed');
process.exit(fail.length ? 1 : 0);
