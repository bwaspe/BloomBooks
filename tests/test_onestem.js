// The OneStem day-book reader.
//
// xlsx.js and onestem.js both export under module.exports, deliberately, so
// this suite requires them rather than running them through a vm like the
// older files: they touch no appData and no DOM, which is the whole reason the
// money rules live there and not in the panel.
//
// The real-file half checks both inputs against the shop's actual Dec 1
// reports AND against each other. Those are two different OneStem exports
// written by two different code paths, so agreeing to the cent is a far better
// check than either one matching a figure typed into this file.
const F = require('./fixtures');
const fs = require('fs');
const path = require('path');
const OS = require(path.join(F.APP, 'onestem.js'));
const X = require(path.join(F.APP, 'xlsx.js'));

let fails = 0;
const r2 = n => Math.round(n * 100) / 100;
function ok(name, got, want) {
  const good = JSON.stringify(got) === JSON.stringify(want);
  if (good) { console.log('  PASS  ' + name); return; }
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
// Allocating across payment methods
// ---------------------------------------------------------------------------
// The parts must sum to the whole EXACTLY. Allocating at full precision and
// rounding each part is how a split bills a cent more than the order it came
// from, which is a bug this shop has already been bitten by once.
ok('one payment takes all of it', OS.osSplitCents(10000, [{ id: 'a', amount: 100 }]).map(x => x.cents), [10000]);
ok('an even two-way split', OS.osSplitCents(10000, [{ id: 'a', amount: 50 }, { id: 'b', amount: 50 }]).map(x => x.cents), [5000, 5000]);
ok('an odd cent goes to one side, not both', OS.osSplitCents(10001, [{ id: 'a', amount: 50 }, { id: 'b', amount: 50 }]).map(x => x.cents).reduce((a, b) => a + b, 0), 10001);
ok('a negative total (a refund) still sums', OS.osSplitCents(-10001, [{ id: 'a', amount: -50 }, { id: 'b', amount: -50 }]).map(x => x.cents).reduce((a, b) => a + b, 0), -10001);
ok('nothing to allocate', OS.osSplitCents(0, [{ id: 'a', amount: 10 }]).map(x => x.cents), [0]);
ok('no payment carries anything', OS.osSplitCents(500, [{ id: 'a', amount: 0 }]).map(x => x.cents), [0]);

// Sweep: three-way splits across awkward totals, the parts must always close.
let drift = 0, swept = 0;
for (let cents = -2000; cents <= 2000; cents += 7) {
  for (let a = 1; a <= 13; a += 3) for (let b = 1; b <= 13; b += 4) for (let c = 1; c <= 13; c += 5) {
    const parts = OS.osSplitCents(cents, [{ id: 'a', amount: a }, { id: 'b', amount: b }, { id: 'c', amount: c }]);
    const sum = parts.reduce((s, p) => s + p.cents, 0);
    swept++;
    if (sum !== cents) drift++;
  }
}
okTrue('three-way splits always close (' + swept + ' swept)', drift === 0, drift + ' drifted');

// ---------------------------------------------------------------------------
// One order -> channels
// ---------------------------------------------------------------------------
const split = OS.osAllocate({
  total: 108.35, tax: 8.35, tips: 0, base: 100, taxed: true,
  pays: { 'os-card': 54.175, 'os-cash': 54.175 },
});
ok('a split tender allocates sales to the cent',
   r2(split.parts['os-card'].s + split.parts['os-cash'].s), 100);
ok('a split tender allocates tax to the cent',
   r2(split.parts['os-card'].t + split.parts['os-cash'].t), 8.35);

// An order charged no tax is exempt however taxable its contents look. The
// churches carry a full product total AND a delivery charge against zero tax;
// counting that base as taxable inflates the figure the filing asks for.
const exempt = OS.osAllocate({ total: 100, tax: 0, tips: 0, base: 100, taxed: false, pays: { 'os-house': 100 } });
ok('an exempt order contributes no taxable base', exempt.parts['os-house'].x, 0);
ok('an exempt order still contributes sales', exempt.parts['os-house'].s, 100);

// Tips are revenue but never a taxable receipt, and never part of the channel
// figure -- they sit on their own line so the treatment can flip later.
const tipped = OS.osAllocate({ total: 115, tax: 8.38, tips: 6.62, base: 100, taxed: true, pays: { 'os-card': 115 } });
ok('tips are out of the channel sales figure', tipped.parts['os-card'].s, 100);

const nothing = OS.osAllocate({ total: 50, tax: 0, tips: 0, base: 50, taxed: false, pays: {} });
ok('an order with no payment method allocates nothing', nothing.allocated, false);

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------
ok('ISO, as the Details sheet writes it', OS.osParseDate('2026-12-01'), { y: 2026, m: 11, d: 1 });
ok('the screen\'s own wording', OS.osParseDate('Dec 1, 2026'), { y: 2026, m: 11, d: 1 });
ok('a full month name', OS.osParseDate('December 1, 2026'), { y: 2026, m: 11, d: 1 });
ok('an Excel serial, as the tax report writes it', OS.osParseDate(46357), { y: 2026, m: 11, d: 1 });
ok('not a date', OS.osParseDate('Period total'), null);
// A serial must not go through a local Date: west of Greenwich that lands a
// sale on the day before.
ok('a serial does not slip a day in a western timezone', OS.osParseDate(46357.95), { y: 2026, m: 11, d: 1 });

// ---------------------------------------------------------------------------
// The paste, and the ways it goes wrong
// ---------------------------------------------------------------------------
const HEAD = ['Order', 'Customer', 'Activity', 'Products', 'Discounts', 'Delivery',
              'Relay charges', 'Sales tax', 'Tips', 'OneStem Payable',
              'Outgoing Wire Orders', 'Total sales', 'Cash', 'Check',
              'Credit cards', 'House account', 'Total sales'];
const row = (ord, cust, act, prod, tax, total, card, house) =>
  [ord, cust, act, prod, '$0.00', '$0.00', '$0.00', tax, '$0.00', '$0.00', '$0.00',
   total, '$0.00', '$0.00', card, house, total];
const paste = (hdr, rows, extra) => ['Sales for Dec 1, 2026', '', rows.length + ' entries', '']
  .concat(hdr, [].concat.apply([], rows), ['1–' + rows.length + ' of ' + rows.length], extra || []).join('\n');

const good = OS.osParsePaste(paste(HEAD, [
  row('#1', 'A Customer', 'Order placed', '$100.00', '$8.38', '$108.38', '$108.38', '$0.00'),
  row('#2', 'A Church', 'Order placed', '$50.00', '$0.00', '$50.00', '$0.00', '$50.00'),
]));
ok('the paste states its own date', OS.osIso(good.date), '2026-12-01');
ok('two rows read', good.rows.length, 2);
ok('the repeated Total sales column is kept apart', good.names.filter(n => n.indexOf('total sales') === 0), ['total sales', 'total sales#2']);

const gr = OS.osReadOrders(good.names, good.rows, good.date);
ok('both rows parse', gr.orders.length, 2);
ok('both rows pass the identity', OS.osCheckOrders(gr.orders), []);
const gd = OS.osBuildDays(gr.orders);
ok('card sales land tax-exclusive', gd.days['2026-11'][1]['os-card'].s, 100);
ok('the exempt church lands with no taxable base', gd.days['2026-11'][1]['os-house'].x, 0);

// A BLANK CUSTOMER SHIFTS EVERY COLUMN AFTER IT. The stride is fixed, so the
// row must be refused rather than filed with a card sale read as a house
// account -- which is what makes the money-shaped check load-bearing.
const slipped = paste(HEAD, [row('#1', 'A Customer', 'Order placed', '$100.00', '$8.38', '$108.38', '$108.38', '$0.00')])
  .replace('\nA Customer\n', '\n');
const sp = OS.osParsePaste(slipped);
const sr = OS.osReadOrders(sp.names, sp.rows, sp.date);
okTrue('a slipped row is refused, not misfiled', sr.orders.length === 0 && sr.problems.length === 1,
       'orders ' + sr.orders.length + ', problems ' + JSON.stringify(sr.problems));

// A RANGE WOULD PUT A WHOLE WEEK ON ONE DAY, because the rows carry no date.
const ranged = OS.osParsePaste('Sales for Dec 1, 2026 to Dec 7, 2026\n\nOrder\nCustomer\nActivity\n');
okTrue('a date range is refused rather than flattened', ranged.ranged === true && !ranged.date);

// A row whose parts do not add up to its total is reported, not swallowed.
const bentRows = [row('#1', 'A Customer', 'Order placed', '$100.00', '$8.38', '$999.00', '$999.00', '$0.00')];
const bent = OS.osParsePaste(paste(HEAD, bentRows));
const br = OS.osReadOrders(bent.names, bent.rows, bent.date);
okTrue('a row that does not add up is reported', OS.osCheckOrders(br.orders).length === 1);

// The screen DROPS a payment column it has no activity for, so a narrower
// table is normal and must still read.
const NARROW = HEAD.filter(h => h !== 'Check' && h !== 'Cash');
const nrow = r => r.filter((_, i) => HEAD[i] !== 'Check' && HEAD[i] !== 'Cash');
const narrow = OS.osParsePaste(paste(NARROW,
  [nrow(row('#1', 'A Customer', 'Order placed', '$100.00', '$8.38', '$108.38', '$108.38', '$0.00'))]));
const nr = OS.osReadOrders(narrow.names, narrow.rows, narrow.date);
ok('a day missing payment columns still reads', nr.orders.length, 1);
ok('and only the columns present become channels', nr.payCols.map(p => p.id), ['os-card', 'os-house']);

// ---------------------------------------------------------------------------
// Against the shop's real Dec 1 reports
// ---------------------------------------------------------------------------
const xlsxPath = F.findFile('sales-summary-2026-12-01-to-2026-12-01*.xlsx');
if (!xlsxPath) {
  console.log('  note  the real Dec 1 reports are not on this machine — synthetic checks only');
  process.exit(fails ? 1 : 0);
}
(async () => {
  const wb = await X.xlsxRead(fs.readFileSync(xlsxPath));
  const A = OS.osParseWorkbook(wb);
  const ra = OS.osReadOrders(A.names, A.rows, null);
  ok('real export: 14 rows read', ra.orders.length, 14);
  ok('real export: no problems', ra.problems, []);
  ok('real export: every row passes the identity', OS.osCheckOrders(ra.orders), []);
  const ba = OS.osBuildDays(ra.orders);
  const day = ba.days['2026-11'][1];
  const sales = r2(Object.keys(day).filter(k => k[0] !== '_').reduce((s, k) => s + day[k].s, 0));
  const tax = r2(Object.keys(day).filter(k => k[0] !== '_').reduce((s, k) => s + day[k].t, 0));
  ok('real export: the day is 417.00 tax-exclusive', sales, 417);
  ok('real export: tax is 31.57', tax, 31.57);
  ok('real export: it ties to the report\'s own Total sales', r2(sales + tax), A.stated['total sales']);
  ok('real export: card and house only, no cash channel invented', Object.keys(day).sort(), ['os-card', 'os-house']);
  ok('real export: nothing unallocated', ba.unallocated, 0);

  // The screen paste of the same day, if it was kept alongside.
  const pastePath = F.findFile('onestem-dec01-paste.txt');
  if (pastePath) {
    const B = OS.osParsePaste(fs.readFileSync(pastePath, 'utf8'));
    const rb = OS.osReadOrders(B.names, B.rows, B.date);
    const bb = OS.osBuildDays(rb.orders);
    ok('the paste and the spreadsheet agree to the cent', bb.days, ba.days);
  }
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('  FAIL  threw: ' + e.message); process.exit(1); });
