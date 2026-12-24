// The OneStem credit-card deposit reader.
//
// What this reader has to get right is not addition -- the file adds up fine
// on its own -- it is three distinctions that the file does not make:
//
//   a fee charged vs a fee RETURNED        (sign, and the two sheets disagree)
//   a commission vs a web SERVICE CHARGE   (one column, two different things)
//   this month's rows vs a STRAGGLER       (transaction date outside the pull)
//
// Each of those, got wrong, produces a number that looks perfectly reasonable.
// So most of what is below is the awkward cases, and the real-file half checks
// the answers against the report's own period totals rather than against
// figures typed into this file.
const F = require('./fixtures');
const fs = require('fs');
const path = require('path');
const OS = require(path.join(F.APP, 'onestem.js'));
const X = require(path.join(F.APP, 'xlsx.js'));

// deposits.js is browser code: it reaches for osParseDate, osIso and appData
// as globals rather than importing them. Standing them up here is what lets
// the money rules be tested without a DOM.
global.osParseDate = OS.osParseDate;
global.osIso = OS.osIso;
global.appData = { dailySales: {}, transactions: {} };
const DP = require(path.join(F.APP, 'deposits.js'));

let fails = 0;
const r2 = n => Math.round(n * 100) / 100;
function ok(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { console.log('  PASS  ' + name); return; }
  fails++;
  console.log('  FAIL  ' + name);
  console.log('          got  ' + JSON.stringify(got));
  console.log('          want ' + JSON.stringify(want));
}
function okTrue(name, cond, detail) {
  if (cond) { console.log('  PASS  ' + name); return; }
  fails++;
  console.log('  FAIL  ' + name);
  if (detail) console.log('          ' + detail);
}

// ---------------------------------------------------------------------------
// Reading money out of cells
// ---------------------------------------------------------------------------
ok('a number passes through', DP.dpMoney(12.34), 12.34);
ok('a dollar string is read', DP.dpMoney('$1,234.56'), 1234.56);
ok('a negative keeps its sign', DP.dpMoney(-30.14), -30.14);
ok('parentheses mean negative', DP.dpMoney('(5.65)'), -5.65);
ok('a blank is nothing, not NaN', DP.dpMoney(''), 0);
ok('so is a missing cell', DP.dpMoney(null), 0);
ok('and so is a word', DP.dpMoney('Matched'), 0);

// A shifted column is the failure this guards: a customer name landing in the
// Amount column must stop the row, not be read as zero and silently lose a
// deposit's worth of fees.
okTrue('a blank cell counts as money', DP.dpLooksMoney(''));
okTrue('so does a genuinely absent one', DP.dpLooksMoney(null));
okTrue('a number is money', DP.dpLooksMoney(-0.01));
okTrue('a formatted amount is money', DP.dpLooksMoney('$1,234.56'));
okTrue('a name is not', !DP.dpLooksMoney('Jane Smith'));
okTrue('neither is a status word', !DP.dpLooksMoney('Deposited'));

// ---------------------------------------------------------------------------
// Finding the header
// ---------------------------------------------------------------------------
// Neither sheet starts with its headings, and the Deposits sheet has TWO
// header rows -- a narrow one over the period totals and the wide one over the
// table. Matching on position would read the wrong one; matching on the names
// required is what tells them apart.
const depRows = [
  ['Credit Card Deposit Report'],
  ['2026-12-01 to 2026-12-04 · America/New_York'],
  ['Filters', 'Status: All'],
  [],
  ['Currency', 'Card collections', 'OneStem fees', 'Merchant fees', 'Net deposited'],
  ['USD', 1000, -25, -30, 945],
  [],
  ['Card collections include refunds.'],
  [],
  ['Deposit', 'Bank date', 'Status', 'Card collections', 'OneStem fees', 'Merchant fees', 'Deposit amount', 'Difference', 'Breakdown'],
  ['Deposit #14039', 46359, 'Deposited', 900, -22.5, -27, 850.5, 0, 'Matches deposit'],
];
ok('the period-total header is found by its own names',
   DP.dpFindHeader(depRows, ['card collections', 'net deposited']).row, 4);
ok('the table header is a different row', DP.dpFindHeader(depRows, ['deposit', 'deposit amount']).row, 9);
ok('a header that is not there is not invented', DP.dpFindHeader(depRows, ['tax collected']), null);
okTrue('prose containing a heading word is not mistaken for the header',
  DP.dpFindHeader([['Amount less fees = net in deposit.'], ['Amount', 'Merchant fees', 'OneStem fees']],
                  ['amount', 'merchant fees', 'onestem fees']).row === 1);

// ---------------------------------------------------------------------------
// The whole workbook, synthetically
// ---------------------------------------------------------------------------
// 46357 is 2026-12-01; the report writes a time fraction on every date.
const SER = { '2026-11-07': 46333, '2026-12-01': 46357, '2026-12-02': 46358, '2026-12-03': 46359 };
const txHead = ['Deposit', 'Bank date', 'Transaction date', 'Activity', 'Order amounts',
                'Currency', 'Amount', 'Merchant fees', 'OneStem fees', 'Net in deposit', 'Order match'];
function tx(dep, bank, date, activity, order, amount, merch, one) {
  return ['Deposit #' + dep, SER[bank] + 0.79, SER[date] + 0.42, activity, order, 'USD',
          amount, merch, one, r2(amount - merch - one), 'Matched'];
}
function book(txRows, opts) {
  const o = opts || {};
  return {
    names: ['Deposits', 'Transactions'],
    sheets: {
      Deposits: [
        ['Credit Card Deposit Report'],
        [(o.period || '2026-12-01 to 2026-12-04') + ' · America/New_York'],
        [],
        ['Currency', 'Card collections', 'OneStem fees', 'Merchant fees', 'Net deposited'],
        ['USD', o.coll == null ? 0 : o.coll, o.one == null ? 0 : o.one,
         o.merch == null ? 0 : o.merch, o.net == null ? 0 : o.net],
        [],
        ['Deposit', 'Bank date', 'Status', 'Bank account', 'Card collections', 'OneStem fees',
         'Merchant fees', 'Deposit amount', 'Difference', 'Breakdown'],
      ].concat(o.deposits || []),
      Transactions: [
        ['Transactions'],
        [(o.period || '2026-12-01 to 2026-12-04') + ' · America/New_York'],
        [],
        txHead,
      ].concat(txRows),
    },
  };
}

const plain = DP.dpParseWorkbook(book([
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10003 — 80.00', 80, 2.62, 0.48),
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10005 — 45.00', 45, 1.61, 0.27),
], { coll: 125, one: -0.75, merch: -4.23, net: 120.02 }));
ok('two rows read, no problems', [plain.rows.length, plain.problems.length], [2, 0]);
ok('the period comes off the report\'s own second line',
   plain.period, { from: '2026-12-01', to: '2026-12-04' });
ok('the serial date becomes the day the card was charged', plain.rows[0].iso, '2026-12-02');
ok('the period totals are read and un-signed for display',
   plain.stated, { collections: 125, onestem: 0.75, merchant: 4.23, net: 120.02 });

const shifted = DP.dpParseWorkbook(book([
  ['Deposit #1', 46358.79, 46358.42, 'Payment', '#1 — 10', 'USD', 'Jane Smith', 1.22, 0.26, 8.52, 'Matched'],
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10005 — 45.00', 45, 1.61, 0.27),
]));
ok('a row with a name where money belongs is skipped, not read as zero',
   [shifted.rows.length, shifted.problems.length], [1, 1]);
okTrue('and it says which column was wrong', /amount=/.test(shifted.problems[0].why), shifted.problems[0].why);

okTrue('the wrong workbook is refused by name',
  /credit card deposit report/i.test(DP.dpParseWorkbook({ names: ['Daily Summary'], sheets: { 'Daily Summary': [[]] } }).error));
okTrue('a Transactions sheet without a transaction date is refused rather than guessed',
  /Transaction date/.test(DP.dpParseWorkbook({
    names: ['Transactions'],
    sheets: { Transactions: [['Deposit', 'Amount', 'Merchant fees', 'OneStem fees'],
                             ['Deposit #1', 10, 0.3, 0.06]] },
  }).error));

// ---------------------------------------------------------------------------
// Sign: a fee charged against a fee RETURNED
// ---------------------------------------------------------------------------
// The Deposits sheet writes a fee as a deduction (-30.14); the Transactions
// sheet writes the same fee positive (5.47). Dropping the sign to make the
// expense positive is the obvious move and it is wrong, because a 'Fee
// returned' row is negative on the Transactions sheet and has to SUBTRACT.
// This is the shape of a $1.08 test order refunded a few minutes later.
const refunded = DP.dpParseWorkbook(book([
  tx(13782, '2026-12-02', '2026-12-01', 'Payment', '#10012 — 1.08', 1.08, 0.33, 0.01),
  tx(13782, '2026-12-02', '2026-12-01', 'Refund', '#10012 — -1.08', -1.08, 0, 0),
  tx(13782, '2026-12-02', '2026-12-01', 'Fee returned', '#10012 — 1.08', 0, 0, -0.01),
]));
const refMonths = DP.dpByMonth(refunded.rows, refunded.period);
ok('a refunded sale collects nothing', refMonths['2026-11'].collections, 0);
ok('OneStem gave their cent back', refMonths['2026-11'].onestem, 0);
ok('the card processor kept its 33c', refMonths['2026-11'].merchant, 0.33);
ok('so the month is 33c out of pocket on a sale that never happened', refMonths['2026-11'].net, -0.33);

// A month that nets to a REFUND of fees must stay negative. Flipping the sign
// to make it a tidy positive expense books a credit as a cost.
const credit = DP.dpByMonth(DP.dpParseWorkbook(book([
  tx(13782, '2026-12-02', '2026-12-01', 'Fee returned', '#10012 — 1.08', 0, -0.40, -0.01),
])).rows, { from: '2026-12-01', to: '2026-12-04' });
ok('a net fee return stays negative', [credit['2026-11'].merchant, credit['2026-11'].onestem], [-0.4, -0.01]);

// ---------------------------------------------------------------------------
// Stragglers: a transaction date outside the period the report was pulled for
// ---------------------------------------------------------------------------
// A November payment whose refund finally settled in December rides along in a
// December deposit carrying its ORIGINAL transaction date. It belongs to
// November -- but November's row in this file is three stragglers, not the
// month, and the day check must not compare that against everything 7 November
// actually took.
const straggler = DP.dpParseWorkbook(book([
  tx(13782, '2026-12-02', '2026-11-07', 'Payment', '#10100 — 1.08', 1.08, 0.33, 0.01),
  tx(13782, '2026-12-02', '2026-11-07', 'Refund', '#10100 — -1.08', -1.08, 0, 0),
  tx(13782, '2026-12-02', '2026-11-07', 'Fee returned', '#10100 — 1.08', 0, 0, -0.01),
  tx(13782, '2026-12-02', '2026-12-01', 'Payment', '#10002 — 120.00', 120, 3.78, 0.72),
]));
const sMonths = DP.dpByMonth(straggler.rows, straggler.period);
ok('the straggler makes its own month', Object.keys(sMonths).sort(), ['2026-10', '2026-11']);
okTrue('and is marked as not being that month', sMonths['2026-10'].stragglers === true);
okTrue('while the real month is not', sMonths['2026-11'].stragglers === false);
ok('the straggler still carries its 33c of fee to November', sMonths['2026-10'].merchant, 0.33);

global.appData.dailySales = {
  '2026-10': { 7: { 'os-card': { s: 900, t: 75 }, _tips: 20 } },   // a real November day
  '2026-11': { 1: { 'os-card': { s: 110.75, t: 9.25 }, _tips: 0 } },
};
const sDays = DP.dpDayCheck(straggler.rows, straggler.period);
ok('only the day inside the period is checked', sDays.map(d => d.key + ':' + d.d), ['2026-11:1']);
ok('and it ties', sDays[0].off, 0);
ok('without the period, the straggler day would report a false shortfall',
   DP.dpDayCheck(straggler.rows, null).find(d => d.key === '2026-10').off, -995);
global.appData.dailySales = {};

// ---------------------------------------------------------------------------
// Commission vs web service charge
// ---------------------------------------------------------------------------
// Both land in the OneStem fees column with nothing to tell them apart. The
// amounts below are invented -- this repo is public -- but the fees are the
// real arithmetic: a shop order pays 0.6%, and a web order's fee is the
// customer's checkout service charge plus sales tax at the DELIVERY
// jurisdiction's rate, which is what makes the two separable at all.
// 8.99 x 1.08375 = 9.74 (Westchester), 8.99 x 1.08875 = 9.79 (Yonkers),
// 6.99 x 1.08875 = 7.61. One shop order is deliberately UNDER the rate: a
// wire-out's retained relay fee sits outside OneStem's commission base.
const WEB_AMOUNTS = [160, 185, 90];
const mixed = [
  { amount: 40, onestem: 0.24, orders: '#10001 — 40.00', iso: '2026-12-01' },
  { amount: 120, onestem: 0.72, orders: '#10002 — 120.00', iso: '2026-12-01' },
  { amount: 80, onestem: 0.48, orders: '#10003 — 80.00', iso: '2026-12-02' },
  { amount: 125, onestem: 0.75, orders: '#10004 — 125.00', iso: '2026-12-02' },
  { amount: 45, onestem: 0.27, orders: '#10005 — 45.00', iso: '2026-12-02' },
  { amount: 95, onestem: 0.57, orders: '#10006 — 95.00', iso: '2026-12-02' },
  { amount: 100, onestem: 0.54, orders: '#10007 — 100.00', iso: '2026-12-02' },
  { amount: 65, onestem: 0.39, orders: '#10008 — 65.00', iso: '2026-12-02' },
  { amount: 160, onestem: 9.74, orders: '#10009 — 160.00', iso: '2026-12-02' },
  { amount: 185, onestem: 9.79, orders: '#10010 — 185.00', iso: '2026-12-02' },
  { amount: 90, onestem: 7.61, orders: '#10011 — 90.00', iso: '2026-12-02' },
];
const split = DP.dpSplitOneStemFee(mixed);
ok('the three web orders are picked out', split.web.map(w => w.order), ['#10009', '#10010', '#10011']);
ok('their whole fee is the pass-through, 9.74 + 9.79 + 7.61', split.passthrough, 27.14);
ok('the commission is what is left', split.commission, 3.96);
okTrue('the rate lands on 0.6%', Math.abs(split.rate - 0.006) < 0.0002, String(split.rate));
ok('nothing is lost between the two', r2(split.commission + split.passthrough),
   r2(mixed.reduce((s, r) => s + r.onestem, 0)));

// THE BUG THIS REPLACED. Taking the EXCESS over the commission as the service
// charge came out close enough to look right, and was wrong by the commission
// those orders never paid. A web order pays the service charge INSTEAD of the
// commission, and 9.74 being exactly 8.99 x 1.08375 is what proves it. The
// wrong answer is recomputed here rather than quoted, so the gap is the
// fixture's own and cannot go stale.
const excess = r2(mixed.filter(r => WEB_AMOUNTS.includes(r.amount))
  .reduce((a, r) => a + (r.onestem - r.amount * split.rate), 0));
okTrue('a web order pays no commission on top of its service charge',
  Math.abs(split.passthrough - (9.74 + 9.79 + 7.61)) < 0.005 &&
  split.passthrough - excess > 2, String(split.passthrough) + ' vs ' + String(excess));

// Cent-rounding on tiny orders is what skews a plain median: 0.01 on 1.08
// reads as 0.93%, half again the real rate.
const withTests = mixed.concat([
  { amount: 1.08, onestem: 0.01, orders: '#10012 — 1.08', iso: '2026-12-01' },
  { amount: 1.08, onestem: 0.01, orders: '#10013 — 1.08', iso: '2026-12-01' },
]);
const split2 = DP.dpSplitOneStemFee(withTests);
ok('two $1.08 tests do not move the answer', [split2.passthrough, split2.commission], [27.14, 3.98]);
okTrue('nor the rate', Math.abs(split2.rate - 0.006) < 0.0002, String(split2.rate));

const shopOnly = DP.dpSplitOneStemFee(mixed.slice(0, 8));
ok('a month with no web orders reports none', shopOnly.web, []);
ok('and all of it as commission', shopOnly.commission, 3.96);

ok('too few rows to find a middle returns nothing rather than guessing',
   DP.dpSplitOneStemFee(mixed.slice(0, 3)), null);
ok('a column that is plainly not a commission is refused',
   DP.dpSplitOneStemFee(mixed.map(r => ({ ...r, onestem: r.amount * 0.5 }))), null);

// ---------------------------------------------------------------------------
// The day check against the day book
// ---------------------------------------------------------------------------
// Card collections are gross: sales, tax and tips, which is how the day book
// holds them too. Invented amounts summing to 940.00, so the day book below
// has to carry 820 of sales, 68 of tax and 52 of tips to agree with it.
global.appData.dailySales = { '2026-11': { 2: { 'os-card': { s: 820, t: 68 }, _tips: 52 } } };
const dayRows = DP.dpParseWorkbook(book([
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10009 — 160.00', 160, 4.94, 9.74),
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10010 — 185.00', 185, 5.67, 9.79),
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10011 — 90.00', 90, 2.91, 7.61),
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10001 — 40.00', 40, 1.46, 0.24),
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10002 — 120.00', 120, 3.78, 0.72),
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10003 — 80.00', 80, 2.62, 0.48),
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10004 — 125.00', 125, 3.93, 0.75),
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10005 — 45.00', 45, 1.61, 0.27),
  tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10006 — 95.00', 95, 3.06, 0.57),
])).rows;
const dayOut = DP.dpDayCheck(dayRows, { from: '2026-12-01', to: '2026-12-04' });
ok('the day book and the card machine agree to the cent on Dec 2',
   [dayOut.length, dayOut[0].ours, dayOut[0].theirs, dayOut[0].off], [1, 940, 940, 0]);

global.appData.dailySales = {};
ok('a day with nothing imported says so rather than reporting a difference',
   DP.dpDayCheck(dayRows, { from: '2026-12-01', to: '2026-12-04' })[0].ours, null);

global.appData.dailySales = { '2026-11': { 2: { 'os-card': { s: 800, t: 68 }, _tips: 52 } } };
ok('a real difference is reported with its size',
   DP.dpDayCheck(dayRows, { from: '2026-12-01', to: '2026-12-04' })[0].off, 20);
global.appData.dailySales = {};

// ---------------------------------------------------------------------------
// A report covering TWO months, entered one month at a time
// ---------------------------------------------------------------------------
// Two months in one file is the ordinary case, not an awkward one: the
// instruction is to pull a few days past month end, so the last day of the
// month settles into the next one and rides along in the same report. Entering
// the first month used to throw the whole import away, which took the second
// month's button with it -- the same file then had to be uploaded again to
// reach a month it had already read.
(function twoMonths() {
  const notes = [];
  let confirms = 0;
  global.MONTHS_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  global.dsMonthEnd = (y, m) =>
    `${y}-${String(m + 1).padStart(2, '0')}-${new Date(y, m + 1, 0).getDate()}`;
  global.dsMarkDone = () => {};
  global.saveData = () => {};
  global.renderDailySalesPanel = () => {};
  global.renderLedger = () => {};
  global.auditLabel = () => {};
  global.notify = (m, bad) => notes.push((bad ? '!' : '') + m);
  global.fmt = n => '$' + Math.abs(n).toFixed(2);
  global.escHtml = s => String(s == null ? '' : s);
  global.jsArg = s => String(s);
  global.confirm = () => { confirms++; return true; };
  global.appData.transactions = {};

  // One November straggler that settled into a December deposit, and two
  // December payments. 2026-10 is November, 2026-11 December: zero-based.
  const parsed = DP.dpParseWorkbook(book([
    tx(14039, '2026-12-01', '2026-11-07', 'Payment', '#10001 — 60.00', 60, 1.85, 0.36),
    tx(14039, '2026-12-01', '2026-12-01', 'Payment', '#10003 — 80.00', 80, 2.62, 0.48),
    tx(14039, '2026-12-03', '2026-12-02', 'Payment', '#10005 — 45.00', 45, 1.61, 0.27),
  ], { coll: 185, one: -1.11, merch: -6.08, net: 177.81 }));
  ok('the two-month file parses with no problems', parsed.problems, []);

  DP.dpBuild(parsed, { file: 'two-months.xlsx' });
  const buttons = () => (DP.dpReportHtml().match(/dpConfirm\('([^']+)'\)/g) || [])
    .map(s => s.match(/'([^']+)'/)[1]);
  const rowsIn = k => (global.appData.transactions[k] || []).length;

  ok('both months are offered', buttons(), ['2026-10', '2026-11']);

  DP.dpConfirm('2026-10');
  okTrue('the panel is still open after entering the first month',
         DP.dpReportHtml() !== '', 'panel went blank');
  ok('and the second month still has its button', buttons(), ['2026-11']);
  okTrue('the first month reads as entered, not as a duplicate warning',
         /✓ Entered/.test(DP.dpReportHtml())
           && !/already in that month/.test(DP.dpReportHtml()));
  // November's straggler carries both a merchant fee and a OneStem fee, so it
  // is two rows there as well. December is still untouched -- that nothing is
  // in it here, and two rows are in it after the next call, is the whole point.
  ok('only the first month has rows so far', [rowsIn('2026-10'), rowsIn('2026-11')], [2, 0]);

  DP.dpConfirm('2026-11');
  ok('the second month enters from the SAME upload',
     [rowsIn('2026-10'), rowsIn('2026-11')], [2, 2]);
  ok('and nothing is left to enter', buttons(), []);
  ok('neither month needed the duplicate confirm', confirms, 0);
  ok('both were reported', notes, ['Entered $2.21 for Nov 2026', 'Entered $4.98 for Dec 2026']);

  // What went in must still be the file's own fee totals, split the documented
  // way: merchant fees and OneStem's cut as two rows, never netted together.
  const all = Object.keys(global.appData.transactions)
    .reduce((s, k) => s.concat(global.appData.transactions[k]), []);
  ok('what was entered equals the report\'s own fees',
     r2(all.reduce((s, t) => s + t.amount, 0)), r2(6.08 + 1.11));
  ok('every row is Payment Processing, dated its own month end',
     all.map(t => t.category + ' ' + t.date).sort(),
     ['Payment Processing 2026-11-30', 'Payment Processing 2026-11-30',
      'Payment Processing 2026-12-31', 'Payment Processing 2026-12-31']);

  // Re-uploading is still guarded: the point of keeping the import alive is to
  // finish ONE file, not to lose the double-entry warning.
  DP.dpBuild(parsed, { file: 'two-months.xlsx' });
  ok('a fresh upload offers both months again', buttons(), ['2026-10', '2026-11']);
  okTrue('and warns that rows are already there',
         /already in that month/.test(DP.dpReportHtml()));
  DP.dpConfirm('2026-11');
  ok('which now goes through the duplicate confirm', confirms, 1);

  DP.dpDismiss();
  ok('closing the panel clears it', DP.dpReportHtml(), '');
  global.appData.transactions = {};
})();

// ---------------------------------------------------------------------------
// Against the shop's real deposit report
// ---------------------------------------------------------------------------
// The check that matters: our per-month figures, grouped by transaction date,
// must still add back to the totals the file states for itself. Those are
// computed by OneStem from the bank's side, so agreeing with them is a far
// better test than any figure typed into this file.
const realPath = F.findFile('credit-card-deposit-report-*.xlsx');
if (!realPath) {
  console.log('  note  no real deposit report on this machine — synthetic checks only');
  process.exit(fails ? 1 : 0);
}
(async () => {
  const wb = await X.xlsxRead(fs.readFileSync(realPath));
  const p = DP.dpParseWorkbook(wb);
  okTrue('the real report parses', !p.error, p.error);
  ok('with no unreadable rows', p.problems, []);
  okTrue('and a period off its own header', !!p.period, JSON.stringify(p.period));

  const months = DP.dpByMonth(p.rows, p.period);
  const sum = k => r2(Object.values(months).reduce((s, m) => s + m[k], 0));
  ok('card collections tie to the file\'s own period total', sum('collections'), p.stated.collections);
  ok('merchant fees tie', sum('merchant'), p.stated.merchant);
  ok('OneStem fees tie', sum('onestem'), p.stated.onestem);
  ok('and so does what reached the bank', sum('net'), p.stated.net);

  // Every deposit's own breakdown, from the Transactions sheet rather than the
  // Deposits one -- the two are written by different code and must agree.
  p.deposits.forEach(d => {
    const mine = p.rows.filter(r => r.deposit === d.id);
    if (!mine.length) return;
    const net = r2(mine.reduce((s, r) => s + r.amount - r.merchant - r.onestem, 0));
    ok(d.id + ' rebuilt from its own transactions', net, d.amount);
  });

  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('  FAIL  threw: ' + e.message); process.exit(1); });
