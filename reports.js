// ============================================================
// TAX SUMMARY PANEL
// ============================================================
function getYearTx(yr) {
  // Flatten all non-vault transactions for the year (or vault if no real tx)
  let all = [];
  MONTHS_SHORT.forEach((_, mi) => {
    const allTxs = getTransactions(yr, mi);
    const hasReal = allTxs.some(t => !t._vault);
    const txs = hasReal ? allTxs.filter(t => !t._vault) : allTxs;
    all = all.concat(txs);
  });
  return all;
}

function isCashRevenue(t) {
  if (t.category !== 'Revenue') return false;
  const d = (t.desc || '').toLowerCase();
  const v = (t.vendor || '').toLowerCase();
  return d === 'cash' || v === 'cash';
}

function isPayrollTax(t) {
  // Gusto payroll-tax draft (ID 9138864001) — identified by vendor tag or description
  const v = (t.vendor || '').toLowerCase();
  const d = (t.desc || '').toLowerCase();
  return v.includes('gusto') && (v.includes('payroll tax') || d.includes('9138864001'));
}

// Sales tax has lived in two places. Through 2025 it was an expense under
// Taxes; from January 2026 it has its own pass-through category, excluded from
// the profit and loss because the money was never the shop's.
//
// This function feeds the accountant's tax breakdown, which has to show the
// remittance whichever way it is filed -- looking only under Taxes reported
// $0.00 of sales tax for 2026 against $17,868.14 actually paid to New York.
function isSalesTax(t) {
  if (t.category === 'Sales Tax Remitted') return true;
  if (t.category !== 'Taxes') return false;
  const d = (t.desc || '').toLowerCase();
  const v = (t.vendor || '').toLowerCase();
  return d.includes('sales tax') || d.includes('sw2620818643') || v.includes('sales tax');
}

// Whether the year's sales tax sits outside the expense totals, which decides
// what the breakdown must say about it.
function salesTaxIsPassthrough(allTx) {
  return allTx.some(t => t.category === 'Sales Tax Remitted');
}

// What customers were CHARGED, as opposed to what was handed over. The two are
// different questions and the accountant needs both: collected is inside the
// 1099-K gross, so it is what reconciles the forms to income; remitted is the
// cash that left. They differ by a quarter's timing -- June to August is paid
// in September -- so at any year end one quarter is collected and not yet sent.
//
// Only part of it is keyed. On EPX, cash and Venmo the tax is derived from the
// taxable total rather than entered, so taking the day book's tax column alone
// understates it. Derived here the same way the sales tax return does.
function salesTaxCollected(year) {
  if (typeof dsMonth !== 'function' || typeof dsTaxMode !== 'function') return null;
  const rate = bbTaxRate();
  let entered = 0, derived = 0, sawAny = false;
  for (let m = 0; m < 12; m++) {
    const days = dsMonth(year, m) || {};
    Object.keys(days).forEach(day => {
      const d = days[day] || {};
      Object.keys(d).forEach(k => {
        if (k.startsWith('_')) return;
        // Cash is kept out of every sales-tax figure -- see
        // DS_TAX_EXCLUDED_CHANNELS. Excluded, not treated as exempt.
        if (typeof dsExcludedFromTax === 'function' && dsExcludedFromTax(k)) return;
        const rec = d[k] || {};
        const s = Number(rec.s) || 0, t = Number(rec.t) || 0;
        if (!s && !t) return;
        sawAny = true;
        if (Math.abs(t) > 0.005) { entered += t; return; }
        const chan = (typeof dsChannels === 'function'
          ? dsChannels().find(c => c.id === k) : null) || { id: k };
        const mode = dsTaxMode(chan);
        // NULL, not 0, when a 'detail' day carries no taxable base -- that is
        // the unclassified case and dsDayTax has to see the difference.
        //
        // This function used to derive tax for 'detail' days as well, which
        // dsDayTax refuses to do, so the two screens disagreed about the same
        // day: the Sales Tax panel listed it as having no tax recorded while
        // this one quietly counted a derived figure into "collected". One rule
        // now, in one place.
        const taxable = mode === 'exempt' ? 0
                      : mode === 'all' ? s
                      : (rec.x != null ? Number(rec.x) || 0 : null);
        const dt = typeof dsDayTax === 'function'
          ? dsDayTax(rec, taxable, mode)
          : { tax: 0, derived: false };
        if (dt.derived) derived += dt.tax;
      });
    });
  }
  if (!sawAny) return null;          // no day book for that year — nothing to derive from
  return { entered, derived, total: entered + derived };
}

function isPropertyTax(t) {
  if (t.category !== 'Taxes') return false;
  const d = (t.desc || '').toLowerCase();
  const v = (t.vendor || '').toLowerCase();
  return d.includes('property') || v.includes('property');
}

// One year's totals by category. The two flags are the whole difference
// between the accountant's view and the owner's own, and they exist so the two
// cannot drift: the tax summary drops Payroll1 and cash revenue, the yearly
// summary keeps both. Sales tax remitted is excluded either way -- it is money
// held for the state and is reported in the tax breakdown instead, so leaving
// it in a column headed "Category Totals" invites deducting it twice.
function categoryTotalsFor(yr, opts) {
  opts = opts || {};
  const totals = {};
  CATEGORIES.forEach(c => totals[c] = 0);
  getYearTx(yr).forEach(t => {
    if (totals[t.category] === undefined) return;
    if (!opts.withPayroll1 && t.category === 'Payroll1') return;
    if (!opts.withCashRevenue && isCashRevenue(t)) return;
    if (PASSTHROUGH_CATEGORIES.indexOf(t.category) >= 0) return;
    // Signed: a row facing against its category's natural side is a reversal
    // and subtracts. See catSigned in config.js for what this cost.
    totals[t.category] += catSigned(t);
  });
  return totals;
}

function renderTaxPanel() {
  const yr = appData.activeYear;
  const el = document.getElementById('tax-summary-content');
  // Same guard renderMonthPanel has. It is now called from ledgerFileUnfiled,
  // which can run from a screen where this panel is not in the document.
  if (!el) return;
  const allTx = getYearTx(yr);

  const totals = categoryTotalsFor(yr);

  // Tax sub-line breakdown
  const payrollTax = allTx.filter(isPayrollTax).reduce((s,t) => s + t.amount, 0);
  const salesTax   = allTx.filter(isSalesTax).reduce((s,t) => s + t.amount, 0);
  const propertyTax= allTx.filter(isPropertyTax).reduce((s,t) => s + t.amount, 0);

  const revenue = totals['Revenue'] || 0;
  // Capital is out of the expense total and reported on its own below. It is
  // the one figure here the accountant does something ELSE with -- it goes on
  // the depreciation schedule -- so burying it among the overheads is how it
  // gets deducted in full in the wrong year.
  const capital = CAPITAL_CATEGORIES.reduce((s,c) => s + (totals[c]||0), 0);
  const loanPrincipal = LOAN_PRINCIPAL_CATEGORIES.reduce((s,c) => s + (totals[c]||0), 0);
  const ownerDraw = OWNER_DRAW_CATEGORIES.reduce((s,c) => s + (totals[c]||0), 0);
  const ownerIn = NON_REVENUE_IN_CATEGORIES.reduce((s,c) => s + (totals[c]||0), 0);
  // isNonExpenseCat covers what LEAVES without being a cost. An Owner
  // Contribution is the other direction, and leaving it out of this filter
  // added money the owner put IN to the expense total -- so a $5,000
  // contribution read as $5,000 of costs and $5,000 less profit.
  const totalExp = CATEGORIES.filter(c =>
    c !== 'Revenue' && c !== 'Payroll1' &&
    !isNonExpenseCat(c) && !isNonRevenueInCat(c)).reduce((s,c) => s + (totals[c]||0), 0);
  const net = revenue - totalExp;

  el.innerHTML = `
    <div style="display:flex;gap:12px;margin-bottom:24px;flex-wrap:wrap">
      <div class="kpi-card revenue" style="min-width:160px"><div class="kpi-label">Total Revenue</div><div class="kpi-value">${fmt(revenue)}</div></div>
      <div class="kpi-card expense" style="min-width:160px"><div class="kpi-label">Total Expenses</div><div class="kpi-value">${fmt(totalExp)}</div></div>
      <div class="kpi-card profit" style="min-width:160px"><div class="kpi-label">Net Income</div><div class="kpi-value" style="color:${net>=0?'var(--green)':'var(--red)'}">${fmt(net)}</div></div>
      ${capital ? `<div class="kpi-card" style="min-width:160px;border-top:3px solid var(--mist)">
        <div class="kpi-label">Capital Spending</div><div class="kpi-value">${fmt(capital)}</div></div>` : ''}
      ${loanPrincipal ? `<div class="kpi-card" style="min-width:160px;border-top:3px solid var(--mist)">
        <div class="kpi-label">Loan Principal</div><div class="kpi-value">${fmt(loanPrincipal)}</div></div>` : ''}
      ${ownerDraw ? `<div class="kpi-card" style="min-width:160px;border-top:3px solid var(--mist)">
        <div class="kpi-label">Owner Draws</div><div class="kpi-value">${fmt(ownerDraw)}</div></div>` : ''}
    </div>

    ${capital ? `
      <div class="ledger-wrap" style="margin-bottom:20px">
        <div class="ledger-header"><h3>🔨 Capital spending — for the depreciation schedule</h3></div>
        <div style="padding:0 16px 14px;font-size:0.75rem;color:var(--ink-soft)">
          ${fmt(capital)} bought something lasting rather than being consumed, so it is
          <strong>not</strong> in the expense total above and must not be deducted in full this year.
          It belongs on the depreciation schedule — though §179 or bonus depreciation may still put
          most or all of it in this year, which is your accountant's call and their election to make.
          <div style="margin-top:8px">
            <table style="width:100%;font-size:0.73rem">
              <thead><tr style="color:var(--mist)"><th style="text-align:left">Date</th>
                <th style="text-align:left">Paid to</th><th style="text-align:left">What for</th>
                <th style="text-align:right">Amount</th></tr></thead>
              <tbody>
                ${allTx.filter(t => isCapitalCat(t.category) && t.type === 'out')
                       .sort((a,b) => String(a.date).localeCompare(String(b.date)))
                       .map(t => `<tr>
                         <td>${escHtml(String(t.date || ''))}</td>
                         <td>${escHtml(String(t.vendor || ''))}</td>
                         <td>${escHtml(String(t.desc || ''))}</td>
                         <td style="text-align:right" class="amount-out">${fmt(t.amount)}</td>
                       </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>` : ''}

    ${loanPrincipal || ownerDraw || ownerIn ? `
      <div class="ledger-wrap" style="margin-bottom:20px">
        <div class="ledger-header"><h3>🏦 Moved, but not revenue or an expense</h3></div>
        <div style="padding:0 16px 14px;font-size:0.75rem;color:var(--ink-soft)">
          ${loanPrincipal ? `<div style="margin-bottom:6px">
            <strong>Loan repayments ${fmt(loanPrincipal)}</strong> — pays down what is owed rather than
            buying anything, so it is not in the expense total above. The <strong>interest</strong> is
            deductible, but it is already <em>inside</em> these payments — do not enter it again here,
            or the same money leaves the bank twice. It comes off the lender's year-end statement on
            the return.${totals['Interest']
              ? ` (${fmt(totals['Interest'])} is recorded under Interest, which should be interest
                 billed on its own line — a card or overdraft charge — not part of a repayment above.)`
              : ''}
          </div>` : ''}
          ${ownerDraw ? `<div>
            <strong>Owner draws ${fmt(ownerDraw)}</strong> — never an expense, and not deductible: the
            profit is taxed whether it is drawn or left in. Here so the books tie to the bank, not
            because the return wants it.
          </div>` : ''}
          ${ownerIn ? `<div style="margin-top:6px">
            <strong>Owner contributions ${fmt(ownerIn)}</strong> — money put in, not earned. Not revenue
            and not income, so it sits outside both totals above.
          </div>` : ''}
        </div>
      </div>` : ''}

    <div class="ledger-wrap" style="margin-bottom:20px">
      <div class="ledger-header"><h3>🧾 Tax Breakdown (for accountant)</h3></div>
      <table>
        <thead><tr><th>Tax Type</th><th>Annual Total</th></tr></thead>
        <tbody>
          <tr><td><span class="badge">Payroll Tax</span></td><td class="amount-out">${fmt(payrollTax)}</td></tr>
          ${(() => {
            const coll = salesTaxCollected(yr);
            if (!coll) return '';
            return `
              <tr><td><span class="badge">Sales Tax collected</span>
                <div style="font-size:0.68rem;color:var(--mist);margin-top:2px">
                  What customers were charged. This sits inside the 1099-K gross figures,
                  so it is the number that reconciles the forms to revenue — revenue itself
                  excludes it.${coll.derived > 0.5 ? ` Includes ${fmt(coll.derived)} derived
                  from taxable sales on channels where the tax is not keyed in.` : ''}
                  Cash is excluded from this figure. The filed New York returns are the
                  authority.</div></td>
                <td class="amount-in">${fmt(coll.total)}</td></tr>`;
          })()}
          <tr><td><span class="badge">Sales Tax remitted</span>${
            salesTaxIsPassthrough(allTx)
              ? `<div style="font-size:0.68rem;color:var(--mist);margin-top:2px">
                   Paid to New York — a pass-through, already excluded from the category
                   totals below. Do not deduct it again. It trails what was collected by a
                   quarter: June to August is remitted in September.</div>`
              : `<div style="font-size:0.68rem;color:var(--mist);margin-top:2px">
                   Booked as an expense this year, and inside the Taxes total below.</div>`
            }</td><td class="amount-out">${fmt(salesTax)}</td></tr>
          <tr><td><span class="badge">Property Tax</span></td><td class="amount-out">${fmt(propertyTax)}</td></tr>
        </tbody>
      </table>
    </div>

    <div class="ledger-wrap">
      <div class="ledger-header">
        <h3>📊 ${yr} Category Totals</h3>
        <button class="btn btn-outline btn-xs" onclick="exportTaxCSV(${yr})">⬇ Export CSV</button>
      </div>
      <table>
        <thead><tr><th>Category</th><th>Annual Total</th><th>% of Revenue</th><th>Monthly Avg</th></tr></thead>
        <tbody>
          ${CATEGORIES.filter(c => c !== 'Payroll1' && totals[c] > 0).map(c => {
            const pct = revenue > 0 ? (totals[c]/revenue*100).toFixed(1) : '—';
            const avg = totals[c] / 12;
            // Capital is listed here as well as in its own block above, because
            // someone looking for where the money went should find it either
            // way. It carries the label so the column cannot be added up into
            // an expense figure that deducts an asset in one year.
            return `<tr>
              <td><span class="badge">${c}</span>${nonExpenseNote(c)
                ? ` <span style="font-size:0.65rem;color:var(--mist)">${nonExpenseNote(c)}</span>` : ''}</td>
              <td class="${c==='Revenue'?'amount-in':'amount-out'}">${fmt(totals[c])}</td>
              <td>${pct}%</td>
              <td>${fmt(avg)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;
}

function exportTaxCSV(yr) {
  const allTx = getYearTx(yr);
  const totals = categoryTotalsFor(yr);
  const payrollTax = allTx.filter(isPayrollTax).reduce((s,t) => s + t.amount, 0);
  const salesTax   = allTx.filter(isSalesTax).reduce((s,t) => s + t.amount, 0);
  const propertyTax= allTx.filter(isPropertyTax).reduce((s,t) => s + t.amount, 0);
  const rev = totals['Revenue'] || 0;

  let csv = 'Section,Item,Annual Total,% of Revenue,Monthly Avg\n';
  csv += `Tax Breakdown,Payroll Tax,${payrollTax.toFixed(2)},,\n`;
  csv += `Tax Breakdown,Sales Tax,${salesTax.toFixed(2)},,\n`;
  csv += `Tax Breakdown,Property Tax,${propertyTax.toFixed(2)},,\n`;
  // Capital under its own heading, so a column of "Category Totals" cannot be
  // summed into an expense figure that deducts an asset in one year.
  CATEGORIES.filter(c => c !== 'Payroll1' && totals[c] > 0 &&
                        !isNonExpenseCat(c) && !isNonRevenueInCat(c)).forEach(c => {
    const pct = rev > 0 ? (totals[c]/rev*100).toFixed(1) : '0';
    csv += `Category Totals,"${c}",${totals[c].toFixed(2)},${pct}%,${(totals[c]/12).toFixed(2)}\n`;
  });
  allTx.filter(t => isCapitalCat(t.category) && t.type === 'out')
       .sort((a,b) => String(a.date).localeCompare(String(b.date)))
       .forEach(t => {
         const what = [t.vendor, t.desc].filter(Boolean).join(' — ').replace(/"/g, '""');
         csv += `Capital - depreciate not expense,"${t.date} ${what}",${Number(t.amount).toFixed(2)},,\n`;
       });
  // Loan principal and draws under their own headings for the same reason: a
  // column labelled "Category Totals" gets summed, and neither is deductible.
  LOAN_PRINCIPAL_CATEGORIES.concat(OWNER_DRAW_CATEGORIES)
    .concat(NON_REVENUE_IN_CATEGORIES).forEach(c => {
    if (!totals[c]) return;
    csv += `Not revenue or an expense,"${c}",${totals[c].toFixed(2)},,\n`;
  });
  const blob = new Blob([csv], {type:'text/csv'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `bloom-books-tax-${yr}.csv`;
  a.click();
  notify('Tax summary exported');
}

// ============================================================
// HOLIDAY REVENUE PANEL
// ============================================================
const HOLIDAYS = [
  { key: 'valentines', label: "Valentine's Day 💕", month: 1 },
  { key: 'mothers',    label: "Mother's Day 🌸",    month: 4 },
  { key: 'christmas',  label: "Christmas 🎄",       month: 11 },
  { key: 'thanksgiving', label: "Thanksgiving 🍂",  month: 10 },
  { key: 'easter',     label: "Easter 🐣",          month: 3 },
  { key: 'other',      label: "Other Holiday",      month: -1 },
];


// ============================================================
// WHAT A HOLIDAY COST
// ============================================================
// The revenue side of a holiday has been tracked for a while. The cost side
// needs two different sources, and showing both is the point rather than a
// hedge: invoices say WHAT was bought, bank payments say how much actually
// went out. Where they disagree, the invoices are incomplete -- which is the
// normal state for a holiday whose paperwork went astray, and worth seeing
// plainly instead of reading a low cost as a good margin.
//
// The buying window is adjustable rather than fixed. Pre-books are placed well
// before a holiday and are not always invoiced then, so no single number is
// right; the payments show the buy ramping from roughly three weeks out.

function hcWindow(year, month) {
  if (typeof ctHolidayDayIso !== 'function') return null;
  const to = typeof ctHolidayBuyEnd === 'function'
    ? ctHolidayBuyEnd(year, month) : ctHolidayDayIso(year, month);
  const from = ctHolidayBuyStart(year, month);
  const key = `${year}-${month}`;
  return to && from ? {
    from, to,
    set: !!((appData.holidayBuy || {})[key]),
    endSet: !!((appData.holidayBuyEnd || {})[key])
  } : null;
}

// Invoices dated into the window, and what they were for.
function hcInvoiceCost(year, month) {
  const w = hcWindow(year, month);
  if (!w || typeof ctData === 'undefined' || !ctData.invoices) return null;
  const eff = i => (i.deliveryDate || i.date || '');
  const key = `${year}-${month}`;
  // An invoice pinned to a holiday counts there whatever its date, and counts
  // nowhere else -- so moving the Christmas stock out of Thanksgiving puts it
  // into Christmas rather than losing it.
  const forcedOf = i => (typeof ctInvoiceHoliday === 'function' ? ctInvoiceHoliday(i.id) : '');
  const hit = ctData.invoices.filter(i => {
    const forced = forcedOf(i);
    if (forced) return forced === key;
    return eff(i) >= w.from && eff(i) <= w.to;
  });
  // Grouped BOTH ways on purpose. Paid-by-supplier has always been shown, so a
  // supplier that was invoiced but not yet paid appeared nowhere: absent from
  // the paid list because no money had gone out, and invisible in the invoiced
  // list because that one groups by category. Perri's $2,044.76 of Thanksgiving
  // stock sat inside "Flowers" with nothing naming it.
  const byCat = {}, bySupplier = {}, items = [];
  let total = 0;
  hit.forEach(inv => {
    total += inv.total || 0;
    // From the invoice total, not the lines, so this column adds up to the
    // Invoiced figure on the row above it.
    const sup = inv.supplier || 'Unknown';
    bySupplier[sup] = (bySupplier[sup] || 0) + (inv.total || 0);
    (inv.items || []).forEach(it => {
      const line = typeof ctLineTotal === 'function' ? ctLineTotal(it)
                 : (it.total != null ? it.total : (it.qty || 0) * (it.unitPrice || 0));
      const cat = typeof ctCategoryNow === 'function'
        ? ctCategoryNow(it.category || 'Other') : (it.category || 'Other');
      byCat[cat] = (byCat[cat] || 0) + line;
      items.push({ name: it.name, qty: it.qty, uom: it.uom,
                   unit: typeof ctEffectiveUnit === 'function' ? ctEffectiveUnit(it) : it.unitPrice,
                   total: line, supplier: inv.supplier, date: eff(inv), invId: inv.id });
    });
  });
  items.sort((a, b) => b.total - a.total);
  const list = hit.map(i => ({ id: i.id, date: eff(i), supplier: i.supplier || 'Unknown',
                               total: i.total || 0, forced: forcedOf(i) }))
                  .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { total, byCat, bySupplier, items, list, invoices: hit.length, window: w };
}

// What actually left the bank in the same window. Independent of any invoice,
// so it still answers for a holiday whose paperwork was never captured.
function hcPaidInWindow(year, month) {
  const w = hcWindow(year, month);
  if (!w) return null;
  let total = 0, n = 0;
  const by = {};
  Object.keys((appData.transactions) || {}).forEach(k => {
    (appData.transactions[k] || []).forEach(t => {
      if (t._vault || t.type !== 'out' || !t.date) return;
      if (t.category !== 'Supplies & Materials - COGS') return;
      if (t.date < w.from || t.date > w.to) return;
      total += t.amount; n++;
      const v = (t.vendor || t.desc || '?').slice(0, 30);
      by[v] = (by[v] || 0) + t.amount;
    });
  });
  return { total, count: n, by, window: w };
}

let hcOpen = null;
// What was actually bought, counted in stems and grouped by flower -- with
// roses broken out by colour, which is the way a florist thinks about a
// Valentine's or Mother's Day buy.
//
// Only flowers and greens are counted. Plants, containers, ribbon and hard
// goods are real money but are not stems, and folding them in would make the
// column meaningless; they are reported as one line underneath instead.
// cost-tracker.js loads AFTER this file, so cross-file calls are guarded here
// the same way ctLineTotal and ctEffectiveUnit already are. Renders nothing when
// the cost tracker is absent, which is the honest outcome -- there would be no
// invoice to open.
function hcArg(v) {
  return (typeof ctJsArg === 'function') ? ctJsArg(v)
       : String(v == null ? '' : v).replace(/['"\<>&]/g, '');
}

function hcOpenBtn(invId, title) {
  return (typeof ctOpenLineBtn === 'function') ? ctOpenLineBtn(invId, title) : '';
}

function hcQtyByType(year, month) {
  const w = hcWindow(year, month);
  if (!w || typeof ctData === 'undefined' || !ctData.invoices) return null;
  const eff = i => (i.deliveryDate || i.date || '');
  const map = ctRoseColorMap();
  const types = {};
  const unresolved = [];
  let otherCost = 0, byBunch = 0;

  ctData.invoices.filter(i => eff(i) >= w.from && eff(i) <= w.to).forEach(inv => {
    (inv.items || []).forEach(it => {
      const cost = ctLineTotal(it);
      const cat = it.category || '';
      if (cat !== 'Flowers' && cat !== 'Greens') { otherCost += cost; return; }
      // Same resolution the counting screen uses, or the two disagree about
      // which family a blank-family line belongs to.
      const fam = (typeof ctItemFamily === 'function' ? ctItemFamily(it) : '') ||
                  it.family || it.name;
      const { stems, bunches } = ctLineStems(it);
      const t = types[fam] || (types[fam] =
        { type: fam, stems: 0, bunches: 0, cost: 0, stemCost: 0, colors: {} });
      t.stems += stems; t.bunches += bunches; t.cost += cost;
      // Cost per stem must divide only the cost of the lines whose stems are
      // actually known. Dividing the WHOLE cost by the PART of it that resolved
      // reported roses at $3.77 a stem against a real figure near $2 -- the
      // unresolved lines brought cost with them and no stems to carry it.
      if (stems) t.stemCost += cost;
      // A family sold by the bunch is settled, not unresolved. Leaving greens in
      // the unresolved pile buried the handful of lines that genuinely were
      // missing a count under 259 bunches of ruscus and gyp.
      const { byDesign } = ctLineStems(it);
      if (bunches && byDesign) byBunch += bunches;
      else if (bunches) {
        unresolved.push({ name: it.name, qty: it.qty, uom: it.uom, per: it.stemsPerBu || null,
                          bunches, cost, type: fam, family: it.family || fam,
                          supplier: inv.supplier, date: eff(inv), invId: inv.id });
      }
      if (/rose/i.test(fam)) {
        // One reading of a line's colour for every screen, owner's corrections
        // included: colour-buying.js.
        const c = (typeof ctFlowerColour === 'function' ? ctFlowerColour(it, map).colour : ctRoseColor(it.name, map)) || 'Colour not recorded';
        const b = t.colors[c] || (t.colors[c] =
          { color: c, stems: 0, bunches: 0, cost: 0, stemCost: 0, names: {} });
        b.stems += stems; b.bunches += bunches; b.cost += cost;
        if (stems) b.stemCost += cost;
        if (c === 'Colour not recorded') b.names[ctRoseVariety(it.name) || it.name] = 1;
      }
    });
  });

  const rows = Object.keys(types).map(k => {
    const t = types[k];
    t.colors = Object.keys(t.colors).map(c => t.colors[c]).sort((a, b) => b.cost - a.cost);
    t.colors.forEach(c => { c.names = Object.keys(c.names); });
    return t;
  }).sort((a, b) => b.cost - a.cost);

  unresolved.sort((a, b) => b.cost - a.cost);
  return {
    rows, otherCost, unresolved, byBunch, window: w,
    stems: rows.reduce((n, r) => n + r.stems, 0),
    bunches: rows.reduce((n, r) => n + r.bunches, 0),
    cost: rows.reduce((n, r) => n + r.cost, 0),
    stemCost: rows.reduce((n, r) => n + r.stemCost, 0),
  };
}

// Year over year for one holiday. The question actually asked in January is
// "what did we buy last Valentine's, and what did it cost" -- which needs the
// same holiday across years side by side, not one year alone.
//
// Only years with invoices in the window appear. A year with none is omitted
// rather than shown as zero: zero would read as "we bought nothing", when the
// truth is that nobody uploaded the paperwork.
function hcCompareByType(month) {
  const years = ((typeof appData !== 'undefined' && appData.years) || []).slice().sort();
  const per = {}, have = [];
  years.forEach(y => {
    const q = hcQtyByType(y, month);
    if (!q || !q.rows.length) return;
    have.push(y);
    per[y] = q;
  });
  if (!have.length) return null;

  const rows = {};
  have.forEach(y => {
    per[y].rows.forEach(r => {
      const t = rows[r.type] || (rows[r.type] = { type: r.type, per: {}, colors: {} });
      t.per[y] = { stems: r.stems, bunches: r.bunches, cost: r.cost, stemCost: r.stemCost };
      r.colors.forEach(c => {
        const cc = t.colors[c.color] || (t.colors[c.color] = { color: c.color, per: {} });
        cc.per[y] = { stems: c.stems, bunches: c.bunches, cost: c.cost, stemCost: c.stemCost };
      });
    });
  });
  const latest = have[have.length - 1];
  const cost = (o, y) => ((o.per[y] || {}).cost || 0);
  const list = Object.keys(rows).map(k => {
    const t = rows[k];
    t.colors = Object.keys(t.colors).map(c => t.colors[c])
      .sort((a, b) => cost(b, latest) - cost(a, latest));
    return t;
  }).sort((a, b) => cost(b, latest) - cost(a, latest));

  const totals = {};
  have.forEach(y => {
    totals[y] = { stems: per[y].stems, bunches: per[y].bunches,
                  cost: per[y].cost, stemCost: per[y].stemCost };
  });
  return { years: have, rows: list, totals, latest };
}

function hcHolidayLabel(month) {
  const h = HOLIDAYS.filter(x => x.month === month)[0];
  return h ? h.label.replace(/[^\x20-\x7E]/g, '').trim() : 'Holiday';
}

// One flat row per type and per colour, per year -- the shape a spreadsheet
// wants. Every text field is quoted, so a flower name containing a comma
// cannot shift every column to its right.
function hcExportQty(month) {
  const cmp = hcCompareByType(month);
  if (!cmp) { notify('No invoices in that buying window yet'); return; }
  const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const label = hcHolidayLabel(month);
  let csv = 'Holiday,Year,Buying window,Type,Colour,Stems,Bunches with no stem count,Cost,Cost per stem\n';
  cmp.years.forEach(y => {
    const w = hcWindow(y, month) || {};
    const win = (w.from || '') + ' to ' + (w.to || '');
    const line = (type, colour, d) => {
      if (!d) return;
      csv += [q(label), y, q(win), q(type), q(colour), d.stems, d.bunches,
              d.cost.toFixed(2), d.stems ? (d.stemCost / d.stems).toFixed(4) : ''].join(',') + '\n';
    };
    cmp.rows.forEach(r => {
      line(r.type, '', r.per[y]);
      r.colors.forEach(c => line(r.type, c.color, c.per[y]));
    });
    line('TOTAL', '', cmp.totals[y]);
  });
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `bloom-books-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-buying.csv`;
  a.click();
  notify('Holiday buying exported');
}

// What was bought, by type -- ONE table, where there were two.
//
// There used to be "How many flowers, by type" for the open year, and then the
// same breakdown again across years underneath it. Nearly the same table
// twice: reading either one meant reading the other to find out whether a
// number was high or low, which is the only question anybody asks of it. They
// are merged here -- a row per type, with its colours under it, a stems and a
// cost column for every year that has invoices, the change between the two
// most recent, and the open year's cost per stem.
//
// Cost per stem is the one figure the year-over-year table never carried, and
// the whole reason the single-year one existed. It stays single-year on
// purpose: a per-stem price is what you check a quote against today, and a
// column of them per year would push the table past readable for a figure
// nobody compares that way.
function hcBoughtHtml(year, month) {
  const cmp = hcCompareByType(month);
  if (!cmp || !cmp.years.length) return '';
  const q = hcQtyByType(year, month);          // the open year, for per-stem and the loose ends
  const num = n => (n || 0).toLocaleString('en-US');
  const ys = cmp.years;
  const a = ys[ys.length - 2], b = ys[ys.length - 1];

  // Per stem, and the "colour not recorded" variety names, both belong to the
  // OPEN year only, so they are looked up by type (and type+colour) rather
  // than carried through the year-over-year shape, which has no room for them.
  const SEP = '\u0000';
  const perStem = {}, names = {};
  if (q) q.rows.forEach(r => {
    if (r.stems) perStem[r.type] = r.stemCost / r.stems;
    if (r.stems && r.bunches) perStem[r.type + '~mixed'] = 1;
    r.colors.forEach(c => {
      const k = r.type + SEP + c.color;
      if (c.stems) perStem[k] = c.stemCost / c.stems;
      if (c.stems && c.bunches) perStem[k + '~mixed'] = 1;
      if (c.names && c.names.length) names[k] = c.names;
    });
  });

  // Change is shown only between the two most recent years, and only where both
  // carry a figure. A percentage against a year with no invoices would measure
  // the paperwork, not the buying.
  const change = (pa, pb, key) => {
    if (ys.length < 2 || !pa || !pb || !pa[key] || !pb[key]) return '<span style="color:var(--mist)">&mdash;</span>';
    const pct = (pb[key] - pa[key]) / pa[key] * 100;
    if (Math.abs(pct) < 0.5) return '<span style="color:var(--mist)">level</span>';
    return `<span style="color:${pct > 0 ? 'var(--red)' : 'var(--green)'}">${pct > 0 ? '+' : ''}${pct.toFixed(0)}%</span>`;
  };
  const cell = d => d
    ? `${d.stems ? num(d.stems) : '&mdash;'}${d.bunches ? ` <span style="color:var(--mist)">+${num(d.bunches)} bu</span>` : ''}`
    : '<span style="color:var(--mist)">&mdash;</span>';
  const stemCell = key => perStem[key]
    ? '$' + perStem[key].toFixed(2) + (perStem[key + '~mixed'] ? '<span style="color:var(--mist)">*</span>' : '')
    : '<span style="color:var(--mist)">&mdash;</span>';

  // A variety no invoice ever names a colour for is asked about rather than
  // filed under the nearest guess. Answering once teaches it for good.
  const label = (text, key) => {
    const n = names[key];
    if (!n || !n.length) return escHtml(text);
    return escHtml(text) + ' &mdash; ' + n.slice(0, 6).map(v =>
      `<a href="#" onclick="ctSetRoseColor('${hcArg(v)}');return false"
          style="color:var(--link)" title="Tell BloomBooks what colour this is">${escHtml(v)}</a>`).join(', ');
  };

  const row = (text, per, key, indent) => `
    <tr${indent ? ' style="color:var(--mist)"' : ''}>
      <td style="padding-left:${indent ? 18 : 0}px">${label(text, key)}</td>
      ${ys.map(y => `<td style="text-align:right">${cell(per[y])}</td>`).join('')}
      <td style="text-align:right">${change(per[a], per[b], 'stems')}</td>
      ${ys.map(y => `<td style="text-align:right">${per[y] ? fmt(per[y].cost) : '&mdash;'}</td>`).join('')}
      <td style="text-align:right">${change(per[a], per[b], 'cost')}</td>
      <td style="text-align:right">${stemCell(key)}</td>
    </tr>`;

  const mixed = q && q.stems && q.bunches;
  return `
    <div class="hc-bought" style="margin-top:4px">
      <div style="display:flex;align-items:baseline;gap:12px;flex-wrap:wrap">
        <strong style="font-size:0.8rem">What was bought, by type</strong>
        <span style="font-size:0.7rem;color:var(--mist)">
          ${ys.length > 1
            ? 'every year with invoices, newest change shown'
            : 'one year with invoices so far'} &middot; per stem is ${year}</span>
        <span style="margin-left:auto;display:flex;gap:8px">
          <button class="btn btn-outline btn-sm no-print" onclick="hcExportQty(${month})">Export CSV</button>
          <button class="btn btn-outline btn-sm no-print" onclick="window.print()">Print</button>
        </span>
      </div>
      <div class="staging-table-wrap" style="margin-top:6px">
        <table style="width:100%;font-size:0.74rem">
          <thead>
            <tr style="color:var(--mist)">
              <th style="text-align:left" rowspan="2">Type</th>
              <th colspan="${ys.length + 1}" style="text-align:center">Stems</th>
              <th colspan="${ys.length + 1}" style="text-align:center">Cost</th>
              <th rowspan="2" style="text-align:right">Per stem<br><span style="font-weight:400">${year}</span></th>
            </tr>
            <tr style="color:var(--mist)">
              ${ys.map(y => `<th style="text-align:right">${y}</th>`).join('')}
              <th style="text-align:right">chg</th>
              ${ys.map(y => `<th style="text-align:right">${y}</th>`).join('')}
              <th style="text-align:right">chg</th>
            </tr>
          </thead>
          <tbody>
            ${cmp.rows.map(r => row(r.type, r.per, r.type, false) +
                r.colors.map(c => row(c.color, c.per, r.type + SEP + c.color, true)).join('')).join('')}
            <tr style="font-weight:600;border-top:1px solid var(--border)">
              <td>Total</td>
              ${ys.map(y => `<td style="text-align:right">${cell(cmp.totals[y])}</td>`).join('')}
              <td style="text-align:right">${change(cmp.totals[a], cmp.totals[b], 'stems')}</td>
              ${ys.map(y => `<td style="text-align:right">${fmt(cmp.totals[y].cost)}</td>`).join('')}
              <td style="text-align:right">${change(cmp.totals[a], cmp.totals[b], 'cost')}</td>
              <td style="text-align:right">${q && q.stems ? '$' + (q.stemCost / q.stems).toFixed(2) : '&mdash;'}</td>
            </tr>
          </tbody>
        </table>
      </div>
      ${mixed ? `
        <div style="font-size:0.7rem;color:var(--mist);margin-top:6px">
          * Cost per stem covers only the lines whose stem count is known.
          ${num(q.unresolved.reduce((n, u) => n + u.bunches, 0))} units below have none on file,
          so they carry cost but no stems and are left out of that figure rather than skewing it.${
            q.byBunch ? ` A further ${num(q.byBunch)} bunches are families you count by the
            bunch, which are settled rather than missing.` : ''}
        </div>
        <details style="margin-top:6px">
          <summary style="font-size:0.72rem;color:var(--link);cursor:pointer">
            Show the ${q.unresolved.length} line${q.unresolved.length === 1 ? '' : 's'}
            with no stem count</summary>
          <div style="max-height:220px;overflow:auto;margin-top:4px">
            <table style="width:100%;font-size:0.72rem">
              <thead><tr style="color:var(--mist)">
                <th style="text-align:left">Item</th><th style="text-align:right">Qty</th>
                <th style="text-align:left">Unit</th><th style="text-align:right">Counted as</th>
                <th style="text-align:right">Cost</th><th style="text-align:left">Date</th>
                <th></th><th></th>
              </tr></thead>
              <tbody>
                ${q.unresolved.map(u => `
                  <tr><td>${escHtml(String(u.name).slice(0, 40))}</td>
                      <td style="text-align:right">${u.qty}</td>
                      <td>${escHtml(u.uom || '')}${u.per ? ' &times;' + u.per : ''}</td>
                      <td style="text-align:right">${num(u.bunches)} bu</td>
                      <td style="text-align:right">${fmt(u.cost)}</td>
                      <td>${escHtml(u.date || '')}</td>
                      <td style="text-align:right">${hcOpenBtn(u.invId, 'Fix the unit or the stem count on this line')}</td>
                      <td>${u.family ? `<a href="#" style="color:var(--link);font-size:0.68rem"
                            onclick="ctSetByTheBunch('${hcArg(u.family)}', true);return false"
                            title="Stop asking for a stem count on ${escHtml(u.family)}">sold by the bunch</a>` : ''}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
          <div style="font-size:0.7rem;color:var(--mist);margin-top:4px">
            If the quantity here is really a stem count, the unit on that line is wrong &mdash;
            fix it on the invoice and these fold into the stem totals. If nobody counts
            stems of it at all, say so once and the whole family stops asking.
          </div>
        </details>` : ''}
      ${q && q.otherCost > 0.005 ? `<div style="font-size:0.7rem;color:var(--mist);margin-top:4px">
        Plus ${fmt(q.otherCost)} of plants, containers and supplies, which are not stems
        and are not counted above.</div>` : ''}
    </div>`;
}

function hcToggle(key) { hcOpen = (hcOpen === key ? null : key); renderHolidayPanel(); }

function hcCostHtml() {
  const years = appData.years.slice().sort((a, b) => b - a);
  const rows = [];
  years.forEach(yr => {
    HOLIDAYS.forEach(h => {
      if (h.month === -1) return;
      const w = hcWindow(yr, h.month);
      if (!w) return;
      const paid = hcPaidInWindow(yr, h.month);
      const inv = hcInvoiceCost(yr, h.month);
      if (!paid.count && (!inv || !inv.invoices)) return;
      const key = `${yr}-${h.month}`;
      const rev = (appData.holidays || {})[key] || 0;
      rows.push({ yr, h, key, w, paid, inv, rev });
    });
  });
  if (!rows.length) return '';

  return `
    <div class="ledger-wrap" style="margin-top:18px">
      <div class="ledger-header" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <h3 style="margin:0">What the holiday cost</h3>
        <span style="font-size:0.7rem;color:var(--mist)">
          Invoices say what was bought; payments say what left the bank. A gap between
          them means the invoices for that holiday are incomplete, not that it was cheap.
          Set when the buying actually started for each one — it is never the same date twice.
        </span>
      </div>
      <div class="staging-table-wrap">
        <table>
          <thead><tr>
            <th>Holiday</th><th style="text-align:right">Revenue</th>
            <th style="text-align:right">Invoiced</th><th style="text-align:right">Paid out</th>
            <th style="text-align:right">Cost of revenue</th><th></th>
          </tr></thead>
          <tbody>
            ${rows.map(r => {
              const invTot = r.inv ? r.inv.total : 0;
              const pct = r.rev ? (r.paid.total / r.rev * 100) : 0;
              const gap = r.paid.total - invTot;
              return `
              <tr class="clickable-row" onclick="hcToggle('${r.key}')" style="cursor:pointer">
                <td><strong>${escHtml(r.h.label)} ${r.yr}</strong>
                  <div style="font-size:0.68rem;color:var(--mist)" onclick="event.stopPropagation()">
                    buying from
                    <input type="date" value="${escHtml(r.w.from)}" max="${escHtml(r.w.to)}"
                           onchange="ctSetHolidayBuyStart(${r.yr}, ${r.h.month}, this.value)"
                           style="font-size:0.66rem;padding:0 2px"
                           title="When the flowers for this holiday actually started arriving">
                    to
                    <input type="date" value="${escHtml(r.w.to)}" min="${escHtml(r.w.from)}"
                           onchange="ctSetHolidayBuyEnd(${r.yr}, ${r.h.month}, this.value)"
                           style="font-size:0.66rem;padding:0 2px"
                           title="When the buying for this holiday stopped">
                    ${r.w.set || r.w.endSet ? '' : '<span style="opacity:.7">(default)</span>'}
                  </div></td>
                <td style="text-align:right">${r.rev ? fmt(r.rev) : '—'}</td>
                <td style="text-align:right">${invTot ? fmt(invTot) : '—'}
                  <div style="font-size:0.68rem;color:${gap > 1 ? 'var(--red)' : 'var(--mist)'}">
                    ${gap > 1
                      ? fmt(gap) + ' not invoiced'
                      : (r.inv ? r.inv.invoices : 0) + ' invoice' + (r.inv && r.inv.invoices === 1 ? '' : 's')}
                  </div></td>
                <td style="text-align:right" class="amount-out">${fmt(r.paid.total)}
                  <div style="font-size:0.68rem;color:var(--mist)">${r.paid.count} payments</div></td>
                <td style="text-align:right">${r.rev ? pct.toFixed(0) + '%' : '—'}</td>
                <td style="text-align:right;font-size:0.75rem;color:var(--link)">
                  ${hcOpen === r.key ? 'hide' : 'detail'}</td>
              </tr>
              ${hcOpen === r.key ? `
                <tr class="hc-detail"><td colspan="6" style="background:var(--paper);padding:12px 16px">
                  ${gap > 1 ? `<div style="font-size:0.75rem;color:var(--red);margin-bottom:8px">
                    ${fmt(gap)} was paid out with no invoice behind it in this window —
                    the detail below is only the part that was captured.</div>` : ''}
                  <div style="display:flex;gap:24px;flex-wrap:wrap">
                    <div style="min-width:230px">
                      <strong style="font-size:0.75rem">Paid, by supplier</strong>
                      <table style="width:100%;font-size:0.74rem;margin-top:4px">
                        ${Object.keys(r.paid.by).sort((a,b)=>r.paid.by[b]-r.paid.by[a]).map(v => `
                          <tr><td>${escHtml(v)}</td>
                              <td style="text-align:right">${fmt(r.paid.by[v])}</td></tr>`).join('')}
                      </table>
                    </div>
                    ${r.inv && r.inv.invoices ? `
                    <div style="min-width:230px">
                      <strong style="font-size:0.75rem">Invoiced, by supplier</strong>
                      <table style="width:100%;font-size:0.74rem;margin-top:4px">
                        ${Object.keys(r.inv.bySupplier).sort((a,b)=>r.inv.bySupplier[b]-r.inv.bySupplier[a]).map(v => `
                          <tr><td>${escHtml(v)}</td>
                              <td style="text-align:right">${fmt(r.inv.bySupplier[v])}</td></tr>`).join('')}
                      </table>
                    </div>` : ''}
                    ${r.inv && r.inv.items.length ? `
                    <div style="min-width:200px">
                      <strong style="font-size:0.75rem">Invoiced, by category</strong>
                      <table style="width:100%;font-size:0.74rem;margin-top:4px">
                        ${Object.keys(r.inv.byCat).sort((a,b)=>r.inv.byCat[b]-r.inv.byCat[a]).map(c => `
                          <tr><td>${escHtml(c)}</td>
                              <td style="text-align:right">${fmt(r.inv.byCat[c])}</td></tr>`).join('')}
                      </table>
                    </div>` : ''}
                  </div>
                  ${hcBoughtHtml(r.yr, r.h.month)}

                  ${r.inv && r.inv.items.length ? `
                    <details style="margin-top:12px">
                      <summary style="font-size:0.75rem;color:var(--link);cursor:pointer;font-weight:600">
                        Every line, as invoiced &mdash; ${r.inv.items.length} of them</summary>
                      <div style="font-size:0.7rem;color:var(--mist);margin:4px 0">
                        The table above is this list added up. Open it when a figure there
                        looks wrong and you want the line behind it.</div>
                      <div style="max-height:280px;overflow:auto;margin-top:4px">
                        <table style="width:100%;font-size:0.74rem">
                          <thead><tr style="color:var(--mist)">
                            <th style="text-align:left">Item</th><th style="text-align:right">Qty</th>
                            <th style="text-align:right">Unit</th><th style="text-align:right">Total</th>
                            <th style="text-align:left">Supplier</th><th style="text-align:left">Date</th>
                            <th></th>
                          </tr></thead>
                          <tbody>
                            ${r.inv.items.map(it => `
                              <tr><td>${escHtml(String(it.name).slice(0, 38))}</td>
                                  <td style="text-align:right">${it.qty} ${escHtml(it.uom || '')}</td>
                                  <td style="text-align:right">${fmt(it.unit || 0)}</td>
                                  <td style="text-align:right">${fmt(it.total)}</td>
                                  <td>${escHtml(String(it.supplier || '').slice(0, 20))}</td>
                                  <td>${escHtml(it.date)}</td>
                                  <td style="text-align:right">${hcOpenBtn(it.invId)}</td></tr>`).join('')}
                          </tbody>
                        </table>
                      </div>
                    </details>`
                  : `<div style="font-size:0.75rem;color:var(--mist);margin-top:10px">
                       No invoices captured in this window, so there is no line-item detail &mdash;
                       only what left the bank.</div>`}

                  ${r.inv && r.inv.list.length ? `
                    <details style="margin-top:8px">
                      <summary style="font-size:0.75rem;color:var(--link);cursor:pointer">
                        Which holiday each invoice counts toward &mdash;
                        ${r.inv.list.length} invoice${r.inv.list.length === 1 ? '' : 's'}</summary>
                      <div style="font-size:0.7rem;color:var(--mist);margin:4px 0">
                        Dates cannot tell Christmas stock from Thanksgiving stock when both are
                        bought in the same week. Pin an invoice and it counts there whatever its
                        date. Nothing here needs touching unless a figure above looks misfiled.</div>
                      <table style="width:100%;font-size:0.74rem">
                        ${r.inv.list.map(iv => `
                          <tr>
                            <td style="white-space:nowrap">${escHtml(iv.date)}</td>
                            <td>${escHtml(String(iv.supplier).slice(0, 28))}</td>
                            <td style="text-align:right">${fmt(iv.total)}</td>
                            <td style="text-align:right;width:28px">${hcOpenBtn(iv.id, 'Open this invoice')}</td>
                            <td style="text-align:right">
                              <select onchange="ctSetInvoiceHoliday('${ctJsArg(iv.id)}', this.value)"
                                      style="font-size:0.7rem;max-width:170px">
                                <option value=""${iv.forced ? '' : ' selected'}>by date (${escHtml(r.h.label.replace(/[^A-Za-z' ]/g, '').trim())})</option>
                                ${HOLIDAYS.filter(x => x.month !== -1).map(x => {
                                  const k = `${r.yr}-${x.month}`;
                                  const lbl = x.label.replace(/[^A-Za-z' ]/g, '').trim();
                                  return `<option value="${k}"${iv.forced === k ? ' selected' : ''}>${escHtml(lbl)} ${r.yr}</option>`;
                                }).join('')}
                                <option value="none"${iv.forced === 'none' ? ' selected' : ''}>no holiday</option>
                              </select>
                            </td>
                          </tr>`).join('')}
                      </table>
                    </details>` : ''}
                </td></tr>` : ''}`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

function renderHolidayPanel() {
  const el = document.getElementById('holiday-content');
  if (!appData.holidays) appData.holidays = {};

  const rows = appData.years.map(yr => {
    const data = {};
    HOLIDAYS.forEach(h => {
      const key = `${yr}-${h.month !== -1 ? h.month : 'other'}`;
      data[h.key] = (appData.holidays[key] || 0);
    });
    return { yr, data };
  });

  el.innerHTML = `
    <p style="color:var(--mist);font-size:0.8rem;margin-bottom:16px">Enter the revenue you earned specifically from each holiday, or pull it from your day book below. The days each figure covers are shown under it. This helps you understand how dependent your business is on key dates.</p>
    ${holidaySetupHtml()}
    ${holidayRefreshHtml()}
    <div class="ledger-wrap">
      <table>
        <thead>
          <tr>
            <th>Holiday</th>
            ${appData.years.map(y => `<th>${y}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${HOLIDAYS.map(h => `
            <tr>
              <td><strong>${h.label}</strong></td>
              ${appData.years.map(yr => {
                const key = `${yr}-${h.month !== -1 ? h.month : 'other'}`;
                const val = appData.holidays[key] || 0;
                // The days the figure covers, against the figure, and editable
                // there. Easter, Mother's Day and Thanksgiving move, so this is
                // per year, not per holiday. "Other" has no window and gets none.
                const win = typeof holidayWindowCellHtml === 'function'
                  ? holidayWindowCellHtml(yr, h.month) : '';
                return `<td><input type="number" value="${val}" step="0.01" min="0"
                  style="width:90px;background:var(--border);border:1px solid var(--blue-light);border-radius:4px;padding:4px;font-family:Inter,sans-serif;font-size:0.8rem"
                  onchange="saveHoliday('${key}', this.value)">${win}</td>`;
              }).join('')}
            </tr>`).join('')}
          <tr style="font-weight:600;border-top:2px solid var(--blue-light)">
            <td>Total Holiday Revenue</td>
            ${appData.years.map(yr => {
              const total = HOLIDAYS.reduce((s,h) => {
                const key = `${yr}-${h.month !== -1 ? h.month : 'other'}`;
                return s + (appData.holidays[key] || 0);
              }, 0);
              const yearRev = MONTHS_SHORT.reduce((s,_,mi) => s + getRevenue(yr,mi), 0);
              const pct = yearRev > 0 ? (total/yearRev*100).toFixed(1) : '0';
              return `<td class="amount-in">${fmt(total)}<div style="font-size:0.7rem;color:var(--mist)">${pct}% of revenue</div></td>`;
            }).join('')}
          </tr>
        </tbody>
      </table>
    </div>
    ${hcCostHtml()}`;
}

function saveHoliday(key, val) {
  if (!appData.holidays) appData.holidays = {};
  appData.holidays[key] = parseFloat(val) || 0;
  // A figure typed by hand makes no claim about which days it covers, so the
  // window it was last refreshed from no longer describes it. Clearing the
  // record stops the cell warning about a mismatch the owner just overrode.
  if (appData.holidayTakenFrom) delete appData.holidayTakenFrom[key];
  saveData();
  // Re-render totals row without full re-render
  renderHolidayPanel();
}

// ============================================================
// TRENDS PANEL
// ============================================================
let trendsChartInst = null;
let growthChartInst = null;
let cogsChartInst = null;

function renderTrendsPanel() {
  updateYearSelects();
  renderTrendsChart();
  renderCogsChart();
  // Targets, the shape of the year and where the money goes: trends.js.
  if (typeof renderTrendsExtras === 'function') renderTrendsExtras();
}

function renderCogsChart() {
  const checkboxes = document.querySelectorAll('#panel-trends input[type=checkbox]');
  const activeYears = Array.from(checkboxes).filter(c => c.checked).map(c => parseInt(c.value)).sort();
  const yearColors = { 2023:'#8b9b8e', 2024:'#c9a84c', 2025:'#4a7c59', 2026:'#c0392b' };
  const defaultColors = ['#7a5c8a','#2980b9','#e67e22','#16a085'];
  let ci = 0;
  function getColor(y) { return yearColors[y] || defaultColors[ci++ % defaultColors.length]; }

  const datasets = activeYears.map(yr => ({
    label: String(yr),
    data: MONTHS_SHORT.map((_, mi) => {
      const rev = getRevenue(yr, mi);
      if (rev === 0) return null;
      const calc = calcMonth(yr, mi);
      return parseFloat(calc.cogsRatio.toFixed(1));
    }),
    borderColor: getColor(yr),
    backgroundColor: getColor(yr) + '33',
    fill: false,
    tension: 0.3,
    pointRadius: 4,
    borderWidth: 2,
    spanGaps: false
  }));

  if (cogsChartInst) cogsChartInst.destroy();
  const ctx = document.getElementById('cogsChart');
  if (!ctx) return;
  cogsChartInst = new Chart(ctx.getContext('2d'), {
    type: 'line',
    data: { labels: MONTHS_SHORT, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { font: { family: 'Inter' } } },
        tooltip: { callbacks: { label: ctx => ` ${ctx.dataset.label}: ${ctx.parsed.y}%` } }
      },
      scales: {
        x: { ticks: { font: { family: 'Inter' } } },
        y: {
          ticks: { font: { family: 'Inter' }, callback: v => v + '%' },
          title: { display: true, text: 'COGS % of Revenue', font: { family: 'Inter' } }
        }
      }
    }
  });
}

function renderTrendsChart() {
  const checkboxes = document.querySelectorAll('#panel-trends input[type=checkbox]');
  const activeYears = Array.from(checkboxes).filter(c => c.checked).map(c => parseInt(c.value)).sort();

  const yearColors = {
    2023: '#8b9b8e',
    2024: '#c9a84c',
    2025: '#4a7c59',
    2026: '#c0392b'
  };
  const defaultColors = ['#7a5c8a','#2980b9','#e67e22','#16a085'];
  let colorIdx = 0;

  function getColor(y) {
    if (yearColors[y]) return yearColors[y];
    return defaultColors[colorIdx++ % defaultColors.length];
  }

  const datasets = activeYears.map(yr => ({
    label: String(yr),
    data: MONTHS_SHORT.map((_, mi) => getRevenue(yr, mi)),
    backgroundColor: getColor(yr) + 'cc',
    borderColor: getColor(yr),
    borderWidth: 1.5,
    borderRadius: 3
  }));

  // Growth annotations (current = last active year vs previous)
  if (trendsChartInst) trendsChartInst.destroy();
  const ctx = document.getElementById('trendsChart').getContext('2d');
  trendsChartInst = new Chart(ctx, {
    type: 'bar',
    data: { labels: MONTHS_SHORT, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { font: { family: 'Inter' }, color: '#1a1a2e' } },
        tooltip: {
          callbacks: {
            label: ctx => ` ${ctx.dataset.label}: ${fmtK(ctx.parsed.y)}`
          }
        }
      },
      scales: {
        x: { grid: { color: '#e8e8f0' }, ticks: { font: { family: 'Inter' } } },
        y: { grid: { color: '#e8e8f0' }, ticks: { font: { family: 'Inter' }, callback: v => fmtK(v) } }
      }
    }
  });

  // Growth chart
  if (growthChartInst) growthChartInst.destroy();
  const growthYears = activeYears.filter(y => activeYears.includes(y - 1));
  const growthDatasets = growthYears.map(yr => ({
    label: `${yr} vs ${yr-1}`,
    data: MONTHS_SHORT.map((_, mi) => {
      const g = calcYoYGrowth(yr, mi);
      return g !== null ? parseFloat(g.toFixed(1)) : 0;
    }),
    backgroundColor: MONTHS_SHORT.map((_, mi) => {
      const g = calcYoYGrowth(yr, mi);
      return g !== null && g >= 0 ? 'rgba(74,124,89,0.7)' : 'rgba(192,57,43,0.7)';
    }),
    borderColor: getColor(yr),
    borderWidth: 1.5,
    borderRadius: 3
  }));

  const ctx2 = document.getElementById('growthChart').getContext('2d');
  growthChartInst = new Chart(ctx2, {
    type: 'bar',
    data: { labels: MONTHS_SHORT, datasets: growthDatasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { font: { family: 'Inter' }, color: '#1a1a2e' } },
        tooltip: { callbacks: { label: ctx => ` ${ctx.dataset.label}: ${ctx.parsed.y}%` } }
      },
      scales: {
        x: { grid: { color: '#e8e8f0' }, ticks: { font: { family: 'Inter' } } },
        y: {
          grid: { color: '#e8e8f0' },
          ticks: { font: { family: 'Inter' }, callback: v => v + '%' },
          suggestedMin: -30, suggestedMax: 30
        }
      }
    }
  });
}

// ============================================================
// YEARLY SUMMARY
// ============================================================
let yearlyChartInst = null;
let yearlyChartInst2 = null;
let yearlySupplierPieInst = null;
let yearlyChartInst3 = null;
const monthSupplierPieInsts = {};

const SUPPLIER_COLORS = [
  '#4a7c59','#c9a84c','#c0392b','#2980b9','#8e44ad',
  '#e67e22','#16a085','#7a5c8a','#d35400','#1abc9c',
  '#e74c3c','#f39c12','#27ae60','#2c3e50','#8b9b8e'
];

function getSupplierData(txs) {
  // Group COGS transactions by vendor
  const vendorTotals = {};
  txs.filter(t => t.category === 'Supplies & Materials - COGS' && t.type === 'out')
    .forEach(t => {
      const v = t.vendor || 'Unknown';
      vendorTotals[v] = (vendorTotals[v] || 0) + t.amount;
    });
  // Sort by amount desc
  const sorted = Object.entries(vendorTotals).sort((a,b) => b[1]-a[1]);
  return sorted;
}

function renderSupplierPie(canvasId, legendId, data) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  if (!data.length) {
    canvas.parentElement.innerHTML = '<div class="empty-state"><div class="empty-icon">🌱</div>No supply purchases yet</div>';
    return;
  }
  const labels = data.map(d => d[0]);
  const values = data.map(d => d[1]);
  const total  = values.reduce((s,v) => s+v, 0);
  const colors = data.map((_,i) => SUPPLIER_COLORS[i % SUPPLIER_COLORS.length]);

  // Destroy existing
  if (Chart.getChart(canvas)) Chart.getChart(canvas).destroy();

  new Chart(canvas.getContext('2d'), {
    type: 'doughnut',
    data: { labels, datasets: [{ data: values, backgroundColor: colors, borderWidth: 2, borderColor: '#faf7f0' }] },
    options: {
      responsive: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: ctx => ` ${ctx.label}: ${fmt(ctx.parsed)} (${(ctx.parsed/total*100).toFixed(1)}%)` } }
      }
    }
  });

  // Custom legend
  const legendEl = document.getElementById(legendId);
  if (legendEl) {
    legendEl.innerHTML = data.map((d,i) => `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
        <div style="width:12px;height:12px;border-radius:2px;background:${colors[i]};flex-shrink:0"></div>
        <span style="flex:1;color:var(--ink)">${escHtml(d[0])}</span>
        <span style="color:var(--green);font-weight:500">${fmt(d[1])}</span>
        <span style="color:var(--mist)">${(d[1]/total*100).toFixed(1)}%</span>
      </div>`).join('');
  }
}

// The same category table the tax summary carries, but this is the owner's own
// view rather than the accountant's, so it puts back the two things that one
// leaves out -- Payroll1 and cash revenue -- and shows every year side by side,
// which is the question this panel exists to answer.
//
// Deliberately NOT the accountant's figures. Two tables that look alike and
// disagree would be worse than one, so each says at the top what it counts.
// ---------------------------------------------------------------------------
// PUTTING THE YEARS ON ONE BASIS
//
// Revenue comes from two places depending on the year. Up to the switch-over it
// is bank DEPOSITS: what actually landed, which is net of the processor's cut
// and includes the sales tax the customer paid. After it, the DAY BOOK: gross
// of fees and tax-exclusive. Those are different measures, so reading the row
// across as a trend is reading two things.
//
// 2025 is the sharp case -- it has a full day book, 309 days of it, and still
// reports from deposits because the switch-over is set to 2026-01. The two
// figures are $7,221 apart.
//
// Restating is NOT the answer. 2023 and 2024 have no day book at all, so there
// is nothing to restate them to; and moving 2025 across would mean entering a
// year of processor fees as expenses or profit jumps by the whole year's
// Stripe cut. So the data is left exactly as it is and the ADJUSTMENT is
// reported instead, from figures the owner supplies once per year:
//
//   comparable revenue = deposits + processor fees - sales tax collected
//
// Both come off reports that exist -- Stripe's payout summary and the filed
// returns -- and neither can be derived from this ledger: sales tax remitted
// here is incomplete before 2025 (one quarterly payment recorded in 2024
// against four paid), and processor fees were never booked at all in a
// deposits year because the deposit already had them taken out.
//
// A year with no adjustment entered shows nothing rather than its raw figure.
// A raw deposits figure sitting in a column headed "comparable" is worse than
// a blank, because it looks like an answer.
function basisAdjustMap() {
  if (!appData.basisAdjust) appData.basisAdjust = {};
  return appData.basisAdjust;
}

// What was handed to New York in a calendar year. Offered as a starting point
// for the tax half of the adjustment, never substituted for it: the figure the
// adjustment actually wants is what was COLLECTED inside that year's deposits,
// and remitting trails collecting by a quarter -- the four payments in a
// calendar year cover December through November. Over a run of years the lag
// mostly cancels; at either end it does not. So it is a suggestion with its
// own name on it, and the owner can take it or type the real one.
function salesTaxRemitted(year) {
  return getYearTx(year)
    .filter(t => t.type === 'out' && isSalesTax(t))
    .reduce((s, t) => s + t.amount, 0);
}

function revenueBasis(year) {
  return (typeof dsRevenueMonth === 'function' && dsRevenueMonth(year, 0))
    ? 'day book' : 'deposits';
}

// Null means "cannot be stated on the common basis", and every caller must
// render that as a blank rather than falling back to the unadjusted number.
function comparableRevenue(year, recorded) {
  if (revenueBasis(year) === 'day book') return recorded;
  const a = basisAdjustMap()[year];
  if (!a) return null;
  const fees = Number(a.fees) || 0, tax = Number(a.tax) || 0;
  if (!fees && !tax) return null;
  return Math.round((recorded + fees - tax) * 100) / 100;
}

function setBasisAdjust(year, field, value) {
  const map = basisAdjustMap();
  const rec = map[year] || (map[year] = {});
  const n = parseFloat(String(value).replace(/[$,\s]/g, ''));
  if (!value || isNaN(n)) delete rec[field]; else rec[field] = n;
  if (!Object.keys(rec).length) delete map[year];
  saveData();
  renderYearlyPanel();
}

// ---------------------------------------------------------------------------
// THE SAME STRETCH OF EVERY YEAR
//
// A full-year row compares nine months of this year against twelve of last, so
// it reports a fall on a year that is running ahead. The fix is to cut every
// year at the point the current one has reached.
//
// The cut is the LAST DATE THE CURRENT YEAR HAS DATA FOR, not today: the day
// book runs to the 11th and the bank to the 31st of last month, and measuring
// to today would dock this year for days nobody has entered yet.
//
// The adjustment is scaled by each year's own REVENUE share of itself, not by
// elapsed days. Both halves of it -- the processor's cut and the tax collected
// -- move with sales rather than with the calendar, and this shop's sales are
// not spread evenly: February and May carry the year. On 2023 the difference is
// not subtle. Calendar days to 11 September is 70% of the year; 2023's actual
// revenue share is 32.9%, because the business only opened that July.
function ytdCutoff(years) {
  const latest = Math.max.apply(null, years);
  let last = null;
  const seen = iso => { if (iso && (!last || iso > last)) last = iso; };
  if (appData.dailySales) {
    for (let m = 0; m < 12; m++) {
      const mo = appData.dailySales[latest + '-' + m] || {};
      Object.keys(mo).forEach(d => {
        const day = mo[d] || {};
        if (!Object.keys(day).some(c => !c.startsWith('_'))) return;
        seen(latest + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0'));
      });
    }
  }
  getYearTx(latest).forEach(t => { if (String(t.date || '').startsWith(String(latest))) seen(t.date); });
  if (!last) return null;
  const md = last.slice(5);                       // MM-DD
  // Nothing to cut if the year is already complete.
  return md === '12-31' ? null : { year: latest, md: md, iso: last };
}

// Revenue for one year up to and including MM-DD, on that year's own basis.
function revenueThrough(year, md) {
  const upto = year + '-' + md;
  if (revenueBasis(year) === 'day book') {
    let s = 0;
    for (let m = 0; m < 12; m++) {
      const mo = (appData.dailySales || {})[year + '-' + m] || {};
      Object.keys(mo).forEach(d => {
        const iso = year + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
        if (iso > upto) return;
        const day = mo[d] || {};
        s += dsNum(day._tips);
        Object.keys(day).forEach(c => {
          if (c.startsWith('_')) return;
          s += dsNum((day[c] || {}).s);
        });
      });
    }
    return s;
  }
  // Signed, the same as calcMonth: a refund under Revenue nets off. Without it
  // a deposits year cut at 31 December would stop equalling its own full-year
  // revenue the first time one appeared.
  return getYearTx(year)
    .filter(t => t.category === 'Revenue' &&
                 String(t.date || '') <= upto && String(t.date || '').startsWith(String(year)))
    .reduce((s, t) => s + catSigned(t), 0);
}

// Supplies & Materials - COGS for one year up to and including MM-DD, signed
// the way calcMonth counts it, from the same month lists. Cut at 12-31 it is
// the year's whole COGS -- the check that the two cannot disagree.
function cogsThrough(year, md) {
  const upto = year + '-' + md;
  return getYearTx(year)
    .filter(t => t.category === 'Supplies & Materials - COGS' &&
                 (md === '12-31' || String(t.date || '') <= upto))
    .reduce((s, t) => s + catSigned(t), 0);
}

// COGS as a share of revenue for a whole year, on the like-for-like basis the
// rest of the yearly page uses.
//
// A month cannot answer this well. Revenue is booked when FloraNext records
// it, and a house account paid in arrears books months of orders on the day
// its cheques arrive -- $14,589 on 11 Sep 2026, for funeral work delivered May
// to August -- while the flowers were paid for in the months they were used.
// So September read 10% and the summer months read high. Over a year the
// timing washes out.
//
// Complete years whole; the year in progress to the date its data reaches. A
// year's share to mid-September differs from its full-year figure by about two
// points either way (2024: 39.5 vs 41.7; 2025: 44.7 vs 42.7), which would
// otherwise read as a change that is really the season. Null where
// like-for-like revenue cannot be stated, the same rule growth keeps.
function cogsShare(year, cut) {
  const toDate = !!(cut && year === cut.year);
  let rev;
  if (toDate) {
    rev = comparableRevenueThrough(year, cut.md);
  } else {
    let recorded = 0;
    for (let m = 0; m < 12; m++) recorded += calcMonth(year, m).revenue;
    rev = comparableRevenue(year, Math.round(recorded * 100) / 100);
  }
  if (rev == null || !(rev > 0)) return null;
  const cogs = cogsThrough(year, toDate ? cut.md : '12-31');
  const w = toDate ? new Date(cut.iso + 'T00:00:00Z') : null;
  return {
    pct: cogs / rev * 100, cogs, revenue: rev, toDate,
    label: toDate ? 'COGS % to ' + w.getUTCDate() + ' ' + MONTHS_SHORT[w.getUTCMonth()] : 'COGS %'
  };
}

// Null wherever it cannot be stated, same rule as the full-year figure.
function comparableRevenueThrough(year, md, fullRecorded) {
  const ytd = revenueThrough(year, md);
  if (revenueBasis(year) === 'day book') return Math.round(ytd * 100) / 100;
  const a = basisAdjustMap()[year];
  if (!a) return null;
  const fees = Number(a.fees) || 0, tax = Number(a.tax) || 0;
  if (!fees && !tax) return null;
  // Scaled by revenue, not by days. See the note above.
  const full = revenueThrough(year, '12-31');
  const share = full ? ytd / full : 0;
  return Math.round((ytd + (fees - tax) * share) * 100) / 100;
}

function yearlyCategoryTableHtml() {
  const years = (appData.years || []).slice().sort((a, b) => a - b);
  if (!years.length) return '';
  // Read the SAME breakdown the month panels and the yearly cards read, rather
  // than summing the ledger a second way. The two ways disagreed: the card put
  // 2026 expenses at $282,843.48 and this table at $288,802.92, $5,959.44
  // apart, with no row on either screen to point at. Rows and total now come
  // from one function, so they cannot drift again.
  const byYear = {};
  const unfiled = {};
  years.forEach(y => {
    const acc = {};
    CATEGORIES.forEach(c => { acc[c] = 0; });
    let u = 0;
    for (let m = 0; m < 12; m++) {
      const c = calcMonth(y, m);
      CATEGORIES.forEach(k => { acc[k] += c.byCategory[k] || 0; });
      u += c.unfiledOut || 0;
    }
    CATEGORIES.forEach(k => { acc[k] = Math.round(acc[k] * 100) / 100; });
    byYear[y] = acc;
    unfiled[y] = Math.round(u * 100) / 100;
  });

  const rowFor = c => years.map(y => byYear[y][c] || 0);
  const anyIn = c => rowFor(c).some(v => Math.abs(v) > 0.005);

  const expenseCats = CATEGORIES.filter(c =>
    c !== 'Revenue' && !isNonExpenseCat(c) && !isNonRevenueInCat(c) && anyIn(c));
  const otherCats = CATEGORIES.filter(c =>
    (isNonExpenseCat(c) || isNonRevenueInCat(c)) && anyIn(c));

  // Revenue comes from the SAME place the month panels and the P&L use -- the
  // day book after the switch-over, deposits before it -- rather than from the
  // Revenue-category bank rows this table summed until now.
  //
  // That mattered twice. It is what "basis" means, so the like-for-like row was
  // adjusting deposits years onto the day-book basis while showing 2026 as bank
  // rows; and the to-date row read the day book, so the same year appeared as
  // $362,961 on one line and $350,109 on the other. One source, windowed.
  //
  // Cash is still in it either way: the day book has a cash channel and a cash
  // deposit is a Revenue row.
  const rev = y => byYear[y]['Revenue'] || 0;
  const exp = y => Math.round(
    CATEGORIES.filter(c => c !== 'Revenue' && !isNonExpenseCat(c) && !isNonRevenueInCat(c))
              .reduce((s, c) => s + (byYear[y][c] || 0), 0) * 100) / 100;

  const cells = (vals, cls) => vals.map(v =>
    `<td style="text-align:right" class="${cls || ''}">${v ? fmt(v) : '—'}</td>`).join('');

  const line = (label, vals, opt) => {
    const o = opt || {};
    return `<tr style="${o.style || ''}">
      <td>${o.badge === false ? escHtml(label) : `<span class="badge">${escHtml(label)}</span>`}${
        o.note ? ` <span style="font-size:0.65rem;color:var(--mist)">${escHtml(o.note)}</span>` : ''}</td>
      ${cells(vals, o.cls)}
    </tr>`;
  };

  return `
    <div class="ledger-wrap" style="margin-bottom:20px">
      <div class="ledger-header">
        <h3>📊 Category Totals by Year</h3>
        <span style="font-size:0.7rem;color:var(--mist)">
          Everything, including Payroll1 and cash takings — unlike the Tax Summary,
          which reports what the accountant is given
        </span>
      </div>
      <div class="staging-table-wrap">
        <table>
          <thead><tr><th>Category</th>${years.map(y =>
            `<th style="text-align:right">${y}</th>`).join('')}</tr></thead>
          <tbody>
            ${line('Revenue', years.map(rev), { cls: 'amount-in' })}
            ${(() => {
              const comp = years.map(y => comparableRevenue(y, rev(y)));
              if (!comp.some(v => v != null)) return '';
              const growth = years.map((y, i) => {
                if (i === 0 || comp[i] == null || comp[i - 1] == null || !comp[i - 1]) return null;
                return ((comp[i] - comp[i - 1]) / comp[i - 1]) * 100;
              });
              return `<tr style="border-bottom:1px solid var(--border)">
                <td><span class="badge">Revenue, like for like</span>
                  <span style="font-size:0.65rem;color:var(--mist)">every year gross of fees and without sales tax</span></td>
                ${comp.map(v => `<td style="text-align:right" class="${v == null ? '' : 'amount-in'}">${
                  v == null ? '<span style="color:var(--mist)" title="Enter the processor fees and the sales tax inside that year&#39;s deposits, below">—</span>'
                            : fmt(v)}</td>`).join('')}
              </tr>
              <tr><td style="font-size:0.68rem;color:var(--mist);padding-top:0">year on year, full years</td>
                ${growth.map(g => `<td style="text-align:right;font-size:0.68rem" class="${
                  g == null ? '' : (g >= 0 ? 'growth-up' : 'growth-down')}">${
                  g == null ? '' : (g >= 0 ? '▲ ' : '▼ ') + Math.abs(g).toFixed(1) + '%'}</td>`).join('')}
              </tr>
              ${(() => {
                // The same stretch of every year. Only worth showing while the
                // latest year is still running; once it is complete the two
                // rows say the same thing.
                const cut = ytdCutoff(years);
                if (!cut) return '';
                const ytd = years.map(y => comparableRevenueThrough(y, cut.md, rev(y)));
                const g2 = years.map((y, i) => {
                  if (i === 0 || ytd[i] == null || ytd[i - 1] == null || !ytd[i - 1]) return null;
                  return ((ytd[i] - ytd[i - 1]) / ytd[i - 1]) * 100;
                });
                const w = new Date(cut.iso + 'T00:00:00Z');
                const label = w.getUTCDate() + ' ' + MONTHS_SHORT[w.getUTCMonth()];
                return `<tr style="background:var(--paper)">
                    <td><span class="badge">To ${label}, every year</span>
                      <span style="font-size:0.65rem;color:var(--mist)">the only row where ${cut.year} is measured against the same stretch</span></td>
                    ${ytd.map(v => `<td style="text-align:right;font-weight:600" class="${
                      v == null ? '' : 'amount-in'}">${
                      v == null ? '<span style="color:var(--mist)">—</span>' : fmt(v)}</td>`).join('')}
                  </tr>
                  <tr style="background:var(--paper)">
                    <td style="font-size:0.68rem;color:var(--mist)">year on year, to ${label}</td>
                    ${g2.map(g => `<td style="text-align:right;font-size:0.74rem;font-weight:600" class="${
                      g == null ? '' : (g >= 0 ? 'growth-up' : 'growth-down')}">${
                      g == null ? '' : (g >= 0 ? '▲ ' : '▼ ') + Math.abs(g).toFixed(1) + '%'}</td>`).join('')}
                  </tr>`;
              })()}`;
            })()}
            ${expenseCats.map(c => line(c, rowFor(c), { cls: 'amount-out' })).join('')}
            ${line('Total expenses', years.map(exp),
                   { badge: false, cls: 'amount-out', style: 'font-weight:600;border-top:1px solid var(--border)' })}
            ${line('Net income', years.map(y => rev(y) - exp(y)),
                   { badge: false, style: 'font-weight:700' })}
            ${otherCats.length ? `<tr><td colspan="${years.length + 1}"
                style="padding-top:10px;font-size:0.7rem;color:var(--mist)">
                Money that moved but is not revenue or an expense</td></tr>` : ''}
            ${otherCats.map(c => line(c, rowFor(c), { note: nonExpenseNote(c) })).join('')}
            ${years.some(y => unfiled[y] > 0.005) ? `<tr><td colspan="${years.length + 1}"
                style="padding-top:10px;font-size:0.7rem;color:var(--red)">
                Money out that no category above explains — file it and it joins the totals
                <label style="margin-left:8px;color:var(--ink-soft);font-weight:400">
                  <select id="unfiled-target" style="font-size:0.68rem;padding:1px 3px;
                    border:1px solid var(--border);border-radius:4px;background:var(--surface);
                    font-family:Inter,sans-serif">
                    ${CATEGORIES.filter(c => c !== 'Revenue' && !isNonRevenueInCat(c))
                      .map(c => `<option value="${escHtml(c)}"${
                        c === 'Payment Processing' ? ' selected' : ''}>${escHtml(c)}</option>`).join('')}
                  </select>
                  <button onclick="ledgerFileUnfiled(document.getElementById('unfiled-target').value)"
                    style="font-size:0.68rem;padding:1px 7px;margin-left:4px">File them</button>
                </label></td></tr>
              ${line('Not filed under a cost', years.map(y => unfiled[y]),
                     { cls: 'amount-out',
                       note: 'sitting under Revenue — a processor debit or a refund' })}` : ''}
          </tbody>
        </table>
      </div>

      ${(() => {
        const needs = years.filter(y => revenueBasis(y) === 'deposits');
        if (!needs.length) return '';
        const a = basisAdjustMap();
        const box = (y, field, label) => {
          const v = (a[y] || {})[field];
          return `<label style="display:inline-flex;align-items:baseline;gap:4px;font-size:0.7rem">
            <span style="color:var(--mist)">${label}</span>
            <input type="text" inputmode="decimal" value="${v == null ? '' : v}"
              onchange="setBasisAdjust(${y}, '${field}', this.value)"
              placeholder="—" style="width:86px;font-size:0.7rem;padding:2px 4px;
                border:1px solid var(--border);border-radius:4px;background:var(--surface);
                font-family:Inter,sans-serif;text-align:right">
          </label>`;
        };
        return `<div style="padding:0 16px 14px;font-size:0.74rem;color:var(--ink-soft)">
          <div style="margin-bottom:6px">
            ${needs.join(', ')} report revenue from bank <strong>deposits</strong>,
            which arrive net of the processor's cut and carry the sales tax the customer paid.
            ${years.filter(y => revenueBasis(y) === 'day book').join(', ')} report from the
            <strong>day book</strong>, which is gross of fees and excludes tax. Give the two figures
            below and the like-for-like row above fills in; leave them and it stays blank, because a
            deposits figure in a column headed like-for-like would read as an answer.
          </div>
          <div style="display:flex;gap:18px;flex-wrap:wrap">
            ${needs.map(y => {
              const remitted = salesTaxRemitted(y);
              const entered = (a[y] || {}).tax;
              const suggest = (remitted > 0.005 && entered == null)
                ? ` <a href="#" onclick="setBasisAdjust(${y}, 'tax', '${remitted.toFixed(2)}');return false"
                     style="font-size:0.65rem;color:var(--link)"
                     title="What was remitted to New York in ${y}. The adjustment wants what was COLLECTED, which trails it by a quarter — take this as a start, not an answer.">use ${fmt(remitted)} remitted</a>`
                : '';
              return `<div style="display:flex;align-items:baseline;gap:8px">
                <strong style="min-width:38px">${y}</strong>
                ${box(y, 'fees', 'processor fees')}
                ${box(y, 'tax', 'sales tax in deposits')}${suggest}
              </div>`;
            }).join('')}
          </div>
          <div style="margin-top:6px;color:var(--mist);font-size:0.68rem">
            Fees come off Stripe's payout summary; the tax is what those years actually collected.
            Neither can be taken from this ledger — a deposits year never booked the fee at all,
            and the sales tax recorded here is incomplete before 2025.
          </div>
        </div>`;
      })()}
    </div>`;
}

function renderYearlyPanel() {
  const grid = document.getElementById('yearly-grid-content');
  const yearRows = appData.years.map(yr => {
    const totals = MONTHS_SHORT.reduce((acc, _, mi) => {
      const c = calcMonth(yr, mi);
      acc.revenue += c.revenue;
      acc.expenses += c.expenses;
      acc.net += c.net;
      acc.capital += c.capital || 0;
      acc.nonExpense += c.nonExpense || 0;
      acc.unfiledOut += c.unfiledOut || 0;
      return acc;
    }, { revenue: 0, expenses: 0, net: 0, capital: 0, nonExpense: 0, unfiledOut: 0 });

    return { yr, ...totals };
  });

  // Year on year, on the SAME basis as the table's like-for-like rows. The raw
  // figure set deposits (net of fees, carrying tax) against the day book (gross,
  // tax-exclusive), and a whole year against eight and a half months -- so the
  // 2026 card read down 19.0% directly above a table reading up 19.9% to the
  // same date. The year still in progress is measured to the date its data
  // reaches; complete years whole. Where a side cannot be stated -- a deposits
  // year with no adjustment entered -- the card shows nothing rather than the
  // raw figure, the same rule the table keeps.
  const cut = ytdCutoff(appData.years);
  const cutLabel = cut ? (() => {
    const w = new Date(cut.iso + 'T00:00:00Z');
    return w.getUTCDate() + ' ' + MONTHS_SHORT[w.getUTCMonth()];
  })() : '';
  const revOf = {};
  yearRows.forEach(r => { revOf[r.yr] = Math.round(r.revenue * 100) / 100; });
  yearRows.forEach(r => {
    r.annualGrowth = null;
    r.growthLabel = 'YoY Growth';
    if (revOf[r.yr - 1] === undefined) return;
    const toDate = cut && r.yr === cut.year;
    const cur  = toDate ? comparableRevenueThrough(r.yr, cut.md)     : comparableRevenue(r.yr, revOf[r.yr]);
    const prev = toDate ? comparableRevenueThrough(r.yr - 1, cut.md) : comparableRevenue(r.yr - 1, revOf[r.yr - 1]);
    if (cur == null || prev == null || !prev) return;
    r.annualGrowth = (cur - prev) / prev * 100;
    if (toDate) r.growthLabel = 'YoY to ' + cutLabel;
  });
  yearRows.forEach(r => { r.cogsShare = cogsShare(r.yr, cut); });

  grid.innerHTML = `
    <div class="yearly-grid">
      ${yearRows.map(r => `
        <div class="year-card" onclick="setActiveYear(${r.yr});switchPanel('month-0')">
          <h4>${r.yr}</h4>
          <div class="stat-row"><span>Revenue</span><span class="amount-in">${fmt(r.revenue)}</span></div>
          <div class="stat-row"><span>Expenses</span><span class="amount-out">${fmt(r.expenses)}</span></div>
          <div class="stat-row"><span>Net Income</span><span style="color:${r.net>=0?'var(--green)':'var(--red)'}">${fmt(r.net)}</span></div>
          ${r.nonExpense ? `<div class="stat-row"><span title="Capital, loan principal and owner draws — money out that is not an operating cost">Out, not an expense</span><span style="color:var(--mist)">${fmt(r.nonExpense)}</span></div>` : ''}
          ${r.unfiledOut > 0.005 ? `<div class="stat-row"><span style="color:var(--red)" title="Money out filed under Revenue — a processor debit or a refund. It is not revenue and not yet a cost, so it sits outside both totals until it is recategorised.">Not filed under a cost</span><span style="color:var(--red)">${fmt(r.unfiledOut)}</span></div>` : ''}
          ${typeof lockCardHtml === 'function' ? lockCardHtml(r.yr) : ''}
          ${r.cogsShare ? `<div class="stat-row"><span title="Supplies &amp; Materials - COGS as a share of like-for-like revenue. A whole year, so a house account paid months after its orders does not skew it.">${r.cogsShare.label}</span><span>${r.cogsShare.pct.toFixed(1)}%</span></div>` : ''}
          ${r.annualGrowth !== null ? `<div class="stat-row"><span title="Like for like: gross of processor fees, without sales tax">${r.growthLabel}</span><span class="${r.annualGrowth>=0?'growth-up':'growth-down'}">${r.annualGrowth>=0?'▲':'▼'} ${Math.abs(r.annualGrowth).toFixed(1)}%</span></div>` : ''}
        </div>
      `).join('')}
    </div>

    ${yearlyCategoryTableHtml()}

    <div class="chart-wrap" style="margin-bottom:20px;">
      <h3>Monthly Revenue — Annual Comparison</h3>
      <div class="chart-container" style="height:380px;"><canvas id="annualComparisonChart"></canvas></div>
    </div>
  `;

  // Annual Comparison grouped bar chart (by month, one bar per year)
  if (yearlyChartInst) yearlyChartInst.destroy();
  const yearColors = { 2023: '#8b9b8e', 2024: '#c9a84c', 2025: '#4a7c59', 2026: '#c0392b' };
  const fallbackColors = ['#7a5c8a','#2980b9','#e67e22','#16a085'];
  let fci = 0;
  const annualDatasets = appData.years.map(yr => {
    const color = yearColors[yr] || fallbackColors[fci++ % fallbackColors.length];
    return {
      label: String(yr),
      data: MONTHS_SHORT.map((_, mi) => getRevenue(yr, mi)),
      backgroundColor: color + 'cc',
      borderColor: color,
      borderWidth: 1.5,
      borderRadius: 3
    };
  });

  const ctx = document.getElementById('annualComparisonChart').getContext('2d');
  yearlyChartInst = new Chart(ctx, {
    type: 'bar',
    data: { labels: MONTHS_SHORT, datasets: annualDatasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { font: { family: 'Inter' }, color: '#1a1a2e' } },
        tooltip: {
          callbacks: {
            label: ctx => ` ${ctx.dataset.label}: ${fmt(ctx.parsed.y)}`
          }
        }
      },
      scales: {
        x: { grid: { color: '#e8e8f0' }, ticks: { font: { family: 'Inter' } } },
        y: { grid: { color: '#e8e8f0' }, ticks: { font: { family: 'Inter' }, callback: v => fmtK(v) }, beginAtZero: true }
      }
    }
  });

  // Annual totals bar chart (below)
  if (yearlyChartInst2) yearlyChartInst2.destroy();
  const annTotals = appData.years.map(yr => {
    const c = MONTHS_SHORT.reduce((acc,_,mi) => { const m = calcMonth(yr,mi); acc.rev+=m.revenue; acc.exp+=m.expenses; return acc; }, {rev:0,exp:0});
    return c;
  });
  const ctx2 = document.getElementById('yearlyChart').getContext('2d');
  yearlyChartInst2 = new Chart(ctx2, {
    type: 'bar',
    data: {
      labels: appData.years.map(String),
      datasets: [
        { label: 'Revenue', data: annTotals.map(t=>t.rev), backgroundColor: 'rgba(74,124,89,0.8)', borderRadius: 4 },
        { label: 'Expenses', data: annTotals.map(t=>t.exp), backgroundColor: 'rgba(192,57,43,0.7)', borderRadius: 4 },
        // The same figure the cards show, so the line and the card cannot
        // disagree. Drawn over the bars on its own axis.
        { type: 'line', label: 'COGS %', yAxisID: 'pct', order: -1,
          data: appData.years.map(yr => { const c = cogsShare(yr, cut); return c ? Math.round(c.pct * 10) / 10 : null; }),
          borderColor: '#e67e22', backgroundColor: '#e67e22', borderWidth: 2.5,
          pointRadius: 5, pointHoverRadius: 7, tension: 0, spanGaps: true }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { font: { family: 'Inter' } } },
        tooltip: { callbacks: { label: c => c.dataset.yAxisID === 'pct'
          ? ` COGS: ${c.parsed.y.toFixed(1)}% of like-for-like revenue${cut && appData.years[c.dataIndex] === cut.year ? ', to ' + cutLabel : ''}`
          : ` ${c.dataset.label}: ${fmt(c.parsed.y)}` } }
      },
      scales: {
        x: { ticks: { font: { family: 'Inter' } } },
        y: { ticks: { font: { family: 'Inter' }, callback: v => fmtK(v) } },
        pct: { position: 'right', beginAtZero: true, suggestedMax: 60,
               grid: { drawOnChartArea: false },
               ticks: { font: { family: 'Inter' }, callback: v => v + '%' } }
      }
    }
  });

  // Annual Category Breakdown — stacked bar by category per year
  if (yearlyChartInst3) yearlyChartInst3.destroy();
  const expCats = CATEGORIES.filter(c => c !== 'Revenue' && !isNonExpenseCat(c));
  const catColorMap = {
    'Payroll':'#1a5fa8','Payroll1':'#4a8abf','Supplies & Materials - COGS':'#e67e22',
    'Taxes':'#c0392b','Utilities':'#8e44ad','Transpo':'#16a085','Vehicles':'#2980b9',
    'Office':'#7f8c8d','Insurance':'#d35400','FSN':'#27ae60',
    'Repairs/Maintenance':'#8b0000','Rent':'#2c3e50','Phone/Internet':'#6c3483','Marketing':'#e74c3c'
  };
  const catDatasets = expCats.map(cat => ({
    label: cat,
    data: appData.years.map(yr =>
      MONTHS_SHORT.reduce((s, _, mi) => s + (calcMonth(yr, mi).byCategory[cat] || 0), 0)
    ),
    backgroundColor: (catColorMap[cat] || '#888') + 'cc',
    borderWidth: 0
  })).filter(ds => ds.data.some(v => v > 0));

  const ctx3 = document.getElementById('yearlyCatChart').getContext('2d');
  yearlyChartInst3 = new Chart(ctx3, {
    type: 'bar',
    data: { labels: appData.years.map(String), datasets: catDatasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { font: { family: 'Inter' }, boxWidth: 12, fontSize: 11 } },
        tooltip: { callbacks: { label: ctx => ` ${ctx.dataset.label}: ${fmt(ctx.parsed.y)}` } }
      },
      scales: {
        x: { stacked: true, ticks: { font: { family: 'Inter' } } },
        y: { stacked: true, ticks: { font: { family: 'Inter' }, callback: v => fmtK(v) } }
      }
    }
  });

  // Supplier pie — all transactions across active year (exclude vault)
  const allYearTxs = MONTHS_SHORT.reduce((arr, _, mi) => {
    return arr.concat(getTransactions(appData.activeYear, mi).filter(t => !t._vault));
  }, []);
  setTimeout(() => renderSupplierPie('yearlySupplierPie', 'yearlySupplierLegend', getSupplierData(allYearTxs)), 0);
}

