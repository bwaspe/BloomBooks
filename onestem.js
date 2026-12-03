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

// Products + Discounts + Delivery + Relay charges. Discounts arrive ALREADY
// NEGATIVE, as they do in the FloraNext export, so they are added. Delivery
// and relay are taxable; tips never are.
const OS_BASE_COLS = ['products', 'discounts', 'delivery', 'relay charges'];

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
  const payCols = Object.keys(OS_PAY_CHANNEL)
    .map(n => ({ col: at(n), id: OS_PAY_CHANNEL[n], name: n }))
    .filter(p => p.col >= 0);
  const baseCols = OS_BASE_COLS.map(n => at(n)).filter(i => i >= 0);

  const orders = [], problems = [];
  rows.forEach((r, k) => {
    if (!r || !r.length) return;
    const dt = iDate >= 0 ? osParseDate(r[iDate]) : fallbackDate;
    if (!dt) { problems.push({ row: k, why: 'no date' }); return; }

    // Every money cell must look like money, or the stride slipped.
    const moneyIdx = [iTotal, iTotal2, iTax, iTips].concat(payCols.map(p => p.col), baseCols)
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
      total2: iTotal2 >= 0 ? osMoney(r[iTotal2]) : null,
      comp: Math.round((base + tax + tips) * 100) / 100,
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
  if (h < 0) return { date, ranged, names: [], rows: [], stated: {}, entries: null, placed: null, dayTotal: null };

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

  // Everything the screen says about itself, to check the read against. Only
  // the lines AFTER the table: "Products" is a column heading as well as a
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

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { OS_PAY_CHANNEL, OS_LABEL, OS_BASE_COLS, osIds, osMoney, osLooksMoney,
                     osParseDate, osIso, osSplitCents, osAllocate, osNameColumns,
                     osReadOrders, osCheckOrders, osBuildDays, osParsePaste, osParseWorkbook };
}
