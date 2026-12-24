// ===========================================================================
// ONESTEM DEPOSITS — what the card money cost on its way to the bank.
//
// The day book records what the customer was charged. The bank receives
// something smaller. Between them sit two deductions that appear NOWHERE else:
//
//   Merchant fees  — card processing, netted out of the deposit.
//   OneStem fees   — OneStem's own cut, netted out of the same deposit.
//
// Same shape as Stripe's fee (see stripe-fee.js) and for the same reason:
// revenue is counted GROSS from the day book, so a netted fee has to be
// entered as an expense or it is never deducted at all -- the deposit simply
// arrives short and the difference is invisible. What is new is that there are
// now TWO of them, from one report, and they are different things.
//
// WHY THE TWO ROWS STAY SEPARATE. On 2026-12-01..03 the merchant fee ran
// 2.74%-4.32% per order (interchange-plus: it varies by card and is nobody's
// decision) while OneStem's own commission was a flat 0.6%. Blended into one
// "fees" figure, OneStem's cut disappears behind the card rate and the one
// number that is actually negotiable stops being visible.
//
// GROUPED BY TRANSACTION DATE, NEVER BANK DATE. Settlement lags a day, so a
// 1-31 December pull is dated by bank date and MISSES 31 December's payments
// while CONTAINING 30 November's. The fee belongs against the sales it came
// from. Both dates are on the Transactions sheet, so this costs nothing -- but
// it does mean the Deposits sheet's own period totals cannot be taken at face
// value, and that pulling a few days past month end is part of the routine.
//
// THE TWO SHEETS DISAGREE ABOUT SIGN. The Deposits sheet writes a fee negative
// (-30.14, as a deduction); the Transactions sheet writes it positive (5.47).
// Dropping the sign to get a positive expense -- which is what stripe-fee.js
// does -- is WRONG here, because a "Fee returned" row carries a genuinely
// negative OneStem fee that must SUBTRACT. Transactions are summed signed and
// the sign is dropped once, at the end.
//
// IT NEVER WRITES ON ITS OWN, same rule as every other reader here: it reads,
// it shows what it found, and a person presses the button.
// ===========================================================================

const DP_SOURCE = 'OneStem credit card deposit report';

// What the books call each deduction. Both are a processor's cut taken out of
// a deposit, which is exactly what 'Payment Processing' is defined for in
// config.js -- including OneStem's commission, which is not a subscription and
// does not belong with the FSN website billing.
const DP_ROWS = [
  { key: 'merchant', desc: 'Card processing fees (OneStem deposits)', category: 'Payment Processing' },
  { key: 'onestem', desc: 'OneStem fees', category: 'Payment Processing' },
];

function dpMoney(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = parseFloat(String(v == null ? '' : v).replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1'));
  return Number.isFinite(n) ? n : 0;
}

const dpR2 = n => Math.round(n * 100) / 100;

// A cell that should hold money and does not is how a shifted column announces
// itself. Blank counts as money -- the report leaves fee cells empty on a
// refund rather than writing zero.
function dpLooksMoney(v) {
  if (v == null || String(v).trim() === '') return true;
  return typeof v === 'number' || /^-?\$?\(?-?[\d,]*\.?\d+\)?$/.test(String(v).trim());
}

// Header rows are NOT row 0 in either sheet -- both open with a title, a date
// range and a note or two, and the Deposits sheet carries a second, narrower
// header for its period totals above the per-deposit table. So the header is
// found by the NAMES it must contain, never by position, and the required list
// is what tells the two Deposits headers apart.
function dpFindHeader(rows, required) {
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const names = (rows[i] || []).map(c => String(c == null ? '' : c).trim().toLowerCase());
    if (required.every(r => names.indexOf(r) >= 0)) return { row: i, names };
  }
  return null;
}

function dpSheet(wb, re) {
  const names = wb && wb.names ? wb.names : Object.keys((wb && wb.sheets) || {});
  const hit = names.find(n => re.test(n));
  return hit ? { name: hit, rows: wb.sheets[hit] || [] } : null;
}

// ---------------------------------------------------------------------------
// Reading the file
// ---------------------------------------------------------------------------
// The period the report was PULLED for, off its own second line
// ('2026-12-01 to 2026-12-04 · America/New_York'). It matters because the file
// is a DEPOSIT report: inside the period every transaction is present, but
// outside it only the stragglers are -- a payment from weeks ago whose refund
// finally settled this week rides along, carrying its original transaction
// date. Without knowing where the period starts, a day made of stragglers
// looks like a day where the books and the card machine disagree.
function dpPeriod(wb) {
  const names = wb && wb.names ? wb.names : Object.keys((wb && wb.sheets) || {});
  for (const n of names) {
    for (const row of (wb.sheets[n] || []).slice(0, 6)) {
      for (const cell of (row || [])) {
        const m = String(cell == null ? '' : cell)
          .match(/(\d{4}-\d{2}-\d{2})\s*(?:to|-|–|—)\s*(\d{4}-\d{2}-\d{2})/);
        if (m) return { from: m[1], to: m[2] };
      }
    }
  }
  return null;
}

function dpParseWorkbook(wb) {
  const tx = dpSheet(wb, /transaction/i);
  if (!tx) {
    return { error: 'No Transactions sheet in that file. This reader wants the ' +
                    'credit card deposit report, which has both a Deposits and a Transactions sheet.' };
  }

  const head = dpFindHeader(tx.rows, ['amount', 'merchant fees', 'onestem fees']);
  if (!head) {
    return { error: 'Could not find the column headings on the Transactions sheet.',
             seen: (tx.rows[0] || []).map(c => String(c == null ? '' : c)).filter(Boolean).slice(0, 12) };
  }
  const at = n => head.names.indexOf(n);
  const iDate = at('transaction date');
  const iBank = at('bank date');
  const iAmt = at('amount');
  const iMerch = at('merchant fees');
  const iOne = at('onestem fees');
  const iAct = at('activity');
  const iDep = at('deposit');
  const iOrders = at('order amounts');
  if (iDate < 0) {
    return { error: 'That Transactions sheet has no Transaction date column, so the fees ' +
                    'cannot be put against the days they came from.' };
  }

  const rows = [], problems = [];
  tx.rows.slice(head.row + 1).forEach((r, k) => {
    if (!r || !r.length) return;
    if (!String(r[iAmt] == null ? '' : r[iAmt]).trim() && !String(r[iDate] || '').trim()) return;
    const bad = [iAmt, iMerch, iOne].filter(i => i >= 0 && !dpLooksMoney(r[i]));
    if (bad.length) {
      problems.push({ row: k, why: 'a column that should be money is not: '
        + bad.map(i => head.names[i] + '=' + JSON.stringify(r[i])).join(', ') });
      return;
    }
    const dt = osParseDate(r[iDate]);
    if (!dt) { problems.push({ row: k, why: 'no transaction date' }); return; }
    rows.push({
      dt, iso: osIso(dt),
      bank: iBank >= 0 ? osParseDate(r[iBank]) : null,
      deposit: iDep >= 0 ? String(r[iDep] || '').trim() : '',
      activity: iAct >= 0 ? String(r[iAct] || '').trim() : '',
      orders: iOrders >= 0 ? String(r[iOrders] || '').trim() : '',
      amount: dpMoney(r[iAmt]),
      // SIGNED, deliberately -- see the header. A fee returned is negative and
      // has to come back off the month's total.
      merchant: iMerch >= 0 ? dpMoney(r[iMerch]) : 0,
      onestem: iOne >= 0 ? dpMoney(r[iOne]) : 0,
    });
  });

  // The Deposits sheet is read only to check our arithmetic and to list what
  // reached the bank; nothing is computed from it. Its absence is survivable.
  const deposits = [];
  let stated = null;
  const dep = dpSheet(wb, /deposit/i);
  if (dep) {
    const dh = dpFindHeader(dep.rows, ['deposit', 'deposit amount']);
    if (dh) {
      const d = n => dh.names.indexOf(n);
      dep.rows.slice(dh.row + 1).forEach(r => {
        if (!r || !String(r[d('deposit')] || '').trim()) return;
        const bd = d('bank date') >= 0 ? osParseDate(r[d('bank date')]) : null;
        deposits.push({
          id: String(r[d('deposit')] || '').trim(),
          bank: bd, bankIso: bd ? osIso(bd) : '',
          status: d('status') >= 0 ? String(r[d('status')] || '').trim() : '',
          account: d('bank account') >= 0 ? String(r[d('bank account')] || '').trim() : '',
          collections: d('card collections') >= 0 ? dpMoney(r[d('card collections')]) : 0,
          onestem: Math.abs(d('onestem fees') >= 0 ? dpMoney(r[d('onestem fees')]) : 0),
          merchant: Math.abs(d('merchant fees') >= 0 ? dpMoney(r[d('merchant fees')]) : 0),
          amount: dpMoney(r[d('deposit amount')]),
          difference: d('difference') >= 0 ? dpMoney(r[d('difference')]) : 0,
          breakdown: d('breakdown') >= 0 ? String(r[d('breakdown')] || '').trim() : '',
        });
      });
    }
    // The period-total block above the table, under its own narrower header.
    const ph = dpFindHeader(dep.rows, ['card collections', 'net deposited']);
    if (ph) {
      const row = dep.rows[ph.row + 1] || [];
      const p = n => ph.names.indexOf(n);
      stated = {
        collections: p('card collections') >= 0 ? dpMoney(row[p('card collections')]) : null,
        onestem: p('onestem fees') >= 0 ? Math.abs(dpMoney(row[p('onestem fees')])) : null,
        merchant: p('merchant fees') >= 0 ? Math.abs(dpMoney(row[p('merchant fees')])) : null,
        net: p('net deposited') >= 0 ? dpMoney(row[p('net deposited')]) : null,
      };
    }
  }

  if (!rows.length) return { error: 'No transaction rows found in that file.' };
  return { rows, deposits, stated, problems, period: dpPeriod(wb) };
}

// ---------------------------------------------------------------------------
// OneStem's fee is two different things in one column
// ---------------------------------------------------------------------------
// On a shop order it is a flat commission, a fraction of a percent. On a WEB
// order it is instead the service charge the customer paid at checkout, plus
// sales tax on that charge -- money that passed through the merchant account
// and goes straight back out. Both land in the same column with nothing to
// tell them apart, so the split is INFERRED and reported as such: nothing is
// written from it, and the two expense rows use the report's own totals.
//
// A WEB ORDER'S WHOLE FEE IS THE SERVICE CHARGE -- the commission is not taken
// on top of it. That is not an assumption: three web orders on one day each
// matched the service charge plus sales tax at the DELIVERY jurisdiction's
// rate, to the cent -- 8.99 x 1.08375 in Westchester, 8.99 x 1.08875 in
// Yonkers -- with no room left for a commission on top. The first version of
// this split took the EXCESS over the commission as the service charge, which
// came out a couple of dollars light: close enough to look right, which is
// exactly why it is written down here.
//
// THE RATE IS DERIVED, NEVER HARDCODED, AND IN TWO PASSES. A median of the
// implied rates is only a starting point: on small orders a half-cent rounds
// up and skews it (0.01 on 1.08 reads as 0.93%). So the median classifies, and
// then the rate is recomputed from the shop orders alone as a plain
// total-over-total -- and the figures reported are DIRECT SUMS of each group's
// fees, so no multiplication or rounding enters the answer at all. The rate
// survives only as something to show.
//
// Needs enough rows to have a meaningful middle, which is one more reason this
// is a monthly job rather than a daily one.
const DP_WEB_MARGIN = 0.50;   // a commission is out by cents; a service charge by dollars

function dpSplitOneStemFee(rows) {
  const pays = rows.filter(r => r.amount > 0.005 && r.onestem > 0);
  if (pays.length < 5) return null;

  // Pass 1: a rough rate. Rows under $10 are left out where there are enough
  // without them, because that is where cent-rounding does its damage.
  const big = pays.filter(r => r.amount >= 10);
  const basis = big.length >= 5 ? big : pays;
  const rates = basis.map(r => r.onestem / r.amount).sort((a, b) => a - b);
  const mid = Math.floor(rates.length / 2);
  let rate = rates.length % 2 ? rates[mid] : (rates[mid - 1] + rates[mid]) / 2;
  if (!(rate > 0) || rate > 0.1) return null;         // not a commission; don't guess

  const classify = r => r.onestem - r.amount * rate > DP_WEB_MARGIN;

  // Pass 2: refine the rate off the shop orders only, then classify once more.
  const shop = pays.filter(r => !classify(r));
  const shopAmt = shop.reduce((s, r) => s + r.amount, 0);
  if (shopAmt > 0) {
    const refined = shop.reduce((s, r) => s + r.onestem, 0) / shopAmt;
    if (refined > 0 && refined < 0.1) rate = refined;
  }

  const web = [], commissionRows = [];
  pays.forEach(r => (classify(r) ? web : commissionRows).push(r));
  return {
    rate,
    commission: dpR2(commissionRows.reduce((s, r) => s + r.onestem, 0)),
    passthrough: dpR2(web.reduce((s, r) => s + r.onestem, 0)),
    web: web.map(r => ({ order: dpOrderNo(r.orders), iso: r.iso, fee: dpR2(r.onestem) })),
  };
}

// 'Order amounts' reads like '#10042 — 86.50'; the number before the dash is
// what anyone looking this up in OneStem will search for.
function dpOrderNo(s) {
  const m = String(s || '').match(/#\s*(\d+)/);
  return m ? '#' + m[1] : String(s || '').trim();
}

// ---------------------------------------------------------------------------
// What the day book says the card took, against what the report says
// ---------------------------------------------------------------------------
// This is the check that earns the feature. The day book's card sales plus its
// tax plus that day's tips should equal the report's card collections exactly:
// the same figure from two systems by two routes, one built from the orders
// and one from what the bank actually received. It tied on the first day it
// was run against real figures.
//
// Tips are stored per DAY rather than per channel, so a tip on a house-account
// order would show up here as a difference. Reported, never refused: a
// difference is a question, not a verdict.
//
// ONLY DAYS INSIDE THE REPORT'S OWN PERIOD ARE CHECKED. Outside it the file
// holds stragglers and nothing else -- a 7 November payment whose refund
// settled this week is in here as two rows netting to zero, and comparing that
// against everything 7 November actually took would report a shortfall of a
// whole day's card sales that is not real. A day with no rows at all is
// skipped rather than reported empty: the last day or two of any pull has not
// settled yet, which is the normal state of the newest day, not a fault.
function dpDayCheck(rows, period) {
  const inPeriod = r => !period || (r.iso >= period.from && r.iso <= period.to);
  const byDay = {};
  rows.filter(inPeriod).forEach(r => {
    const key = `${r.dt.y}-${r.dt.m}`;
    if (!byDay[key]) byDay[key] = {};
    byDay[key][r.dt.d] = dpR2((byDay[key][r.dt.d] || 0) + r.amount);
  });
  const out = [];
  Object.keys(byDay).forEach(key => {
    Object.keys(byDay[key]).forEach(d => {
      const day = ((appData.dailySales || {})[key] || {})[d];
      const theirs = byDay[key][d];
      if (!day) {
        if (Math.abs(theirs) > 0.005) out.push({ key, d, theirs, ours: null, why: 'no day book entry' });
        return;
      }
      const card = day['os-card'] || {};
      const ours = dpR2((card.s || 0) + (card.t || 0) + (day._tips || 0));
      out.push({ key, d, ours, theirs, off: dpR2(theirs - ours) });
    });
  });
  return out.sort((a, b) => (a.key + String(a.d).padStart(2, '0')) < (b.key + String(b.d).padStart(2, '0')) ? -1 : 1);
}

// rows -> one set of figures per month, keyed the way the day book keys months.
//
// Totals stay SIGNED. The temptation is to drop the sign so the expense row
// comes out positive, and for an ordinary month that is the same number -- but
// a month present only through its stragglers can be genuinely negative. The
// first row of 2026-12-04's report is one: a $1.08 November test, refunded.
// The refund returned OneStem's cent and the card processor kept its 33, so
// November's share of that file is zero collected and 33c of fee. Flip the
// sign on a month that nets to a REFUND of fees and it gets booked as a cost.
function dpByMonth(rows, period) {
  const months = {};
  rows.forEach(r => {
    const key = `${r.dt.y}-${r.dt.m}`;
    if (!months[key]) months[key] = { key, year: r.dt.y, month: r.dt.m,
                                      collections: 0, merchant: 0, onestem: 0,
                                      rows: [], inPeriod: 0 };
    const m = months[key];
    m.collections += r.amount;
    m.merchant += r.merchant;
    m.onestem += r.onestem;
    m.rows.push(r);
    if (!period || (r.iso >= period.from && r.iso <= period.to)) m.inPeriod++;
  });
  Object.values(months).forEach(m => {
    m.collections = dpR2(m.collections);
    m.merchant = dpR2(m.merchant);
    m.onestem = dpR2(m.onestem);
    m.net = dpR2(m.collections - m.merchant - m.onestem);
    m.split = dpSplitOneStemFee(m.rows);
    // No row of this month falls inside what the report was pulled for, so
    // what is here is late-settling odds and ends, not the month.
    m.stragglers = !!period && m.inPeriod === 0;
  });
  return months;
}

// ---------------------------------------------------------------------------
// The import
// ---------------------------------------------------------------------------
let dpImport = null;

function dpBuild(parsed, meta) {
  const months = dpByMonth(parsed.rows, parsed.period);
  // Ours against the report's own period totals. Only meaningful when the file
  // covers whole deposits, which is why a mismatch is shown rather than raised:
  // grouping by transaction date legitimately disagrees at the edges.
  const checks = [];
  if (parsed.stated) {
    const all = Object.values(months).reduce((a, m) => ({
      collections: a.collections + m.collections,
      merchant: a.merchant + m.merchant,
      onestem: a.onestem + m.onestem,
    }), { collections: 0, merchant: 0, onestem: 0 });
    if (parsed.stated.collections != null)
      checks.push({ label: 'Card collections', ours: dpR2(all.collections), theirs: parsed.stated.collections });
    if (parsed.stated.merchant != null)
      checks.push({ label: 'Merchant fees', ours: dpR2(all.merchant), theirs: parsed.stated.merchant });
    if (parsed.stated.onestem != null)
      checks.push({ label: 'OneStem fees', ours: dpR2(all.onestem), theirs: parsed.stated.onestem });
  }
  dpImport = Object.assign({
    months, checks, deposits: parsed.deposits || [], period: parsed.period || null,
    dayCheck: dpDayCheck(parsed.rows, parsed.period),
    counted: parsed.rows.length, problems: parsed.problems || [],
    // Which of this file's months have been entered from THIS upload, so a
    // report covering more than one can be worked through a month at a time.
    entered: {},
  }, meta || {});
  renderDailySalesPanel();
}

function dpLoadFile(evt) {
  const file = evt.target.files && evt.target.files[0];
  evt.target.value = '';
  if (!file) return;
  file.arrayBuffer()
    .then(buf => xlsxRead(buf))
    .then(wb => {
      const p = dpParseWorkbook(wb);
      if (p.error) { dpImport = { error: p.error, seen: p.seen }; renderDailySalesPanel(); return; }
      dpBuild(p, { file: file.name });
    })
    .catch(err => notify('Could not read that spreadsheet: ' + (err && err.message || err), true));
}

// What is already in the books for that month, so a second upload of an
// overlapping range does not quietly enter the fee twice. Overlapping ranges
// are EXPECTED here, not an accident: pulling a few days past month end is the
// instruction, so the next month's pull covers days this one already has.
function dpExisting(key) {
  return (appData.transactions[key] || []).filter(t =>
    t.type === 'out' && /onestem/i.test((t.vendor || '') + ' ' + (t.desc || '')));
}

function dpConfirm(key) {
  if (!dpImport || !dpImport.months || !dpImport.months[key]) return;
  const m = dpImport.months[key];
  const rows = DP_ROWS
    .map(r => ({ desc: r.desc, category: r.category, amount: dpR2(m[r.key]) }))
    .filter(r => Math.abs(r.amount) > 0.005);
  if (!rows.length) { notify('Nothing to enter for that month', true); return; }

  const existing = dpExisting(key);
  if (existing.length && !confirm(
      `There ${existing.length === 1 ? 'is already a OneStem fee row' : 'are already ' + existing.length + ' OneStem fee rows'} ` +
      `in ${MONTHS_SHORT[m.month]} ${m.year}, totalling ${fmt(existing.reduce((s, t) => s + t.amount, 0))}.\n\n` +
      `Add ${rows.length === 1 ? 'this one' : 'these ' + rows.length} as well?`)) return;

  const end = dsMonthEnd(m.year, m.month);
  if (!appData.transactions[key]) appData.transactions[key] = [];
  rows.forEach(r => {
    appData.transactions[key].push({
      id: 'dp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      date: end, desc: r.desc, category: r.category,
      vendor: 'OneStem', amount: r.amount, type: 'out',
    });
  });
  if (typeof auditLabel === 'function') auditLabel('OneStem fees from the deposit report');
  saveData();
  dsMarkDone(key, 'deposits', { merchant: m.merchant, onestem: m.onestem, collections: m.collections });
  const total = dpR2(rows.reduce((s, r) => s + r.amount, 0));
  notify(`Entered ${fmt(total)} for ${MONTHS_SHORT[m.month]} ${m.year}`);
  // THE IMPORT STAYS. A file covering two months is the normal case, not an
  // edge one -- pulling a few days past month end is the instruction, so the
  // last day settles into the next month and lands in the same file. Clearing
  // the import here meant entering December took January's button away with
  // it, and the only way back to it was to upload the same file again.
  if (!dpImport.entered) dpImport.entered = {};
  dpImport.entered[key] = { total: total, rows: rows.length };
  renderDailySalesPanel();
  if (typeof renderLedger === 'function') renderLedger();
}

function dpDismiss() { dpImport = null; renderDailySalesPanel(); }

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------
function dpPct(n) { return (n * 100).toFixed(2) + '%'; }

// fmt() takes the absolute value, which is right everywhere else in the app
// because an amount's direction is carried by its type rather than its sign.
// Here it is not: a month can net to a REFUND of fees, and '$0.33' against
// '$0.33' is the one distinction this panel exists to show.
function dpFmt(n) { return (n < -0.005 ? '−' : '') + fmt(n); }

function dpReportHtml() {
  if (!dpImport) return '';
  if (dpImport.error) {
    return `
      <div style="font-size:0.76rem;color:var(--red);padding:10px 0">
        ${escHtml(dpImport.error)}
        ${(dpImport.seen || []).length ? `
          <div style="color:var(--mist);margin-top:6px;font-size:0.72rem">
            What it did find: ${escHtml((dpImport.seen || []).join(', '))}.
          </div>` : ''}
        <button class="btn btn-outline btn-sm" style="margin-top:8px" onclick="dpDismiss()">Close</button>
      </div>`;
  }

  const months = Object.values(dpImport.months || {})
    .sort((a, b) => (a.year * 12 + a.month) - (b.year * 12 + b.month));
  const offChecks = (dpImport.checks || []).filter(c => Math.abs(c.ours - c.theirs) > 0.005);
  const offDays = (dpImport.dayCheck || []).filter(d => d.ours === null || Math.abs(d.off) > 0.02);
  // "Not now" is the wrong word for a panel you have already entered a month
  // from -- it reads as though nothing happened.
  const enteredCount = months.filter(m => (dpImport.entered || {})[m.key]).length;

  return `
    <div style="font-size:0.78rem;padding:10px 0">
      <div style="margin-bottom:8px;color:var(--mist)">
        ${dpImport.counted} transaction${dpImport.counted === 1 ? '' : 's'} read${
          dpImport.file ? ' from ' + escHtml(dpImport.file) : ''}${
          dpImport.period ? ', pulled for ' + escHtml(dpImport.period.from) + ' to ' + escHtml(dpImport.period.to) : ''
        }, grouped by the day the card was charged rather than the day the money landed.
      </div>

      ${(dpImport.problems || []).length ? `
        <div style="color:var(--amber);margin-bottom:8px">
          ${dpImport.problems.length} row${dpImport.problems.length === 1 ? '' : 's'} skipped:
          ${escHtml(dpImport.problems.slice(0, 3).map(p => p.why).join('; '))}${
            dpImport.problems.length > 3 ? '…' : ''}
        </div>` : ''}

      ${months.map(m => {
        const existing = dpExisting(m.key);
        const total = dpR2(m.merchant + m.onestem);
        // Entered from this upload, a moment ago, as against rows that were
        // already sitting in that month from some earlier report. Both are
        // true at once once a month is entered, and they read very
        // differently: one is a confirmation, the other a duplicate warning.
        const done = (dpImport.entered || {})[m.key];
        return `
        <div style="border:1px solid var(--line);border-radius:6px;padding:10px 12px;margin-bottom:10px">
          <div style="font-weight:600;margin-bottom:6px">${escHtml(MONTHS_SHORT[m.month] + ' ' + m.year)}</div>
          ${m.stragglers ? `
            <div style="color:var(--mist);margin-bottom:8px;font-size:0.73rem">
              Not this report's period — these are late-settling items from an earlier month that
              rode along in one of these deposits, so this is their share of the fees and nothing else.
            </div>` : ''}
          <table style="font-size:0.76rem;border-collapse:collapse;margin-bottom:8px">
            <tr><td style="padding:2px 16px 2px 0">Card collections</td>
                <td style="text-align:right">${dpFmt(m.collections)}</td><td></td></tr>
            <tr><td style="padding:2px 16px 2px 0">Card processing fees</td>
                <td style="text-align:right">${dpFmt(m.merchant)}</td>
                <td style="padding-left:12px;color:var(--mist)">${m.collections ? dpPct(m.merchant / m.collections) : ''}</td></tr>
            <tr><td style="padding:2px 16px 2px 0">OneStem fees</td>
                <td style="text-align:right">${dpFmt(m.onestem)}</td>
                <td style="padding-left:12px;color:var(--mist)">${m.collections ? dpPct(m.onestem / m.collections) : ''}</td></tr>
            <tr><td style="padding:2px 16px 2px 0;border-top:1px solid var(--line)">Banked</td>
                <td style="text-align:right;border-top:1px solid var(--line)">${dpFmt(m.net)}</td>
                <td style="padding-left:12px;color:var(--mist);border-top:1px solid var(--line)">${
                  m.collections ? 'kept ' + dpPct(m.net / m.collections) : ''}</td></tr>
          </table>

          ${m.split && m.split.web.length ? `
            <div style="color:var(--mist);margin-bottom:8px;font-size:0.73rem">
              Of that OneStem figure, <strong>${dpFmt(m.split.commission)}</strong> looks like their
              commission at ${dpPct(m.split.rate)} of what the cards took, and
              <strong>${dpFmt(m.split.passthrough)}</strong> like the service charge plus tax that
              ${m.split.web.length} web customer${m.split.web.length === 1 ? '' : 's'}
              paid at checkout — your money in, their money straight back out
              (${escHtml(m.split.web.map(w => w.order + ' ' + dpFmt(w.fee)).join(', '))}).
              Worked out from the spread of the fees, not stated anywhere in the file, so it is
              shown and not used: both rows below are the report's own totals.
            </div>` : m.split ? `
            <div style="color:var(--mist);margin-bottom:8px;font-size:0.73rem">
              The OneStem fee runs at ${dpPct(m.split.rate)} of what the cards took, with no web
              service charges among it.
            </div>` : ''}

          ${done ? `
            <div style="color:var(--green);margin-bottom:2px">
              ✓ Entered — ${done.rows === 1 ? 'one row' : done.rows + ' rows'} totalling
              ${dpFmt(done.total)}, dated ${escHtml(dsMonthEnd(m.year, m.month))} under
              <strong>Payment Processing</strong>.
            </div>` : `
          ${existing.length ? `<div style="color:var(--amber);margin-bottom:8px">
            ${existing.length === 1 ? 'A OneStem fee row is' : existing.length + ' OneStem fee rows are'}
            already in that month, totalling ${dpFmt(existing.reduce((s, t) => s + t.amount, 0))}.</div>` : ''}

          <div style="color:var(--mist);margin-bottom:8px">
            ${DP_ROWS.filter(r => Math.abs(m[r.key]) > 0.005).length === 1 ? 'One row' : 'Two rows'}
            dated ${escHtml(dsMonthEnd(m.year, m.month))} under <strong>Payment Processing</strong>,
            kept apart so OneStem's own cut stays visible behind the card rate.
          </div>
          <button class="btn btn-primary btn-sm" onclick="dpConfirm('${jsArg(m.key)}')">Enter ${dpFmt(total)}</button>`}
        </div>`;
      }).join('')}

      ${(dpImport.deposits || []).length ? `
        <div style="color:var(--mist);font-size:0.73rem;margin-bottom:8px">
          ${dpImport.deposits.length} deposit${dpImport.deposits.length === 1 ? '' : 's'} in the file:
          ${escHtml(dpImport.deposits.map(d => d.id + ' ' + dpFmt(d.amount) + ' on ' + d.bankIso).join(' · '))}.
          ${dpImport.deposits.some(d => Math.abs(d.difference) > 0.005)
            ? '<span style="color:var(--amber)">One does not match its own breakdown.</span>'
            : 'Each matches its own breakdown.'}
        </div>` : ''}

      ${offChecks.length ? `
        <div style="color:var(--amber);margin-bottom:8px">
          Against the file's own period totals:
          ${offChecks.map(c => escHtml(c.label) + ' ' + dpFmt(c.ours) + ' vs ' + dpFmt(c.theirs)).join(', ')}.
          Expected when the range starts or ends mid-deposit — the file totals by bank date and this
          totals by transaction date.
        </div>` : `<div style="color:var(--mist);font-size:0.73rem;margin-bottom:8px">
          Every column ties to the file's own period totals.</div>`}

      ${offDays.length ? `
        <div style="color:var(--amber);margin-bottom:8px">
          The day book disagrees on ${offDays.length} day${offDays.length === 1 ? '' : 's'}:
          ${offDays.slice(0, 5).map(d => {
            const [y, mo] = d.key.split('-').map(Number);
            return escHtml(MONTHS_SHORT[mo] + ' ' + d.d) + ' — ' +
              (d.ours === null ? 'nothing imported, ' + dpFmt(d.theirs) + ' charged'
                               : dpFmt(d.ours) + ' here, ' + dpFmt(d.theirs) + ' charged');
          }).join('; ')}${offDays.length > 5 ? '…' : ''}.
          Tips are held per day rather than per channel, so a tip on a house-account order shows up here.
        </div>` : (dpImport.dayCheck || []).length ? `
        <div style="color:var(--mist);font-size:0.73rem;margin-bottom:8px">
          Card collections match the day book on all ${dpImport.dayCheck.length} days.</div>` : ''}

      <button class="btn btn-outline btn-sm" onclick="dpDismiss()">${
        enteredCount ? (enteredCount === months.length ? 'Close' : 'Done for now') : 'Not now'
      }</button>
    </div>`;
}

function dpPanelHtml() {
  return `
    <div class="ledger-wrap" style="margin-top:18px">
      <div class="ledger-header" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <h3 style="margin:0">What the card money cost</h3>
        <span style="font-size:0.7rem;color:var(--mist)">
          Card processing and OneStem's own cut are both netted out of each deposit, so neither
          appears in the bank and both have to be entered. Upload the
          <em>credit card deposit report</em> — pull a few days past month end, since the last
          day settles the next morning.
        </span>
        <button class="btn btn-outline btn-sm" style="margin-left:auto"
                onclick="document.getElementById('dp-file').click()">Upload deposit report</button>
        <input type="file" id="dp-file" accept=".xlsx" style="display:none" onchange="dpLoadFile(event)">
      </div>
      <div style="padding:0 16px 14px">${dpReportHtml()}</div>
    </div>`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { dpMoney, dpLooksMoney, dpFindHeader, dpParseWorkbook,
                     dpSplitOneStemFee, dpByMonth, dpDayCheck, DP_ROWS,
                     // The panel's own state, so a report spanning two months
                     // can be walked through the way a person walks through it.
                     dpBuild, dpConfirm, dpReportHtml, dpDismiss };
}
