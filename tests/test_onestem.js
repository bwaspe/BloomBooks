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

// ---------------------------------------------------------------------------
// The two columns that are inside Total sales but not inside the base
// ---------------------------------------------------------------------------
// Both of these shapes reported 'does not add up' on a perfectly good day.
// The amounts are invented -- this repo is public -- but the shapes are the
// real ones. A web order's OneStem Payable is the customer's service charge
// plus tax on it: 7.99 x 1.08375 = 8.66, computed at the DELIVERY
// jurisdiction's rate and appearing in no tax column at all. A wire sent out
// is booked as negative products and delivery against the wire column,
// netting to nothing.
//
// They go in the identity check and NOT in the taxable base, which is the
// whole point: 8.66 is already tax-inclusive, so adding it to the base would
// file tax on tax.
const webRow = ['#10021', 'A Customer', 'Order placed', '$120.00', '$0.00', '$15.00',
                '$0.00', '$11.31', '$10.00', '$8.66', '$0.00',
                '$164.97', '$0.00', '$0.00', '$164.97', '$0.00', '$164.97'];
const wireRow = ['#10022', 'A Customer', 'Outgoing wire sent', '-$200.00', '$0.00', '-$20.00',
                 '$0.00', '$0.00', '$0.00', '$0.00', '$220.00',
                 '$0.00', '$0.00', '$0.00', '$0.00', '$0.00', '$0.00'];
const extraCols = OS.osParsePaste(paste(HEAD, [webRow, wireRow]));
const xr = OS.osReadOrders(extraCols.names, extraCols.rows, extraCols.date);
ok('a web order and a wire both read', xr.orders.length, 2);
ok('and both pass the identity now the two columns are counted', OS.osCheckOrders(xr.orders), []);
ok('the service charge is NOT in the taxable base — 8.66 is already tax-inclusive',
   xr.orders[0].base, 135);
ok('the wire nets to nothing rather than to minus its own value', xr.orders[1].comp, 0);

// What it looked like before: the payable left out of the check reported the
// service charge as a shortfall, and the wire as a negative order.
const naive = o => Math.round((o.base + o.tax + o.tips) * 100) / 100;
ok('without the fix the web order was 8.66 short', Math.round((xr.orders[0].total - naive(xr.orders[0])) * 100) / 100, 8.66);
ok('and the wire read as minus its own value', naive(xr.orders[1]), -220);

// The payable still reaches the day book, because allocation works off the
// PAYMENT columns rather than off the base -- the card took the whole total.
const xd = OS.osBuildDays(xr.orders);
ok('the day is the full gross the card took', Math.round((xd.days['2026-11'][1]['os-card'].s
   + xd.days['2026-11'][1]['os-card'].t + (xd.days['2026-11'][1]._tips || 0)) * 100) / 100, 164.97);
ok('with only the products and delivery taxable', xd.days['2026-11'][1]['os-card'].x, 135);

// THE FOUR COLUMNS THAT USED TO BE UNTESTED. The note here said they were all
// zero on every export seen so far, that nothing proved whether they sat
// inside Total sales, and that the identity check would say so by name when
// one first went non-zero. That is exactly what happened: December 2026
// brought the shop's first incoming wire orders and every one of them read as
// 'parts 0 vs total'. Two of the four are now settled in each direction.
//
// 'FSN F2F orders' and 'Condolences orders' ARE inside Total sales. An
// incoming wire -- one filled here for another shop -- carries its value
// there and in no base column at all, so leaving them out of the check made a
// standing false alarm on every export the shop would ever take. They stay
// OUT of the taxable base, which is right: the sending florist collects the
// tax in their own state, so there is no New York taxable receipt.
//
// 'Commission' and 'Wire payout' are NOT inside it, and must stay out. They
// are the same money split two ways -- 75 = 15 + 60 on the row below -- so
// counting either beside the value reports the sale twice over.
//
// Figures invented, since this repo is public; the shape is the real one.
const FSN_NAMES = ['date', 'source', 'order', 'activity', 'total sales',
                   'credit cards', 'fsn', 'products', 'delivery', 'sales tax', 'tips',
                   'onestem payable', 'outgoing wire orders',
                   'fsn f2f orders', 'condolences orders', 'commission', 'wire payout'];
const FSN_ROW = ['2026-12-01', 'Flower Shop Network', '25400000', 'Order placed', 75,
                 0, 75, 0, 0, 0, 0,
                 0, 0,
                 75, 0, 15, 60];
const fsnRead = OS.osReadOrders(FSN_NAMES, [FSN_ROW], null);
ok('an incoming wire order reads', fsnRead.orders.length, 1);
ok('and passes the identity, which it could not before', OS.osCheckOrders(fsnRead.orders), []);
ok('its value is not in the taxable base — the sending florist collects the tax',
   fsnRead.orders[0].base, 0);
ok('and it files to its own channel',
   Object.keys(OS.osAllocate(fsnRead.orders[0]).parts), ['os-fsn']);

ok('commission and wire payout are kept out of the check',
   OS.OS_CHECK_COLS.filter(c => c === 'commission' || c === 'wire payout'), []);
const withBoth = OS.OS_CHECK_COLS.concat(['commission', 'wire payout'])
  .map(n => FSN_NAMES.indexOf(n)).filter(i => i >= 0)
  .reduce((s, i) => s + OS.osMoney(FSN_ROW[i]), 0);
ok('counting them would report 150 against a 75 sale', withBoth, 150);

ok('the check knows about the four columns proven to be inside Total sales',
   OS.OS_CHECK_COLS, ['products', 'discounts', 'delivery', 'relay charges',
                      'onestem payable', 'outgoing wire orders',
                      'fsn f2f orders', 'condolences orders']);
ok('and the taxable base is still only the four', OS.OS_BASE_COLS,
   ['products', 'discounts', 'delivery', 'relay charges']);

// ---------------------------------------------------------------------------
// The screen's SECOND table
// ---------------------------------------------------------------------------
// Orders filled here for another shop are listed apart from the rest, and were
// not read at all until December 2026 was found to have been imported short
// every day that had one -- while every check on screen ticked, because the
// FSN comparison
// needs a figure on both sides and the table being summed had no FSN column.
// So these tests are about a day AGREEING WITH ITS OWN STATED TOTAL, which is
// the check that was missing, rather than only about parsing.
const WIRE_HEAD = ['Source', 'Reference', 'Order', 'Customer / sender', 'Recipient',
                   'Activity', 'Total sales', 'Commission', 'Payout', 'Date based on'];
const wireInRow = (src, ref, ord, total, com, payout) =>
  [src, ref, ord, 'A Sending Shop', 'A Recipient', 'Order placed', total, com, payout,
   'Accepted by your shop'];

// Shaped like the real screen: the day's own total up top, the two tables, the
// breakdown underneath. Figures invented -- this repo is public.
const wirePaste = (mainRows, wireRows) => [
  'Sales for Dec 1, 2026', 'Total sales',
  (mainRows.length + wireRows.length) + ' orders',
  '$' + r2(mainRows.reduce((t, x) => t + OS.osMoney(x[11]), 0)
         + wireRows.reduce((t, x) => t + OS.osMoney(x[6]), 0)).toFixed(2),
  'Order details', mainRows.length + ' entries', '',
].concat(HEAD, [].concat.apply([], mainRows),
  ['1–' + mainRows.length + ' of ' + mainRows.length,
   'FSN & Condolences orders', wireRows.length + ' entries', ''],
  WIRE_HEAD, [].concat.apply([], wireRows),
  ['Sales breakdown', 'FSN F2F Orders', '$75.00',
   'Sales by payment method', 'Cash', '$0.00', 'FSN', '$75.00', 'Condolences', '$40.00']
).join('\n');

const wp = OS.osParsePaste(wirePaste(
  [row('#1', 'A Customer', 'Order placed', '$100.00', '$8.38', '$108.38', '$108.38', '$0.00')],
  [wireInRow('Flower Shop Network', '25400001', '#2', '$75.00', '$15.00', '$60.00'),
   wireInRow('Condolences', '25400002', '#3', '$40.00', '$0.00', '$40.00')]));
ok('the main table still reads on its own', wp.rows.length, 1);
ok('and the second table is read too', wp.wireRows.length, 2);
ok('with its own stated entry count, not the first one on the page', wp.wireEntries, 2);
ok('the day states its total', wp.dayTotal, 223.38);

const wmain = OS.osReadOrders(wp.names, wp.rows, wp.date);
const wwire = OS.osReadOrders(wp.wireNames, wp.wireRows, wp.date);
const wall = wmain.orders.concat(wwire.orders);
ok('every row parses', wall.length, 3);
ok('nothing unreadable', wmain.problems.concat(wwire.problems), []);
ok('and every one passes the identity', OS.osCheckOrders(wall), []);
ok('THE DAY NOW TIES TO ITS OWN STATED TOTAL',
   r2(wall.reduce((t, o) => t + o.total, 0)), wp.dayTotal);
ok('reading the main table alone leaves it 115 short — the old behaviour',
   r2(wp.dayTotal - wmain.orders.reduce((t, o) => t + o.total, 0)), 115);

const wd = OS.osBuildDays(wall);
ok('an FSN order files to the FSN channel', wd.days['2026-11'][1]['os-fsn'].s, 75);
ok('and a Condolences order to its own', wd.days['2026-11'][1]['os-cond'].s, 40);
ok('neither adds to the taxable base — the sending florist collects the tax',
   [wd.days['2026-11'][1]['os-fsn'].x, wd.days['2026-11'][1]['os-cond'].x], [0, 0]);
ok('nothing is left unallocated', wd.unallocated, 0);
ok('the commission is read for the ledger row', r2(wall.reduce((t, o) => t + o.commission, 0)), 15);

// The 'never add a trailing block' rule is kept by CHECKING, not by trusting:
// an order already counted in the main table is refused rather than doubled.
const dup = OS.osParsePaste(wirePaste(
  [row('#1', 'A Customer', 'Order placed', '$100.00', '$8.38', '$108.38', '$108.38', '$0.00')],
  [wireInRow('Flower Shop Network', '25400001', '#1', '$75.00', '$15.00', '$60.00')]));
ok('an order listed in both tables is not counted twice', dup.wireRows.length, 0);
ok('and it says which one', dup.wireProblems.map(p => p.order), ['#1']);

// An unknown source STOPS the table rather than filing it as a guess. The two
// mean different things by Total sales -- FSN states the full sale, Condolences
// only what it pays the shop -- so a wrong guess is invisible in every total.
const odd = OS.osParsePaste(wirePaste(
  [row('#1', 'A Customer', 'Order placed', '$100.00', '$8.38', '$108.38', '$108.38', '$0.00')],
  [wireInRow('Some Other Network', '25400001', '#2', '$75.00', '$15.00', '$60.00')]));
ok('an unrecognised source is not read', odd.wireRows.length, 0);
okTrue('and the day then fails its own total, which is how anyone finds out',
       r2(odd.wireRows.reduce((t, x) => t + OS.osMoney(x[6]), 0)) !== odd.dayTotal);

ok('exactly two sources are known, so a third is a deliberate change',
   Object.keys(OS.OS_WIRE_SOURCE), ['flower shop network', 'condolences']);

// A day with no second table at all must read exactly as it always did.
ok('a plain day still parses with no wire table', good.wireRows, null);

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
// The commission row is rebuilt from THE WHOLE MONTH, not from the import
// ---------------------------------------------------------------------------
// The sales are written per day and replaced per day, so pasting the 18th
// leaves the 17th alone. The commission row is per month, which is how the
// other netted-out costs are entered -- so rebuilding it from the import
// alone made a one-day paste speak for the month and silently wipe every
// other day's commission. These pin the merge that fixes it.
const DAY = (...ds) => { const o = {}; ds.forEach(d => { o[d] = {}; }); return o; };

ok('one day, nothing stored yet',
  OS.osCommissionMonths({ days: { '2026-11': DAY(17) }, comDays: { '2026-11': { 17: 35 } } }, {}),
  { '2026-11': { days: { 17: 35 }, total: 35 } });

ok('THE NEXT DAY ADDS TO IT, it does not replace the month',
  OS.osCommissionMonths({ days: { '2026-11': DAY(18) }, comDays: { '2026-11': { 18: 20 } } },
                        { '2026-11': { 17: 35 } }),
  { '2026-11': { days: { 17: 35, 18: 20 }, total: 55 } });

ok('re-importing a day corrects it rather than doubling it',
  OS.osCommissionMonths({ days: { '2026-11': DAY(17) }, comDays: { '2026-11': { 17: 50 } } },
                        { '2026-11': { 17: 35, 18: 20 } }),
  { '2026-11': { days: { 17: 50, 18: 20 }, total: 70 } });

ok('a covered day whose wire orders are gone clears its own figure',
  OS.osCommissionMonths({ days: { '2026-11': DAY(17) }, comDays: {} },
                        { '2026-11': { 17: 35, 18: 20 } }),
  { '2026-11': { days: { 18: 20 }, total: 20 } });

ok('the last day going means no row at all',
  OS.osCommissionMonths({ days: { '2026-11': DAY(18) }, comDays: {} },
                        { '2026-11': { 18: 20 } }),
  { '2026-11': { days: {}, total: 0 } });

ok('a day the import never saw is left alone',
  OS.osCommissionMonths({ days: { '2026-11': DAY(17) }, comDays: { '2026-11': { 17: 35 } } },
                        { '2026-11': { 3: 11.5 } }),
  { '2026-11': { days: { 3: 11.5, 17: 35 }, total: 46.5 } });

ok('a month the import does not touch is not even reported on',
  Object.keys(OS.osCommissionMonths(
    { days: { '2026-11': DAY(17) }, comDays: { '2026-11': { 17: 35 } } },
    { '2026-10': { 4: 9 }, '2026-11': {} })),
  ['2026-11']);

ok('a spreadsheet spanning two months merges each on its own',
  OS.osCommissionMonths(
    { days: { '2026-10': DAY(30), '2026-11': DAY(2) },
      comDays: { '2026-10': { 30: 8 }, '2026-11': { 2: 5 } } },
    { '2026-10': { 1: 3 }, '2026-11': { 2: 99, 9: 4 } }),
  { '2026-10': { days: { 1: 3, 30: 8 }, total: 11 },
    '2026-11': { days: { 2: 5, 9: 4 }, total: 9 } });

ok('the total is rounded to the cent, not left as float drift',
  OS.osCommissionMonths({ days: { '2026-11': DAY(1) }, comDays: { '2026-11': { 1: 0.07 } } },
                        { '2026-11': { 2: 0.1, 3: 0.2 } })['2026-11'].total,
  0.37);

okTrue('an import with no days at all returns nothing to write',
  Object.keys(OS.osCommissionMonths({ days: {}, comDays: {} }, { '2026-11': { 17: 35 } })).length === 0,
  'a month nobody imported must keep its row');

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
  ok('real export: every row in the file was read', ra.orders.length, A.rows.length);
  ok('real export: no problems', ra.problems, []);
  ok('real export: every row passes the identity', OS.osCheckOrders(ra.orders), []);
  const ba = OS.osBuildDays(ra.orders);
  const day = ba.days['2026-11'][1];
  const sales = r2(Object.keys(day).filter(k => k[0] !== '_').reduce((s, k) => s + day[k].s, 0));
  const tax = r2(Object.keys(day).filter(k => k[0] !== '_').reduce((s, k) => s + day[k].t, 0));
  ok("real export: the day is the report's total less its own tax and tips",
     sales, r2(A.stated['total sales'] - A.stated['sales tax'] - (A.stated['tips'] || 0)));
  ok("real export: tax ties to the report's own Sales tax", tax, A.stated['sales tax']);
  ok('real export: it ties to the report\'s own Total sales',
     r2(sales + tax + (day._tips || 0)), A.stated['total sales']);
  ok('real export: card and house only, no cash channel invented', Object.keys(day).sort(), ['os-card', 'os-house']);
  ok('real export: nothing unallocated', ba.unallocated, 0);

  // The day that produced the false alarm. Dec 3 carries two web orders and
  // two outgoing wires, and before the fix it reported '4 orders do not add
  // up' -- while the day book was right throughout, which is what made it
  // worth tracking down rather than dismissing.
  const dec3 = F.findFile('sales-summary-2026-12-03-to-2026-12-03*.xlsx');
  if (dec3) {
    const C = OS.osParseWorkbook(await X.xlsxRead(fs.readFileSync(dec3)));
    const rc = OS.osReadOrders(C.names, C.rows, null);
    ok('Dec 3: every row read, none unreadable',
       [rc.orders.length, rc.problems.length], [C.rows.length, 0]);
    ok('Dec 3: every row adds up — the four false alarms are gone', OS.osCheckOrders(rc.orders), []);
    const bc = OS.osBuildDays(rc.orders);
    const d3 = bc.days['2026-11'][3];
    const ks = Object.keys(d3).filter(x => x[0] !== '_');
    const s3 = r2(ks.reduce((a, x) => a + d3[x].s, 0));
    const t3 = r2(ks.reduce((a, x) => a + d3[x].t, 0));
    ok("Dec 3: and it still ties to the report's own Total sales",
       r2(s3 + t3 + (d3._tips || 0)), C.stated['total sales']);
    // Worked out from the file rather than stated, so re-exporting the same
    // day cannot break it: the taxable base is the four base columns on the
    // rows that charged tax, and nothing else reaches it. The service charge
    // sits inside Total sales but is already tax-inclusive, and an outgoing
    // wire's reclass row carries no tax of its own.
    const ti = C.names.indexOf('sales tax');
    const bi = OS.OS_BASE_COLS.map(n => C.names.indexOf(n));
    const wantX = r2(C.rows.reduce((a, r) => Math.abs(OS.osMoney(r[ti])) > 0.005
      ? a + bi.reduce((b, i) => b + OS.osMoney(r[i]), 0) : a, 0));
    ok('Dec 3: the taxable base is the base columns on taxed rows alone',
       r2(ks.reduce((a, x) => a + d3[x].x, 0)), wantX);
    ok('Dec 3: the service charge is live, so that exclusion is really tested',
       C.stated['onestem payable'] > 0, true);
    ok('Dec 3: and so is the outgoing wire', C.stated['outgoing wire orders'] > 0, true);
    ok('Dec 3: nothing unallocated', bc.unallocated, 0);
  }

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
