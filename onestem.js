// ===========================================================================
// ONESTEM — read the day's sales into the day book.
//
// The shop moved off FloraNext on 2026-12-01. Both importers run side by side
// through December and OneStem alone from January, which is why every channel
// here carries an os- prefix: fnApplyImport DELETES every FloraNext channel on
// a day it touches and rewrites it, and this does the same for its own. Share
// an id between them and importing one silently wipes the other's December.
//
// WHY THE CHANNELS ARE PAYMENT METHODS NOW
//
// Neither OneStem report carries an order method, so the Phone / Walk-in /
// Website / Standing / Wire split cannot continue -- splitting a combined
// figure back out is impossible, which is exactly why 2023-2025 is stuck as
// one column. What arrives instead is better than a like-for-like swap.
// FloraNext split by payment method only on figures that INCLUDED tax, and tax
// cannot be apportioned when a varying share of sales is exempt, which is the
// whole reason 'fn' had to be a single channel. OneStem's rows are per order
// with their own tax AND their own payment split, so no apportionment is
// needed: a payment-method split is finally possible tax-exclusively, and that
// is the axis the bank statement uses.
//
// WHAT IS NOT IMPORTED, deliberately
//
//  - "House account payments / Total received" and "Money returned" are both
//    second views of money already inside the order rows. On Dec 1 Money
//    returned showed -$2.16, which was exactly the two refunds already counted.
//    TAKE THE ORDER ROWS; NEVER ADD A TRAILING BLOCK.
//  - Cash, EPX and Venmo are typed by hand and are never touched. EPX is the
//    backup card machine and those sales are never entered into OneStem, so
//    the two cannot double-count.
//  - No deferral between months. The FloraNext importer moves revenue when a
//    delivery lands in another month; the OneStem Details sheet carries no
//    delivery date ("Date based on: Recorded activity"), so there is nothing
//    to compute it from. Worth asking whether OneStem can report on delivery
//    date instead -- that column name suggests it is a setting.
// ===========================================================================

// Payment column -> channel. The screen DROPS a payment column it has no
// activity for, so this is matched by name and a missing column is normal.
const OS_PAY_CHANNEL = {
  'cash': 'os-cash',
  'check': 'os-check',
  'credit cards': 'os-card',
  'house account': 'os-house',
  'fsn': 'os-fsn',
  'condolences': 'os-cond',
};

const OS_LABEL = {
  'os-card': 'Card', 'os-house': 'House account', 'os-check': 'Check',
  'os-cash': 'Cash (OneStem)', 'os-fsn': 'FSN', 'os-cond': 'Condolences',
};

// A WIRE ORDER FILLED HERE FOR ANOTHER SHOP sits in its own table on the
// screen, under its own headings, and is matched by SOURCE because that is the
// only cell saying which network it came over. An unrecognised source is
// refused by name rather than guessed at: the two differ in what Total sales
// even means -- FSN counts the full sale with the sending florist's commission
// beside it, Condolences counts only what it pays the shop -- so filing one as
// the other would be wrong in a way no total would reveal.
const OS_WIRE_SOURCE = {
  'flower shop network': { pay: 'fsn',         value: 'fsn f2f orders' },
  'condolences':         { pay: 'condolences', value: 'condolences orders' },
};

// The ledger row for the commission the sending florist keeps. Deterministic
// in the month key, so re-importing REPLACES it rather than stacking a second
// one -- the same ownership the day book's channels have, and the reason this
// needs no duplicate prompt. Nothing else may use this prefix.
const OS_COMMISSION_ID = 'os-com-';

// Products + Discounts + Delivery + Relay charges. Discounts arrive ALREADY
// NEGATIVE, as they do in the FloraNext export, so they are added. Delivery
// and relay are taxable; tips never are.
const OS_BASE_COLS = ['products', 'discounts', 'delivery', 'relay charges'];

// FOUR MORE COLUMNS ARE INSIDE TOTAL SALES, AND NONE BELONGS IN THE BASE.
//
// 'OneStem payable' is the service charge a web customer pays at checkout plus
// the sales tax on it -- and the tax is NOT in the Sales tax column, so adding
// the payable to the taxable base would file tax on a figure that is already
// tax-inclusive.
//
// 'FSN F2F orders' and 'Condolences orders' hold the value of an INCOMING wire
// order, one filled here for another shop. It sits in Total sales and in none
// of the base columns, which is right: the sending florist collects the tax in
// their own state, so there is no New York taxable receipt to report.
//
// 'Outgoing wire orders' is the retail value of an order sent AWAY, backed out
// of sales on a paired 'Outgoing wire sent' row -- products and delivery go
// negative, this column goes positive, and the row totals zero. It equalled
// product + delivery to the penny on EVERY December wire-out without
// exception, which makes it an identity rather than a measurement, so IT IS
// NOT WHAT THE FILLING FLORIST IS PAID. The shop keeps
// its own commission on a wire-out and this column does not show it. Do not
// use it as the cost of a wire-out: FSN's bank debit is the only figure for
// that, and it is already an expense in the ledger.
//
// They all still have to be in the IDENTITY CHECK, because Total sales
// contains them. Leaving the first two out reported '4 orders do not add up'
// on a perfectly good December day: two web orders short by their service
// charge, which is the charge times the delivery jurisdiction's tax rate
// (7.99 x 1.08375 = 8.66), and two wire orders reading as the negative of
// their own value. The incoming ones failed the same way: every December
// wire-in read as 'parts 0 vs total', which is a standing false alarm on every
// export the shop will ever take, and a warning that is always wrong is how a
// real one gets clicked past. Adding the two columns takes that to none. The day book itself was right throughout: osAllocate
// works off the payment columns, not off these. So the check gets its own
// component list and OS_BASE_COLS is left alone -- which is the distinction,
// and the reason for two constants rather than one.
const OS_CHECK_COLS = OS_BASE_COLS.concat(
  ['onestem payable', 'outgoing wire orders', 'fsn f2f orders', 'condolences orders']);

const osIds = () => new Set(Object.values(OS_PAY_CHANNEL));

const osMoney = v => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = parseFloat(String(v == null ? '' : v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

// A cell that should hold money and does not is how a slipped row announces
// itself: the paste is newline-delimited with a fixed stride, so one blank
// customer name shifts every column after it.
const osLooksMoney = v =>
  typeof v === 'number' || /^-?\$?[\d,]*\.?\d+$/.test(String(v == null ? '' : v).trim());

const OS_MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
                    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// Three shapes reach this: '2026-12-01' from the Details sheet, 'Dec 1, 2026'
// from the screen, and an Excel serial from the tax report.
function osParseDate(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 20000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() };
  }
  const s = String(v == null ? '' : v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return { y: +m[1], m: +m[2] - 1, d: +m[3] };
  m = s.match(/^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s*(\d{4})$/);
  if (m && OS_MONTHS[m[1].toLowerCase()] !== undefined)
    return { y: +m[3], m: OS_MONTHS[m[1].toLowerCase()], d: +m[2] };
  return null;
}

const osIso = dt => `${dt.y}-${String(dt.m + 1).padStart(2, '0')}-${String(dt.d).padStart(2, '0')}`;

// ---------------------------------------------------------------------------
// Allocating one order across its payment methods
// ---------------------------------------------------------------------------
// Almost every order has one payment method, where this is simply "all of it".
// A split tender is apportioned by each method's share of the order.
//
// IN CENTS, WITH THE REMAINDER TO THE LARGEST SHARE. Allocating at full
// precision and rounding each part is how a split bills a cent more or less
// than the order it came from -- the same bug the POS project hit on split
// tenders. Here the parts are made to sum to the order by construction.
function osSplitCents(cents, shares) {
  const out = shares.map(sh => ({ id: sh.id, cents: 0 }));
  const weight = shares.reduce((s, sh) => s + Math.abs(sh.amount), 0);
  if (!weight || !cents) return out;
  let used = 0;
  const rema = [];
  shares.forEach((sh, i) => {
    const exact = cents * (Math.abs(sh.amount) / weight);
    const whole = Math.trunc(exact);
    out[i].cents = whole; used += whole;
    rema.push({ i, r: Math.abs(exact - whole) });
  });
  // Spread what rounding left over, biggest fractional part first, one cent
  // each -- never all of it onto one row.
  let left = cents - used;
  const step = left > 0 ? 1 : -1;
  rema.sort((a, b) => b.r - a.r);
  for (let k = 0; left !== 0 && k < rema.length * 2; k++) {
    out[rema[k % rema.length].i].cents += step;
    left -= step;
  }
  return out;
}

// order: { total, tax, tips, base, taxed, pays: {channelId: amount} }
// -> { parts: {channelId: {s,t,x}}, allocated: bool }
function osAllocate(order) {
  const shares = Object.keys(order.pays)
    .map(id => ({ id, amount: osMoney(order.pays[id]) }))
    .filter(sh => Math.abs(sh.amount) > 0.005);
  const parts = {};
  if (!shares.length) return { parts, allocated: false };

  const c = n => Math.round(n * 100);
  const s = osSplitCents(c(order.total - order.tax - order.tips), shares);
  const t = osSplitCents(c(order.tax), shares);
  const x = osSplitCents(order.taxed ? c(order.base) : 0, shares);
  shares.forEach((sh, i) => {
    parts[sh.id] = { s: s[i].cents / 100, t: t[i].cents / 100, x: x[i].cents / 100 };
  });
  return { parts, allocated: true };
}

// ---------------------------------------------------------------------------
// Reading a table of orders, whichever report it came from
// ---------------------------------------------------------------------------
// head: lowercased column names. A name appearing twice is suffixed -- the
// screen prints "Total sales" once to end the Sales group and again to end the
// payment group. They are equal on every row, which makes that a free check.
function osNameColumns(head) {
  const seen = {};
  return head.map(h => {
    const k = String(h == null ? '' : h).replace(/^\ufeff/, '').trim().toLowerCase();
    seen[k] = (seen[k] || 0) + 1;
    return seen[k] > 1 ? k + '#' + seen[k] : k;
  });
}

// rows: array of cell arrays, already aligned to names. Returns one record per
// order row plus everything needed to check the read.
function osReadOrders(names, rows, fallbackDate) {
  const at = n => names.indexOf(n);
  const iOrder = at('order') >= 0 ? at('order') : at('order id');
  const iAct = at('activity');
  const iDate = at('date') >= 0 ? at('date') : at('activity date');
  const iTotal = at('total sales');
  const iTotal2 = at('total sales#2');
  const iTax = at('sales tax');
  const iTips = at('tips');
  // Read but never checked as money: on the spreadsheet this cell is EMPTY on
  // every ordinary order in the December export, and an empty cell
  // fails osLooksMoney -- so putting it in the money check would refuse the
  // whole file. It is also deliberately NOT in OS_CHECK_COLS: see there.
  const iCom = at('commission');
  const payCols = Object.keys(OS_PAY_CHANNEL)
    .map(n => ({ col: at(n), id: OS_PAY_CHANNEL[n], name: n }))
    .filter(p => p.col >= 0);
  const baseCols = OS_BASE_COLS.map(n => at(n)).filter(i => i >= 0);
  const checkCols = OS_CHECK_COLS.map(n => at(n)).filter(i => i >= 0);

  const orders = [], problems = [];
  rows.forEach((r, k) => {
    if (!r || !r.length) return;
    const dt = iDate >= 0 ? osParseDate(r[iDate]) : fallbackDate;
    if (!dt) { problems.push({ row: k, why: 'no date' }); return; }

    // Every money cell must look like money, or the stride slipped.
    const moneyIdx = [iTotal, iTotal2, iTax, iTips].concat(payCols.map(p => p.col), checkCols)
      .filter(i => i >= 0);
    const notMoney = moneyIdx.filter(i => !osLooksMoney(r[i]));
    if (notMoney.length) {
      problems.push({ row: k, order: r[iOrder], why: 'a column that should be money is not: '
        + notMoney.map(i => names[i] + '=' + JSON.stringify(r[i])).join(', ') });
      return;
    }

    const total = osMoney(r[iTotal]);
    const tax = osMoney(r[iTax]);
    const tips = iTips >= 0 ? osMoney(r[iTips]) : 0;
    const base = baseCols.reduce((s, i) => s + osMoney(r[i]), 0);
    const checkBase = checkCols.reduce((s, i) => s + osMoney(r[i]), 0);
    const pays = {};
    payCols.forEach(p => { pays[p.id] = osMoney(r[p.col]); });

    // An order charged no tax is exempt however taxable its contents look --
    // house accounts and the churches carry a full product total against zero
    // tax, and counting their base as taxable inflates the figure the filing
    // asks for. Refunds carry negative tax, so the test is on magnitude.
    const taxed = Math.abs(tax) > 0.005;

    orders.push({
      row: k, dt, iso: osIso(dt),
      order: String(r[iOrder] == null ? '' : r[iOrder]).trim(),
      activity: iAct >= 0 ? String(r[iAct] || '').trim() : '',
      total, tax, tips, base, taxed, pays,
      commission: iCom >= 0 ? osMoney(r[iCom]) : 0,
      total2: iTotal2 >= 0 ? osMoney(r[iTotal2]) : null,
      comp: Math.round((checkBase + tax + tips) * 100) / 100,
      paySum: Math.round(payCols.reduce((s, p) => s + osMoney(r[p.col]), 0) * 100) / 100,
    });
  });
  return { orders, problems, payCols, hasBase: baseCols.length === OS_BASE_COLS.length };
}

// Components -> total, payments -> total, and the two Total sales agreeing.
// Reported rather than refused: the stated breakdown is the authority on
// whether the read is sound, and a single odd order should be looked at, not
// used to throw away a whole day.
function osCheckOrders(orders) {
  const off = [];
  orders.forEach(o => {
    const why = [];
    if (Math.abs(o.comp - o.total) > 0.005) why.push(`parts ${o.comp} vs total ${o.total}`);
    if (Math.abs(o.paySum - o.total) > 0.005) why.push(`payments ${o.paySum} vs total ${o.total}`);
    if (o.total2 != null && Math.abs(o.total2 - o.total) > 0.005) why.push(`the two Total sales disagree (${o.total} / ${o.total2})`);
    if (why.length) off.push({ order: o.order, why: why.join('; ') });
  });
  return off;
}

// orders -> { 'y-m': { day: { chId:{s,t,x}, _tips } } }
function osBuildDays(orders) {
  const days = {};
  let unallocated = 0, splits = 0;
  orders.forEach(o => {
    const key = `${o.dt.y}-${o.dt.m}`;
    if (!days[key]) days[key] = {};
    if (!days[key][o.dt.d]) days[key][o.dt.d] = {};
    const day = days[key][o.dt.d];
    const { parts, allocated } = osAllocate(o);
    if (!allocated) {
      // No payment method carries anything. A zero-value row is a no-op;
      // anything else is money with nowhere to go and must be seen.
      if (Math.abs(o.total) > 0.005) unallocated++;
    } else if (Object.keys(parts).length > 1) splits++;
    Object.keys(parts).forEach(id => {
      if (!day[id]) day[id] = { s: 0, t: 0, x: 0 };
      day[id].s += parts[id].s; day[id].t += parts[id].t; day[id].x += parts[id].x;
    });
    if (o.tips) day._tips = (day._tips || 0) + o.tips;
  });
  // Round once, at the end, so a month of additions cannot drift.
  const r2 = n => Math.round(n * 100) / 100;
  Object.values(days).forEach(month => Object.values(month).forEach(day => {
    Object.keys(day).forEach(k => {
      if (k === '_tips') { day._tips = r2(day._tips); return; }
      day[k].s = r2(day[k].s); day[k].t = r2(day[k].t); day[k].x = r2(day[k].x);
    });
    if (!day._tips) delete day._tips;
  }));
  return { days, unallocated, splits };
}


// ---------------------------------------------------------------------------
// Input 1: the "Order details" screen, copied and pasted
// ---------------------------------------------------------------------------
// One cell per LINE, not tab separated -- parseDelimited would make one column
// of the lot. The stride is the number of header lines, which is why a money
// check on every money cell matters: a blank customer name would shift every
// column after it and quietly file a card sale as a house account.
// THE SCREEN HAS A SECOND TABLE and the day is wrong without it. Orders filled
// here for another shop are listed apart from the rest, under their own
// headings, and read nothing like an order row: no payment column, no tax, no
// products -- a sender, a recipient, the sale, the commission and the payout.
// Before this they were simply not read, so a day with wire orders in it went
// into the book short by their whole value while every check on screen still
// ticked, because the
// FSN comparison needs a figure on BOTH sides and the table it was summing had
// no FSN column at all. December was imported this way all month.
//
// This does NOT break the 'never add a trailing block' rule at the top of the
// file. That rule is about House account payments and Money returned, which
// are second VIEWS of money already inside the order rows. These orders appear
// nowhere else on the screen -- which is checkable, and is checked: an order
// number already read from the main table is refused rather than counted
// twice.
//
// Each row is given the two columns the SPREADSHEET gives it -- the payment
// method and the value -- so both inputs produce one shape and the identity
// check, the allocation and the channel labels all work unchanged. The
// duplication is faithful rather than invented: in the export, Total sales,
// the FSN payment column and FSN F2F Orders carry the same figure on these
// rows.
function osWireTable(lines, from, seen) {
  let h = -1;
  for (let i = from; i < lines.length - 2; i++)
    if (lines[i] === 'Source' && lines[i + 1] === 'Reference' && lines[i + 2] === 'Order') { h = i; break; }
  if (h < 0) return null;

  const cols = [];
  let i = h;
  while (i < lines.length && !OS_WIRE_SOURCE[String(lines[i]).trim().toLowerCase()]) {
    if (lines[i]) cols.push(lines[i]);
    i++;
    if (i - h > 30) return null;        // headings with no data row under them
  }
  const extra = ['fsn', 'condolences', 'fsn f2f orders', 'condolences orders'];
  const names = osNameColumns(cols).concat(extra);
  const iTotal = names.indexOf('total sales'), iOrder = names.indexOf('order');
  if (iTotal < 0 || iOrder < 0) return null;

  const rows = [], problems = [];
  while (i < lines.length) {
    const src = OS_WIRE_SOURCE[String(lines[i]).trim().toLowerCase()];
    if (!src) break;
    const cells = lines.slice(i, i + cols.length);
    if (cells.length < cols.length) break;
    i += cols.length;

    const order = String(cells[iOrder] == null ? '' : cells[iOrder]).trim();
    if (seen && seen.has(order)) {
      problems.push({ order, why: 'already counted in the main table — not added twice' });
      continue;
    }
    const pad = extra.map(n => (n === src.pay || n === src.value) ? cells[iTotal] : '0');
    rows.push(cells.concat(pad));
  }
  return { names, rows, problems, end: i };
}

function osParsePaste(text) {
  const lines = String(text).split(/\r?\n/).map(s => s.trim());

  // The screen states its own date once, at the very top.
  let date = null, ranged = false;
  for (const l of lines) {
    const m = l.match(/^Sales for\s+(.+?)\s*$/);
    if (!m) continue;
    // A range would be fatal: the rows carry no date of their own, so a
    // multi-day paste would land every order on one day.
    if (/\bto\b/.test(m[1])) { ranged = true; break; }
    date = osParseDate(m[1]);
    if (date) break;
  }

  let h = -1;
  for (let i = 0; i < lines.length - 2; i++)
    if (lines[i] === 'Order' && lines[i + 1] === 'Customer' && lines[i + 2] === 'Activity') { h = i; break; }
  if (h < 0) return { date, ranged, names: [], rows: [], stated: {}, entries: null, placed: null,
                     dayTotal: null, wireNames: null, wireRows: null, wireProblems: [], wireEntries: null };

  const cols = [];
  let i = h;
  while (i < lines.length && !/^#\d+$/.test(lines[i])) { if (lines[i]) cols.push(lines[i]); i++; }
  const names = osNameColumns(cols);

  const rows = [];
  while (i < lines.length && /^#\d+$/.test(lines[i])) {
    const cells = lines.slice(i, i + cols.length);
    if (cells.length < cols.length) break;
    rows.push(cells);
    i += cols.length;
  }

  const wire = osWireTable(lines, i, new Set(rows.map(r => String(r[0]).trim())));
  // Its own entry count, which is stated between the two tables -- the first
  // "N entries" on the page belongs to the main one.
  let wireEntries = null;
  if (wire) for (let k = i; k < lines.length; k++) {
    if (lines[k] === 'Source') break;
    const m = lines[k].match(/^(\d+) entries$/);
    if (m) wireEntries = +m[1];
  }
  if (wire) i = wire.end;

  // Everything the screen says about itself, to check the read against. Only
  // the lines AFTER the tables: "Products" is a column heading as well as a
  // summary label, and reading from the top would take the heading.
  const num = l => { const n = parseFloat(String(l).replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : null; };
  const isMoney = l => /^-?\$[\d,]+\.\d{2}$/.test(String(l).trim());
  const stated = {};
  for (let k = i; k < lines.length - 1; k++) {
    if (lines[k] && !isMoney(lines[k]) && isMoney(lines[k + 1])) {
      const key = lines[k].toLowerCase();
      if (!(key in stated)) stated[key] = num(lines[k + 1]);
    }
  }
  const find = re => { const l = lines.find(x => re.test(x)); return l ? parseInt(l, 10) : null; };
  const placedIx = lines.findIndex(l => /^\d+ orders?$/.test(l));
  return {
    date, ranged, names, rows, stated,
    wireNames: wire ? wire.names : null,
    wireRows: wire ? wire.rows : null,
    wireProblems: wire ? wire.problems : [],
    wireEntries,
    entries: find(/^\d+ entries$/),
    // Orders PLACED that day. Fewer than the entry count: a refund or a
    // cancellation is an entry too, and #80480 was cancelled from an earlier day.
    placed: find(/^\d+ orders?$/),
    dayTotal: placedIx >= 0 ? num(lines[placedIx + 1]) : null,
  };
}

// ---------------------------------------------------------------------------
// Input 2: the sales-summary spreadsheet
// ---------------------------------------------------------------------------
// Preferred, because its Details sheet carries a Date column and so can hold a
// whole month. The paste cannot -- it is one day at a time.
function osParseWorkbook(wb) {
  const detail = wb.sheets[wb.names.find(n => /detail/i.test(n))];
  if (!detail || !detail.length) throw new Error('That spreadsheet has no Details sheet');
  const names = osNameColumns(detail[0]);
  if (names.indexOf('total sales') < 0)
    throw new Error('That does not look like a sales summary — it has no Total sales column');

  // The Daily Summary states the period totals. Labels sit in one column and
  // the figure some columns along, twice over on a row, so take the first
  // number to the right of each label.
  const stated = {};
  const sheet = wb.sheets[wb.names.find(n => /summary/i.test(n))] || [];
  sheet.forEach(r => {
    if (!r) return;
    for (let c = 0; c < r.length; c++) {
      if (typeof r[c] !== 'string' || !r[c].trim()) continue;
      for (let k = c + 1; k < r.length; k++) {
        if (typeof r[k] === 'number') {
          const key = r[c].trim().toLowerCase();
          if (!(key in stated)) stated[key] = r[k];
          c = k; break;
        }
        if (typeof r[k] === 'string' && r[k].trim()) break;
      }
    }
  });
  return { names, rows: detail.slice(1), stated };
}

// ---------------------------------------------------------------------------
// Checking the read against what the report says about itself
// ---------------------------------------------------------------------------
// A paste can arrive short -- a scroll region, a half-made selection -- and a
// silently short day is indistinguishable from a quiet one. Both reports state
// their own column totals, so every one of them is summed from the rows read
// and shown against the stated figure, agreeing or not.
function osColumnSums(names, rows) {
  const sums = {};
  names.forEach((n, i) => {
    if (n === 'order' || n === 'order id' || n === 'customer' || n === 'customer / sender'
        || n === 'activity' || n === 'date' || n === 'source' || n === 'recipient'
        || n === 'date based on' || n === 'activity date') return;
    let any = false, tot = 0;
    rows.forEach(r => { if (r && r[i] !== undefined && r[i] !== '') { any = true; tot += osMoney(r[i]); } });
    if (any) sums[n] = Math.round(tot * 100) / 100;
  });
  return sums;
}

// The shop stopped writing orders in FloraNext on 2026-12-01. December holds
// FloraNext's house-account tail AND OneStem's new trade, so both steps of the
// monthly routine apply that month and only one either side of it.
const OS_CUTOVER_KEY = '2026-11';          // zero-based month, as the day book keys them
const osMonthKeyAtOrAfter = (key, ref) => {
  const [ay, am] = String(key).split('-').map(Number);
  const [by, bm] = String(ref).split('-').map(Number);
  return ay > by || (ay === by && am >= bm);
};

// ---------------------------------------------------------------------------
// The import
// ---------------------------------------------------------------------------
let osImport = null;

function osLoadExport(evt) {
  const file = evt.target.files && evt.target.files[0];
  evt.target.value = '';
  if (!file) return;
  file.arrayBuffer()
    .then(buf => xlsxRead(buf))
    .then(wb => {
      const p = osParseWorkbook(wb);
      osBuild(p.names, p.rows, null, p.stated, { mode: 'export', file: file.name });
    })
    .catch(err => notify('Could not read that spreadsheet: ' + (err && err.message || err), true));
}

function osLoadPaste() {
  const el = document.getElementById('os-paste');
  const text = el ? el.value : '';
  if (!String(text).trim()) { notify('Nothing pasted yet', true); return; }
  try {
    const p = osParsePaste(text);
    if (p.ranged) {
      notify('That paste covers a date range. The order rows carry no date of their own, '
           + 'so every order would land on one day — paste one day at a time, or use the spreadsheet.', true);
      return;
    }
    if (!p.date) {
      notify('Could not find the date. Copy from the "Sales for …" heading at the top of the '
           + 'screen, so the paste says which day it is.', true);
      return;
    }
    if (!p.rows.length) {
      notify('No order rows found. Copy the whole Order details table, column headings included '
           + '— Order, Customer, Activity, … Total sales.', true);
      return;
    }
    osBuild(p.names, p.rows, p.date, p.stated,
            { mode: 'paste', entries: p.entries, placed: p.placed, dayTotal: p.dayTotal,
              wireEntries: p.wireEntries,
              wire: { names: p.wireNames, rows: p.wireRows, problems: p.wireProblems } });
  } catch (err) {
    notify('Could not read that paste: ' + (err && err.message || err), true);
  }
}

function osBuild(names, rows, fallbackDate, stated, meta) {
  const read = osReadOrders(names, rows, fallbackDate);

  // The screen's second table, read in its own shape and then treated as
  // ordinary orders. The spreadsheet needs none of this: there, these rows are
  // already in the Details sheet with everything else.
  const w = (meta && meta.wire) || {};
  const wire = (w.rows && w.rows.length) ? osReadOrders(w.names, w.rows, fallbackDate) : null;
  const orders = wire ? read.orders.concat(wire.orders) : read.orders;
  const problems = read.problems
    .concat(wire ? wire.problems : [])
    .concat(w.problems || []);

  const built = osBuildDays(orders);
  const sums = osColumnSums(names, rows);
  // Merged so the FSN and Condolences comparisons have a figure on OUR side
  // too. Without this they are dropped from the check entirely, which is how a
  // missing $235 showed as a clean import.
  if (wire) {
    const wsums = osColumnSums(w.names, w.rows);
    Object.keys(wsums).forEach(k => {
      sums[k] = Math.round(((sums[k] || 0) + wsums[k]) * 100) / 100;
    });
  }

  // The sending florist's cut. The LEDGER ROW is per month, because that is
  // how the other netted-out costs are entered, but the figure has to be kept
  // PER DAY -- the same granularity the sales are written at, and for the same
  // reason. A pasted screen is one day, so a row rebuilt from the paste alone
  // would hold that day's commission and silently drop every other day's: the
  // 18th would wipe the 17th. The sales never had that problem because they
  // are written per day and replaced per day. Keeping the days is what lets
  // the row be rebuilt from the whole month however little the import covers.
  const commission = {};
  const comDays = {};
  orders.forEach(o => {
    if (!o.commission) return;
    const key = `${o.dt.y}-${o.dt.m}`;
    commission[key] = Math.round(((commission[key] || 0) + o.commission) * 100) / 100;
    if (!comDays[key]) comDays[key] = {};
    comDays[key][o.dt.d] = Math.round(((comDays[key][o.dt.d] || 0) + o.commission) * 100) / 100;
  });
  const readTotal = Math.round(orders.reduce((s, o) => s + o.total, 0) * 100) / 100;

  // Our sums against the report's own, column by column.
  const CHECKS = [
    ['total sales', 'Total sales'], ['products', 'Products'], ['discounts', 'Discounts'],
    ['delivery', 'Delivery'], ['relay charges', 'Relay charges'], ['sales tax', 'Sales tax'],
    ['tips', 'Tips'], ['cash', 'Cash'], ['check', 'Check'],
    ['credit cards', 'Credit cards'], ['house account', 'House account'],
    ['fsn', 'FSN'], ['condolences', 'Condolences'],
  ];
  const checks = CHECKS
    .filter(([k]) => stated && stated[k] !== undefined && sums[k] !== undefined)
    .map(([k, label]) => ({ label, ours: sums[k], theirs: stated[k] }));

  const totals = {};
  Object.values(built.days).forEach(month => Object.values(month).forEach(day =>
    Object.keys(day).forEach(k => {
      if (k === '_tips') { totals._tips = (totals._tips || 0) + day._tips; return; }
      totals[k] = (totals[k] || 0) + day[k].s;
    })));

  // What would change? Only the OneStem side is compared: this import never
  // touches a FloraNext channel, nor cash, EPX or Venmo.
  const mine = osIds();
  const changes = [];
  const r2 = n => Math.round(n * 100) / 100;
  Object.keys(built.days).forEach(key => {
    Object.keys(built.days[key]).forEach(d => {
      const now = ((appData.dailySales || {})[key] || {})[d] || {};
      const had = Object.keys(now).filter(k => mine.has(k)).reduce((s, k) => s + dsNum((now[k] || {}).s), 0);
      const will = Object.keys(built.days[key][d]).filter(k => k !== '_tips')
        .reduce((s, k) => s + built.days[key][d][k].s, 0);
      if (Math.abs(had - will) > 0.02) changes.push({ key, d, had: r2(had), will: r2(will) });
    });
  });

  let minD = null, maxD = null;
  orders.forEach(o => {
    if (!minD || o.iso < minD) minD = o.iso;
    if (!maxD || o.iso > maxD) maxD = o.iso;
  });

  osImport = Object.assign({
    days: built.days, totals, changes, checks, sums,
    counted: orders.length, wireCounted: wire ? wire.orders.length : null,
    commission, comDays, readTotal, problems,
    identity: osCheckOrders(orders),
    splits: built.splits, unallocated: built.unallocated,
    payCols: read.payCols, minD, maxD,
  }, meta || {});
  renderDailySalesPanel();
}

// What each month's commission row BECOMES once this import is applied: the
// days it covers take this import's figures, every other day keeps what it
// already had. Pure, and used by both the preview and the write, so the figure
// shown can never differ from the figure entered.
function osCommissionMonths(imp, stored) {
  const out = {};
  Object.keys((imp && imp.days) || {}).forEach(key => {
    const days = Object.assign({}, (stored || {})[key] || {});
    // Every day the import covers is replaced, INCLUDING DOWN TO NOTHING --
    // otherwise removing the last wire order from a day would leave its charge
    // behind for ever. Days the import says nothing about are left alone,
    // which is the whole point: a one-day paste must not speak for the month.
    Object.keys(imp.days[key]).forEach(d => { delete days[d]; });
    const mine = ((imp.comDays || {})[key]) || {};
    Object.keys(mine).forEach(d => { if (Math.abs(mine[d]) >= 0.005) days[d] = mine[d]; });
    let total = 0;
    Object.keys(days).forEach(d => { total += days[d]; });
    out[key] = { days: days, total: Math.round(total * 100) / 100 };
  });
  return out;
}

function osApplyImport() {
  if (!osImport) return;
  if (!appData.dailySales) appData.dailySales = {};
  const mine = osIds();
  let n = 0;
  Object.keys(osImport.days).forEach(key => {
    if (!appData.dailySales[key]) appData.dailySales[key] = {};
    Object.keys(osImport.days[key]).forEach(d => {
      const src = osImport.days[key][d];
      const day = appData.dailySales[key][d] || (appData.dailySales[key][d] = {});
      // Replace every OneStem channel for that day, so a re-import is a
      // correction rather than an addition. FloraNext's own channels, cash,
      // EPX and Venmo are never touched -- which is what lets both importers
      // run through December without either wiping the other.
      Object.keys(day).forEach(k => { if (mine.has(k)) delete day[k]; });
      Object.keys(src).forEach(k => {
        if (k === '_tips') { day._tips = src._tips; return; }
        day[k] = { s: src[k].s, t: src[k].t, x: src[k].x };
      });
      if (!src._tips) delete day._tips;
      n++;
    });
  });

  // Only channels that actually carried something. A column of zeros must not
  // put an empty line in the day book for ever -- which is how OneStem's Cash
  // column would otherwise appear beside the hand-typed Cash channel.
  Object.keys(osImport.totals).forEach(id => {
    if (id === '_tips' || Math.abs(osImport.totals[id]) < 0.005) return;
    const existing = dsChannels().find(c => c.id === id);
    if (existing) existing.active = true;
    else dsChannels().push({ id, label: OS_LABEL[id] || id, active: true });
  });

  // THE COMMISSION THE SENDING FLORIST KEEPS never reaches the bank -- FSN
  // deducts it before paying out -- so no statement row exists for it and
  // nothing would ever categorise it. Revenue is counted GROSS from the day
  // book, so leaving it out does not make the books neutral: it makes the
  // month read better than it was, by exactly that figure. Same reasoning as
  // the processors' cut in config.js, with the one difference that matters --
  // that figure lives only in Stripe's dashboard and has to be typed, while
  // this one is in the file just read, so asking anyone to type it would be
  // asking them to copy out a number the app is holding.
  //
  // REPLACED, never added to, which is what lets it travel on the same press
  // as the sales. The id is the month, so re-importing overwrites its own row
  // rather than booking the commission twice; the row is rebuilt from every
  // day the month holds, so a correction that removes the last wire order
  // removes the charge with it and a day the import never saw keeps its own.
  // A hand-entered FSN row carries no such id and is never touched.
  if (!appData.transactions) appData.transactions = {};
  if (!appData.osCommission) appData.osCommission = {};
  const comNow = osCommissionMonths(osImport, appData.osCommission);
  let comTotal = 0;
  Object.keys(comNow).forEach(key => {
    const days = comNow[key].days;
    if (Object.keys(days).length) appData.osCommission[key] = days;
    else delete appData.osCommission[key];
    const list = appData.transactions[key];
    if (list) for (let i = list.length - 1; i >= 0; i--)
      if (String(list[i].id || '').indexOf(OS_COMMISSION_ID) === 0) list.splice(i, 1);
    const amount = comNow[key].total;
    if (Math.abs(amount) < 0.005) return;
    if (!appData.transactions[key]) appData.transactions[key] = [];
    const [y, m] = key.split('-').map(Number);
    appData.transactions[key].push({
      id: OS_COMMISSION_ID + key, date: dsMonthEnd(y, m),
      desc: 'FSN wire commissions', category: 'FSN', vendor: 'FSN',
      amount: amount, type: 'out',
    });
    comTotal += amount;
  });
  if (comTotal && typeof auditLabel === 'function')
    auditLabel('FSN wire commissions from the OneStem sales report');

  // Recorded per month, not per import: one spreadsheet can span several, and
  // the question the next morning is about a month, not about a file.
  Object.keys(osImport.days).forEach(key => {
    dsMarkDone(key, 'os', { days: Object.keys(osImport.days[key]).length,
                            mode: osImport.mode === 'paste' ? 'pasted screen' : 'spreadsheet' });
  });

  const days = n;
  osImport = null;
  saveData();
  renderDailySalesPanel();
  notify(`Imported ${days} day${days === 1 ? '' : 's'} from OneStem`
       + (comTotal ? ` — wire commissions now stand at ${fmt(comTotal)}` : ''));
  if (typeof renderLedger === 'function') renderLedger();
}

function osDismissImport() { osImport = null; renderDailySalesPanel(); }

function osImportHtml() {
  if (typeof osImport === 'undefined' || !osImport) {
    return `
      <div class="staging-area" style="margin-top:16px">
        <h3>Import from OneStem</h3>
        <p style="color:var(--mist);font-size:0.75rem;margin-bottom:10px">
          Sales, tax and tips are read per order and split by how the customer paid —
          card, house account, check. FloraNext&rsquo;s own channels, cash, EPX and Venmo are
          never touched, so both can be imported into the same December.
          Nothing is written until you approve it.
        </p>
        <button class="btn btn-outline" onclick="document.getElementById('os-export-file').click()">📂 Choose spreadsheet</button>
        <input type="file" id="os-export-file" accept=".xlsx" style="display:none" onchange="osLoadExport(event)">
        <div style="font-size:0.72rem;color:var(--mist);margin-top:6px">
          OneStem &rarr; Sales &rarr; <em>Export Spreadsheet</em>. Its Details sheet carries a date
          per order, so one file can cover a whole month.
        </div>

        <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border)">
          <strong style="font-size:0.82rem">Or paste the day&rsquo;s sales screen</strong>
          <p style="color:var(--mist);font-size:0.75rem;margin:4px 0 8px">
            Select the page from the <em>Sales for …</em> heading down past the breakdown, copy, and
            paste it here. The heading is what tells the import which day it is, so include it —
            and paste <strong>one day at a time</strong>, because the order rows carry no date of
            their own. The totals it states are checked against the rows read.
          </p>
          <textarea id="os-paste" placeholder="Paste the day here…"></textarea>
          <button class="btn btn-outline" style="margin-top:6px" onclick="osLoadPaste()">Read pasted day</button>
        </div>
      </div>`;
  }

  const { totals, counted, minD, maxD, changes, checks, problems, identity,
          splits, unallocated, mode, entries, placed, dayTotal,
          commission, readTotal, wireCounted, wireEntries } = osImport;
  const dayCount = Object.values(osImport.days).reduce((s, m) => s + Object.keys(m).length, 0);
  const grand = Object.keys(totals).filter(k => k !== '_tips').reduce((s, k) => s + totals[k], 0);
  const chanLabel = id => (dsChannels().find(c => c.id === id) || {}).label || OS_LABEL[id] || id;

  const countRows = [];
  // Each table against its own stated count, and the day against its own
  // stated total. That last one is the check that was missing: the figure was
  // parsed all along and only ever printed as a footnote, so a paste that came
  // up short -- a scroll region, a half-made selection, or the whole wire
  // table going unread -- looked identical to a quiet day.
  if (mode === 'paste' && entries != null)
    countRows.push({ label: 'Entries', ours: counted - (wireCounted || 0), theirs: entries, n: true });
  if (mode === 'paste' && wireEntries != null)
    countRows.push({ label: 'Wire orders', ours: wireCounted || 0, theirs: wireEntries, n: true });
  if (mode === 'paste' && dayTotal != null)
    countRows.push({ label: "The day's total", ours: readTotal, theirs: dayTotal });
  // Over the count rows AS WELL, or the heading reads "agrees, column by
  // column" above a row that plainly does not -- which is how a day short of
  // its own stated total could still look like a clean import.
  const checkOff = countRows.concat(checks).filter(c => Math.abs(c.ours - c.theirs) > 0.02);
  const checkHtml = !(checks.length || countRows.length) ? '' : `
    <div style="margin-top:12px;padding:10px;border-radius:6px;
                background:${checkOff.length ? '#fff3cd' : 'var(--paper)'};
                border:1px solid ${checkOff.length ? '#ffc107' : 'var(--border)'}">
      <strong style="font-size:0.8rem">${checkOff.length
        ? 'The report&rsquo;s own totals do not match what was read'
        : 'Agrees with the report&rsquo;s own totals, column by column'}</strong>
      <table style="width:100%;font-size:0.75rem;margin-top:6px">
        <tr style="color:var(--mist)"><td></td><td style="text-align:right">read</td>
            <td style="text-align:right">report</td><td></td></tr>
        ${countRows.concat(checks).map(c => `
          <tr><td>${escHtml(c.label)}</td>
              <td style="text-align:right">${c.n ? c.ours : fmt(c.ours)}</td>
              <td style="text-align:right;color:var(--ink-soft)">${c.n ? c.theirs : fmt(c.theirs)}</td>
              <td style="text-align:right;width:1%">${Math.abs(c.ours - c.theirs) > 0.02 ? '⚠️' : '✓'}</td></tr>`).join('')}
      </table>
      ${mode === 'paste' && placed != null ? `
        <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:6px">
          The screen also says <strong>${placed} orders</strong>, which counts orders
          <em>placed</em> that day. It can differ from the entries in either direction — a refund or
          a cancellation is an entry too, and a cancelled order may have been placed weeks earlier,
          while a wire order filled for another shop is counted there and listed in its own table.
        </div>` : ''}
    </div>`;

  // A slipped row is the failure that matters: the paste has a fixed stride, so
  // one blank cell shifts every column after it and a card sale would be filed
  // as a house account. Refused and named, never guessed at.
  const problemHtml = !problems.length ? '' : `
    <div style="margin-top:12px;padding:10px;border-radius:6px;background:#f8d7da;border:1px solid #dc3545">
      <strong style="font-size:0.8rem">${problems.length} row${problems.length === 1 ? ' was' : 's were'} not read</strong>
      <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:4px">
        A column that should hold money does not, which means the paste slipped a line.
        Copy the table again rather than trusting what is below.
      </div>
      <ul style="margin:6px 0 0 18px;font-size:0.72rem;color:var(--ink-soft);max-height:120px;overflow:auto">
        ${problems.slice(0, 12).map(p => `<li>${escHtml(String(p.order || 'row ' + p.row))} — ${escHtml(p.why)}</li>`).join('')}
        ${problems.length > 12 ? `<li>…and ${problems.length - 12} more</li>` : ''}
      </ul>
    </div>`;

  const identityHtml = !identity.length ? '' : `
    <div style="margin-top:12px;padding:10px;border-radius:6px;background:#fff3cd;border:1px solid #ffc107">
      <strong style="font-size:0.8rem">${identity.length} order${identity.length === 1 ? ' does' : 's do'} not add up</strong>
      <ul style="margin:6px 0 0 18px;font-size:0.72rem;color:var(--ink-soft);max-height:120px;overflow:auto">
        ${identity.slice(0, 12).map(o => `<li>${escHtml(o.order)} — ${escHtml(o.why)}</li>`).join('')}
      </ul>
    </div>`;

  const unallocHtml = !unallocated ? '' : `
    <div style="margin-top:12px;padding:10px;border-radius:6px;background:#f8d7da;border:1px solid #dc3545">
      <strong style="font-size:0.8rem">${unallocated} order${unallocated === 1 ? '' : 's'} with money and no payment method</strong>
      <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:4px">
        There is nowhere to file ${unallocated === 1 ? 'it' : 'them'}, so ${unallocated === 1 ? 'it is' : 'they are'}
        left out of the figures below. Worth looking at in OneStem before importing.
      </div>
    </div>`;

  // The figure shown is the figure the ROW WILL HOLD, not this import's own
  // share of it -- a one-day paste adds its day to a month that may already
  // hold others, and showing only the day's own commission beside the words
  // "will be entered" would simply be wrong.
  const comNow = typeof osCommissionMonths === 'function'
    ? osCommissionMonths(osImport, (typeof appData !== 'undefined' && appData.osCommission) || {}) : {};
  const comKeys = Object.keys(comNow).filter(k => Math.abs(comNow[k].total) > 0.005);
  const comCarried = comKeys.reduce((n, k) =>
    n + (Math.abs(comNow[k].total - (commission[k] || 0)) > 0.005 ? 1 : 0), 0);
  const comHtml = !comKeys.length ? '' : `
    <div style="margin-top:12px;padding:10px;border-radius:6px;background:var(--paper);border:1px solid var(--border)">
      <strong style="font-size:0.8rem">${comKeys.length === 1
        ? `An expense of ${fmt(comNow[comKeys[0]].total)} will be entered`
        : `${comKeys.length} expense rows will be entered`}</strong>
      <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:4px">
        The sending florist&rsquo;s commission on the wire orders above, which FSN keeps before paying
        out — so it never appears on a bank statement, and the sales are counted gross.
        Filed under <strong>FSN</strong>, dated month end.
        ${comKeys.length === 1 ? '' : `<br>${comKeys.map(k => {
          const [y, m] = k.split('-').map(Number);
          return `${MONTHS_SHORT[m]} ${y} — ${fmt(comNow[k].total)}`;
        }).join('<br>')}`}
      </div>
      <div style="font-size:0.72rem;color:var(--mist);margin-top:4px">
        ${comCarried ? `Counts every day of the month already imported, not just ${
          osImport.mode === 'paste' ? 'this day' : 'this file'} — so importing again tops it up rather than replacing it with one day&rsquo;s worth.`
        : 'Re-importing a month replaces this row rather than adding another.'}
      </div>
    </div>`;

  // OneStem reports its own Cash column, and the day book already holds a
  // hand-typed Cash channel of its own that sits outside every sales-tax
  // figure by instruction. They are not obviously the same money, so this
  // says what it did rather than quietly deciding.
  const cashHtml = !totals['os-cash'] ? '' : `
    <div style="margin-top:12px;padding:10px;border-radius:6px;background:#fff3cd;border:1px solid #ffc107">
      <strong style="font-size:0.8rem">OneStem reported ${fmt(totals['os-cash'])} of cash</strong>
      <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:4px">
        This is the first time it has. The day book already has its own hand-typed
        <em>Cash</em> channel, which is kept out of every sales-tax figure here. OneStem&rsquo;s cash
        is being kept out too, and on its own line — but if the two are the same money,
        one of them is counting it twice. Worth settling before this becomes a habit.
      </div>
    </div>`;

  const splitHtml = !splits ? '' : `
    <div style="margin-top:12px;padding:8px 10px;border-radius:6px;background:var(--blue-light);font-size:0.75rem">
      ${splits} order${splits === 1 ? '' : 's'} paid by more than one method. Sales and tax are
      apportioned by each method&rsquo;s share, in whole cents, so the parts add back to the order exactly.
    </div>`;

  return `
    <div class="staging-area" style="margin-top:16px;border:2px solid var(--accent2)">
      <h3>OneStem ${mode === 'paste' ? 'screen' : 'spreadsheet'} — ${counted} rows, ${minD}${maxD !== minD ? ' to ' + maxD : ''}</h3>
      <div style="margin:-4px 0 12px;padding:8px 10px;border-radius:6px;background:var(--blue-light);
                  font-size:0.78rem;color:var(--ink)">
        <strong>Nothing has been saved yet.</strong> This is what the import would do —
        press <em>Import ${dayCount} day${dayCount === 1 ? '' : 's'}</em> at the bottom to apply it.
      </div>
      <div class="staging-table-wrap">
        <table>
          <thead><tr><th>Paid by</th><th style="text-align:right">Sales</th></tr></thead>
          <tbody>
            ${Object.keys(totals).filter(k => k !== '_tips')
              .sort((a, b) => totals[b] - totals[a]).map(id => `
              <tr><td><strong>${escHtml(chanLabel(id))}</strong></td>
                  <td class="amount-in" style="text-align:right">${fmt(totals[id])}</td></tr>`).join('')}
            ${totals._tips ? `<tr><td>Tips</td><td style="text-align:right">${fmt(totals._tips)}</td></tr>` : ''}
            <tr style="font-weight:600;border-top:2px solid var(--blue-light)">
              <td>${dayCount} day${dayCount === 1 ? '' : 's'}</td>
              <td class="amount-in" style="text-align:right">${fmt(grand + (totals._tips || 0))}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div style="font-size:0.72rem;color:var(--mist);margin-top:6px">
        Tax-exclusive, as the day book keeps it. Collected tax is recorded alongside but is
        never revenue. The <em>House account payments</em> and <em>Money returned</em> blocks are
        second views of money already in these rows and are not added.
      </div>
      ${problemHtml}
      ${identityHtml}
      ${unallocHtml}
      ${checkHtml}
      ${comHtml}
      ${cashHtml}
      ${splitHtml}
      ${changes.length ? `
        <div style="margin-top:12px;padding:10px;border-radius:6px;background:#fff3cd;border:1px solid #ffc107">
          <strong style="font-size:0.8rem">${changes.length} day${changes.length === 1 ? '' : 's'} will change</strong>
          <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:4px">
            OneStem figures are replaced for every day read. FloraNext, cash, EPX and Venmo are untouched.
          </div>
          <ul style="margin:6px 0 0 18px;font-size:0.75rem;color:var(--ink-soft);max-height:160px;overflow:auto">
            ${changes.slice(0, 60).map(c => {
              const [y, m] = c.key.split('-');
              return `<li>${y}-${String(+m + 1).padStart(2, '0')}-${String(c.d).padStart(2, '0')}:
                      ${fmt(c.had)} → ${fmt(c.will)} <span style="color:${c.will > c.had ? 'var(--green)' : 'var(--red)'}">
                      (${c.will > c.had ? '+' : ''}${fmt(c.will - c.had)})</span></li>`;
            }).join('')}
            ${changes.length > 60 ? `<li>…and ${changes.length - 60} more</li>` : ''}
          </ul>
        </div>` : ''}

      <div style="margin-top:12px;display:flex;gap:8px">
        <button class="btn btn-primary" onclick="osApplyImport()">Import ${dayCount} day${dayCount === 1 ? '' : 's'}</button>
        <button class="btn btn-outline" onclick="osDismissImport()">Cancel</button>
      </div>
    </div>`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { OS_PAY_CHANNEL, OS_LABEL, OS_BASE_COLS, OS_CHECK_COLS, osIds, osMoney, osLooksMoney,
                     osParseDate, osIso, osSplitCents, osAllocate, osNameColumns,
                     osReadOrders, osCheckOrders, osBuildDays, osParsePaste, osWireTable, OS_WIRE_SOURCE,
                     OS_COMMISSION_ID, osCommissionMonths, osParseWorkbook, osColumnSums, OS_CUTOVER_KEY, osMonthKeyAtOrAfter };
}
