// A payment that settles LATER than its supplier ever has.
//
// The candidate window is learned per supplier from payments a single invoice
// settles exactly, and it allows only ONE day of slack beyond the widest lag
// ever seen. So the first time a supplier pays later than usual, its paperwork
// falls outside and the payment is reported as having none -- which sends you
// hunting for an invoice that is already filed. That happened for real: DVFG's
// December debit was exactly five DVFlora invoices from three days earlier,
// against a supplier that had settled next-day ten times running.
//
// Everything here is INVENTED. The repo is public, so this suite builds its own
// book rather than reading one of the shop's backups -- which also makes it
// deterministic, where a real book changes with every upload.
const F = require('./fixtures');
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync(F.APP + '/cost-tracker.js', 'utf8');

const NOW = '2026-12-24T12:00:00Z';

// Five single-invoice settlements, each one day after delivery, is what teaches
// the window. Amounts are all distinct, and no single invoice in the late case
// equals any payment -- otherwise a lag would be learned from a coincidence and
// the fixture would be teaching the wrong thing.
const teach = (sup, pre, days) => {
  const inv = [], tx = [];
  ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02']
    .forEach((d, k) => {
      const total = pre + k * 11.11;
      inv.push({ id: sup + '-t' + k, supplier: sup, date: d, deliveryDate: d,
                 invoiceNumber: 'T' + k, total: Math.round(total * 100) / 100, items: [] });
      tx.push({ id: sup + '-p' + k, type: 'out', date: ctShift(d, days),
                category: 'Supplies & Materials - COGS', vendor: sup,
                desc: sup, amount: Math.round(total * 100) / 100 });
    });
  return { inv, tx };
};
function ctShift(d, n) {
  return new Date(new Date(d + 'T00:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
}

const N = teach('Northfield Supply', 111.11, 1);   // learns: next day, every time
const H = teach('Harbour Greens', 211.11, 1);      // same, for the refusal case

// THE CASE. Five invoices delivered on the 7th, one payment on the 11th.
// 60 + 80 + 45 + 25.50 + 12.47 = 222.97, to the cent.
const lateInv = [60, 80, 45, 25.50, 12.47].map((total, k) => ({
  id: 'late-' + k, supplier: 'Northfield Supply', date: '2026-12-06',
  deliveryDate: '2026-12-07', invoiceNumber: 'L' + k, total: total, items: [] }));

// Paperwork the wider look DOES find, but which does not add up to the payment.
// It must stay reported as missing: a window this wide plus any slack at all is
// how subset-sum invents explanations, which is why the narrowing exists.
const nearMiss = { id: 'near-0', supplier: 'Harbour Greens', date: '2026-12-04',
                   deliveryDate: '2026-12-05', invoiceNumber: 'M0', total: 300, items: [] };

const ctData = {
  invoices: [...N.inv, ...H.inv, ...lateInv, nearMiss],
  catalog: {}, retail: {}, family: {}, familyKeywords: {}, markup: {},
  reconcileFrom: '2026-09-01', dismissedPayments: {}, noInvoiceVendors: {},
  vendorAliases: {}, supplierAliases: {},
};
const appData = { transactions: { '2026-11': [
  ...N.tx, ...H.tx,
  // the late one
  { id: 'pay-late', type: 'out', date: '2026-12-11', amount: 222.97,
    category: 'Supplies & Materials - COGS', vendor: 'Northfield Supply', desc: 'NORTHFIELD' },
  // the refusal: 5.00 more than the only paperwork the wide window can see
  { id: 'pay-near', type: 'out', date: '2026-12-14', amount: 305,
    category: 'Supplies & Materials - COGS', vendor: 'Harbour Greens', desc: 'HARBOUR' },
  // nothing of theirs is left unconsumed by then, so this must still read as
  // having no paperwork -- it is the proof a late match is consumed like any other
  { id: 'pay-none', type: 'out', date: '2026-12-18', amount: 500,
    category: 'Supplies & Materials - COGS', vendor: 'Northfield Supply', desc: 'NORTHFIELD' },
] } };

const el = () => ({ innerHTML: '', value: '', options: { length: 2 }, style: {},
                    classList: { add(){}, remove(){} }, appendChild(){}, addEventListener(){} });
const sb = { appData, notify: () => {}, escHtml: String, console,
  fmt: n => '$' + Number(n).toFixed(2), confirm: () => true, prompt: () => 'x',
  Chart: function () { return { destroy() {} }; },
  document: { getElementById: el, querySelector: el, querySelectorAll: () => [], createElement: el },
  localStorage: { store: {}, getItem(k) { return this.store[k] || null; }, setItem(k, v) { this.store[k] = v; } } };
sb.window = sb;
let out = null;
sb.__OUT__ = o => { out = o; };
sb.__CT__ = ctData;

const TAIL = [
  ';(function(){',
  '  ctData = Object.assign(ctData, __CT__);',
  '  var RealDate = Date;',
  '  Date = class extends RealDate {',
  '    constructor(...a) { return a.length ? new RealDate(...a) : new RealDate("' + NOW + '"); }',
  '    static now() { return new RealDate("' + NOW + '").getTime(); } };',
  '  var R = {};',
  '  var lags = ctVendorLags();',
  '  R.lags = lags["Northfield Supply"] || [];',
  '  R.win = ctSettlementWindow(lags, "Northfield Supply", "2026-12-11");',
  '  R.usual = ctUsualLagText(R.win);',
  '  var r = ctReconcilePayments();',
  '  var say = function (rows) { return rows.map(function (x) {',
  '      return { id: x.id, kind: x.kind, lag: x.lag, usual: x.usual, why: x._why,',
  '               picked: (x.picked || []).map(function (p) { return p.num + "@" + p.d; }),',
  '               sum: (x.picked || []).reduce(function (s, p) { return s + p.c; }, 0) }; }); };',
  '  R.late = say(r.late);',
  '  R.missing = say(r.missing);',
  '  R.explained = say(r.explained);',
  '  R.html = ctLatePaymentsHtml(r.late);',
  '  R.emptyHtml = ctLatePaymentsHtml([]) + ctLatePaymentsHtml(null);',
  '  Date = RealDate;',
  '  __OUT__(R);',
  '})();',
].join('\n');

vm.runInNewContext(src + TAIL, sb, { filename: 'cost-tracker.js' });

const fail = [];
const t = (l, c, d) => { if (!c) fail.push(l); console.log(`  ${c ? 'PASS' : 'FAIL'}  ${l}${d !== undefined ? '  [' + d + ']' : ''}`); };
const one = out.late[0] || {};
const miss = id => out.missing.find(x => x.id === id) || {};

console.log('the window this supplier taught');
t('five next-day settlements were learned', out.lags.length === 5, JSON.stringify(out.lags));
t('all of them at one day', out.lags.every(n => n === 1));
t('so the window opens only two days before the payment',
  out.win.lo === '2026-12-09' && out.win.hi === '2026-12-11',
  out.win.lo + '..' + out.win.hi);
t('and it is a learned window, not the blanket one', out.win.learned === true);
t('described as a day', out.usual === '1 day', out.usual);

console.log('\nthe payment that settled three days out');
t('it is no longer reported as having no paperwork',
  !out.missing.some(x => x.id === 'pay-late'));
t('it is reported as a late match instead', out.late.length === 1, out.late.length);
t('and it is that payment', one.id === 'pay-late', one.id);
t('all five invoices are named', (one.picked || []).length === 5, (one.picked || []).length);
t('they come to the payment exactly', one.sum === 22297, one.sum);
t('every one of them is the paperwork from the 7th',
  (one.picked || []).every(p => /@2026-12-07$/.test(p)), JSON.stringify(one.picked));
t('the lag is stated', one.lag === 4, one.lag);
t('against what the supplier usually does', one.usual === '1 day', one.usual);

console.log('\nit is reported, never passed as clean');
t('the panel renders', /matched, but settled later than usual/.test(out.html));
t('it says how late', /Settled after 4 days/.test(out.html), (out.html.match(/Settled after [^<,]*/) || [])[0]);
t('and what the usual is', /usual is 1 day/.test(out.html));
t('the invoices can be opened from it', /ctOpenInvoice/.test(out.html));
t('and the total is shown', /\$222\.97/.test(out.html));
t('and with no late payments the panel is absent entirely',
  out.emptyHtml === '', JSON.stringify(out.emptyHtml));

console.log('\nthe wider look is allowed to find paperwork, not to explain it away');
t('a payment $5 over its only nearby invoice stays unmatched',
  out.missing.some(x => x.id === 'pay-near'));
t('and is NOT claimed as a late match',
  !out.late.some(x => x.id === 'pay-near'));
t('its row says their usual window held nothing',
  /nothing inside their usual/.test(miss('pay-near').why || ''), miss('pay-near').why);
t('and names what the wider look did find',
  /is 1 invoice/.test(miss('pay-near').why || ''));
t('with the closest figure', /closest 300\.00/.test(miss('pay-near').why || ''));

console.log('\na late match is consumed like any other');
t('a later payment cannot settle the same five invoices again',
  out.missing.some(x => x.id === 'pay-none'));
t('and says plainly that nothing of theirs is left',
  /no unmatched invoice near that date/.test(miss('pay-none').why || ''),
  miss('pay-none').why);

console.log('\nnothing else moved');
t('the five teaching payments are all still clean',
  !out.missing.concat(out.explained, out.late).some(x => /-p\d$/.test(x.id)),
  JSON.stringify(out.missing.map(x => x.id)));
t('exactly two payments remain unmatched', out.missing.length === 2, out.missing.length);

console.log(fail.length ? `\n${fail.length} FAILURES:\n` + fail.join('\n') : '\nall assertions passed');
process.exit(fail.length ? 1 : 0);
