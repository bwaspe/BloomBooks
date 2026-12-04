// ============================================================
// DAILY SALES
// ============================================================
// The daily takings book, moved out of the "Sales <year>" spreadsheets and
// into BloomBooks. Figures here are TAX-EXCLUSIVE: what was actually earned,
// with tax recorded alongside but never counted as revenue, because collected
// sales tax is owed to New York State and was never income.
//
// Why move it at all: every difficulty reading those spreadsheets came from
// them being spreadsheets. Sales 2023 begins in July; Sales 2026's Sep-Dec
// tabs hold byte-identical copies of 2025's; Dec 9 2023 has no Total formula
// so $775 of real sales vanished from the daily row; recorded tax ranges from
// 0.63% to 7.18% of sales month to month. Owning the data removes that class
// of problem rather than defending against it.
//
// Channels are DATA, not code. TF is already legacy, Venmo becomes legacy once
// the farmer's market goes through the POS, and FN has just split into Web and
// POS. Hardcoding the list guarantees this same migration again in a year.

// FloraNext is ONE channel, not a Web/POS split. Its daily report gives the
// tax-exclusive breakdown (products, delivery, tax) for the whole day, but
// splits by payment method only on figures that INCLUDE tax. The two cannot be
// reconciled: tax cannot be apportioned across payment methods when a large and
// varying share of sales is exempt, so splitting would mean inventing the
// division. The web-versus-counter breakdown lives in FloraNext's own report,
// and returns properly at POS cutover, where channel and tax are per order.
//
// Keeping FN combined also matches the history, which recorded it that way, so
// there is no change of shape partway through.
const DEFAULT_CHANNELS = [
  { id: 'fn',    label: 'FloraNext', active: true  },
  { id: 'cash',  label: 'Cash',      active: true  },
  { id: 'epx',   label: 'EPX',       active: true  },
  { id: 'venmo', label: 'Venmo',     active: true  },
  // Retired: kept so historical months still display, hidden from entry.
  { id: 'web',   label: 'Web',       active: false },
  { id: 'tf',    label: 'TF',        active: false },
];

const DS_CHANNELS_VERSION = 2;

function dsChannels() {
  if (!Array.isArray(appData.channels) || !appData.channels.length) {
    appData.channels = DEFAULT_CHANNELS.map(c => ({ ...c }));
    appData.channelsVersion = DS_CHANNELS_VERSION;
    return appData.channels;
  }
  // v1 seeded Web and POS as separate active channels, before it was clear
  // FloraNext cannot report them tax-exclusively. Correct that once, without
  // disturbing any channel added by hand.
  if ((appData.channelsVersion || 1) < 2) {
    const find = id => appData.channels.find(c => c.id === id);
    const fn = find('fn'); if (fn) { fn.active = true; fn.label = 'FloraNext'; }
    else appData.channels.unshift({ id: 'fn', label: 'FloraNext', active: true });
    const web = find('web'); if (web) web.active = false;
    appData.channels = appData.channels.filter(c => c.id !== 'pos');
    appData.channelsVersion = DS_CHANNELS_VERSION;
  }
  return appData.channels;
}

// Channels worth showing for a given month: the active ones, plus any retired
// one that actually carries a figure that month. A retired channel must never
// silently hide money that was recorded under it.
function dsChannelsFor(year, month) {
  const all = dsChannels();
  const days = dsMonth(year, month);
  const used = new Set();
  Object.values(days).forEach(day => {
    Object.keys(day || {}).forEach(k => {
      if (k.startsWith('_')) return;
      const v = day[k];
      if (v && (Number(v.s) || Number(v.t))) used.add(k);
    });
  });
  return all.filter(c => c.active || used.has(c.id));
}

const dsKey = (year, month) => `${year}-${month}`;

function dsMonth(year, month) {
  if (!appData.dailySales) appData.dailySales = {};
  const k = dsKey(year, month);
  if (!appData.dailySales[k]) appData.dailySales[k] = {};
  return appData.dailySales[k];
}

function dsDay(year, month, day) {
  const m = dsMonth(year, month);
  if (!m[day]) m[day] = {};
  return m[day];
}

const dsNum = v => {
  const n = parseFloat(String(v == null ? '' : v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

// field is 's' (sales, tax-exclusive) or 't' (tax collected)
function dsSet(year, month, day, chId, field, value) {
  const d = dsDay(year, month, day);
  const raw = String(value).trim();
  if (!d[chId]) d[chId] = {};
  if (raw === '') delete d[chId][field]; else d[chId][field] = dsNum(raw);
  if (!Object.keys(d[chId]).length) delete d[chId];
  if (!Object.keys(d).length) delete dsMonth(year, month)[day];
  saveData();
  renderDailySalesPanel();
}

// Delivery tips are kept by the business, so they ARE revenue -- unlike
// collected sales tax, which is owed to New York State and merely passes
// through. They are recorded on their own line rather than folded into the
// channel figure for two reasons: "how much did we take in tips" is a question
// worth being able to answer, and if delivery tips ever start going to a driver
// instead, the treatment flips by excluding this one line rather than by
// unpicking it from a year of combined totals.
//
// Designers are usually tipped in cash, direct. That money never reaches the
// bank or the FloraNext report, and correctly appears nowhere in the books.
function dsSetTips(year, month, day, value) {
  const d = dsDay(year, month, day);
  const raw = String(value).trim();
  if (raw === '') delete d._tips; else d._tips = dsNum(raw);
  if (!Object.keys(d).length) delete dsMonth(year, month)[day];
  saveData();
  renderDailySalesPanel();
}

function dsSetNote(year, month, day, value) {
  const d = dsDay(year, month, day);
  const v = String(value).trim();
  if (v) d._note = v; else delete d._note;
  if (!Object.keys(d).length) delete dsMonth(year, month)[day];
  saveData();
}

// The day's revenue: channel sales plus tips. Tax is never included.
function dsDayTotal(year, month, day, field) {
  const d = dsMonth(year, month)[day] || {};
  const channels = Object.keys(d).reduce((s, k) => k.startsWith('_') ? s : s + dsNum((d[k] || {})[field || 's']), 0);
  return (field && field !== 's') ? channels : channels + dsNum(d._tips);
}

// Month totals, and the figure the books should treat as revenue: sales only,
// never tax.
function dsMonthTotals(year, month) {
  const days = dsMonth(year, month);
  let sales = 0, tax = 0, tips = 0, derivedTax = 0;
  const byChannel = {};
  Object.keys(days).forEach(day => {
    const d = days[day] || {};
    tips += dsNum(d._tips);
    Object.keys(d).forEach(k => {
      if (k.startsWith('_')) return;
      const rec = d[k] || {};
      const s = dsNum(rec.s), t = dsNum(rec.t);
      sales += s; tax += t;
      if (!byChannel[k]) byChannel[k] = { s: 0, t: 0 };
      byChannel[k].s += s; byChannel[k].t += t;
      // Tax worked out from the sale, tracked separately. Summing `t` alone
      // left this month reporting "tax collected $0.00" for a quarter the
      // Sales Tax panel reported $255.60 for -- same book, same months, two
      // answers. Cash is excluded here exactly as it is there.
      if (!dsExcludedFromTax(k)) {
        const mode = dsTaxMode(dsChannels().find(c => c.id === k) || { id: k });
        const taxable = mode === 'exempt' ? 0
                      : mode === 'all' ? s
                      : (rec.x != null ? dsNum(rec.x) : null);
        const dt = dsDayTax(rec, taxable, mode);
        if (dt.derived) derivedTax += dt.tax;
      }
    });
  });
  // sales   = channel figures only
  // tips    = kept by the business, so revenue, but shown separately
  // revenue = what the books should count. Tax is in neither.
  return { sales, tax, derivedTax, taxAll: tax + derivedTax,
           tips, revenue: sales + tips, byChannel };
}

// ---- channel admin ----------------------------------------
function dsToggleChannel(id) {
  const c = dsChannels().find(x => x.id === id);
  if (!c) return;
  c.active = !c.active;
  saveData();
  renderDailySalesPanel();
}

function dsAddChannel() {
  const label = (prompt('Name for the new channel (e.g. "Square")') || '').trim();
  if (!label) return;
  const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!id) { notify('That name has no letters or numbers in it', true); return; }
  if (dsChannels().some(c => c.id === id)) { notify('There is already a channel with that name', true); return; }
  dsChannels().push({ id, label, active: true });
  saveData();
  renderDailySalesPanel();
}

// ============================================================
// SALES TAX — QUARTERLY
// ============================================================
// The New York filing asks for SALES, split taxable and exempt -- not for what
// was collected. The tax figure is therefore a cross-check rather than the
// answer: taxable x rate should land on what the registers actually took, and a
// gap means something is miscoded.
//
// Where the taxable split comes from, per channel:
//   'detail' — the taxable base recorded per order by the FloraNext import
//              (Product + Delivery + Wire Out Fee + Markup - Discount). This is
//              the only source that knows about exempt sales, which for this
//              shop are mostly house accounts.
//   'all'    — every sale taxable. The sensible default for figures typed by
//              hand: cash and card takings over the counter.
//   'exempt' — none taxable.
//
// A channel with mode 'detail' but no recorded base -- a FloraNext month
// entered by hand before the importer existed -- is reported as UNCLASSIFIED
// rather than guessed at. A filing built on a guess is worse than one with a
// visible hole in it.
//
// WHICH TAX FIGURES ARE WORTH RECORDING, and which are not.
//
// A cross-check means something only when the tax came from somewhere OTHER
// than the sales figure. On a 'detail' channel it did: FloraNext taxed each
// order, so comparing that against sales x rate can catch an order on the wrong
// side of the line. On an 'all' channel there is no second source -- every
// dollar is taxable by definition, so the tax IS sales x rate. Writing that
// number into the day book and then comparing it against sales x rate is a
// tautology with a step in front of it, and asking for the step made the page
// report $0.00 of tax collected on a quarter that plainly collected some.
//
// So an 'all' channel's tax is DERIVED at report time and labelled as derived.
// A figure actually recorded on the day still wins -- a corrected day must stay
// corrected, and Venmo's own statement carries a real per-sale tax figure worth
// keeping.
const DS_TAX_RATE = 0.08375;          // NY state + Westchester — the default behind bbTaxRate()

// Tax on a day: what was recorded, or -- where the mode makes it arithmetic --
// what that arithmetic gives. Returns which it was, because the page must not
// present a derived figure as a collected one.
function dsDayTax(rec, taxable, mode) {
  const t = dsNum((rec || {}).t);
  if (Math.abs(t) > 0.005) return { tax: t, derived: false };
  if ((mode === 'all' || mode === 'exempt') && taxable != null) {
    return { tax: Math.round(taxable * bbTaxRate() * 100) / 100, derived: true };
  }
  return { tax: 0, derived: false };
}

const dsFnIds = () => new Set(Object.values(FN_METHOD_CHANNEL).concat(['fn']));

// Channels kept out of every sales-tax figure Bloom Books produces, at the
// owner's instruction. Deliberately NOT done by marking the channel "exempt":
// exempt asserts the sales were not taxed, which is a different claim. This
// says only that these figures are reported elsewhere and are not counted
// here. The filed New York returns are unaffected -- they come from the POS.
// 'os-cash' is kept out for the same reason, not a new decision: OneStem
// reports a cash column of its own, and until it is settled whether that is
// the same money as the hand-typed Cash channel, the instruction about cash is
// honoured for both. The OneStem import says so on screen the first time that
// column carries anything, rather than leaving it to be discovered.
const DS_TAX_EXCLUDED_CHANNELS = ['cash', 'os-cash'];

function dsExcludedFromTax(id) {
  return DS_TAX_EXCLUDED_CHANNELS.indexOf(String(id || '').toLowerCase()) >= 0;
}

function dsTaxMode(ch) {
  if (ch && (ch.taxMode === 'all' || ch.taxMode === 'detail' || ch.taxMode === 'exempt')) return ch.taxMode;
  // Both POS channel sets carry a real taxable base per day, read off the
  // report rather than worked out from the sales figure.
  const id = (ch || {}).id;
  return dsFnIds().has(id) || (typeof osIds === 'function' && osIds().has(id)) ? 'detail' : 'all';
}

function dsSetTaxMode(id, mode) {
  const c = dsChannels().find(x => x.id === id);
  if (!c) return;
  c.taxMode = mode;
  saveData();
  renderSalesTaxPanel();
}

// New York's sales tax quarters are offset from calendar quarters: they run
// Dec-Feb, Mar-May, Jun-Aug, Sep-Nov. The first therefore spans a year
// boundary, so each month carries a year offset -- selecting 2026 Q1 means
// December 2025 through February 2026. Using calendar quarters would put
// December in the wrong return.
const DS_QUARTERS = [
  { label: 'Dec – Feb', months: [[-1, 11], [0, 0], [0, 1]] },
  { label: 'Mar – May', months: [[0, 2], [0, 3], [0, 4]] },
  { label: 'Jun – Aug', months: [[0, 5], [0, 6], [0, 7]] },
  { label: 'Sep – Nov', months: [[0, 8], [0, 9], [0, 10]] },
];

// Tips are revenue but never a taxable receipt, so they sit in exempt.
function dsTaxReport(year, quarter) {
  const spec = DS_QUARTERS[quarter] || DS_QUARTERS[0];
  const months = spec.months.map(([off, m]) => ({ y: year + off, m }));
  const byChannel = {};
  const byMonth = {};
  let tips = 0;
  let excluded = 0;      // cash, kept out of every figure in this report

  months.forEach(({ y, m }) => {
    const mt = byMonth[`${y}-${m}`] = { y, m, sales: 0, taxable: 0, exempt: 0, tax: 0,
                                        unknown: 0, derivedTax: 0 };
    const days = dsMonth(y, m);
    Object.keys(days).forEach(dk => {
      const d = days[dk] || {};
      const dayTips = dsNum(d._tips);
      tips += dayTips;
      mt.sales += dayTips; mt.exempt += dayTips;
      Object.keys(d).forEach(k => {
        if (k.startsWith('_')) return;
        // Excluded outright, not counted as exempt: an exempt sale still belongs
        // in the taxable-versus-exempt split, and this one is not being reported
        // here at all.
        if (dsExcludedFromTax(k)) { excluded += dsNum((d[k] || {}).s); return; }
        const rec = d[k] || {};
        const s = dsNum(rec.s);
        const mode = dsTaxMode(dsChannels().find(c => c.id === k) || { id: k });
        let taxable = null;
        if (mode === 'exempt') taxable = 0;
        else if (mode === 'all') taxable = s;
        else if (rec.x != null) taxable = dsNum(rec.x);

        const dt = dsDayTax(rec, taxable, mode);
        const t = dt.tax;

        const b = byChannel[k] || (byChannel[k] = { sales: 0, taxable: 0, exempt: 0, tax: 0,
                                                    unknown: 0, checkedTaxable: 0,
                                                    uncheckedTaxable: 0, derivedTax: 0,
                                                    derivedTaxable: 0, mode });
        b.sales += s; b.tax += t;
        mt.sales += s; mt.tax += t;
        if (dt.derived) { b.derivedTax += t; b.derivedTaxable += taxable || 0; mt.derivedTax += t; }
        if (taxable === null) { b.unknown += s; mt.unknown += s; }
        else {
          b.taxable += taxable; b.exempt += s - taxable;
          mt.taxable += taxable; mt.exempt += s - taxable;
          // Checkable is decided per DAY, not per channel. Keyed on the channel,
          // one day carrying a tax figure marked the whole quarter's takings on
          // that channel as checked -- so filling August's tax and not June's
          // put all three months into "expected" against one month's collected
          // and reported a shortfall of about the other two. The day either has
          // a figure to compare against or it has not. A derived figure is
          // neither: there is nothing behind it to disagree with the sale.
          if (taxable > 0.005 && !dt.derived) {
            if (Math.abs(t) > 0.005) b.checkedTaxable += taxable;
            else b.uncheckedTaxable += taxable;
          }
        }
      });
    });
  });

  // The cross-check can only compare days whose tax was actually recorded.
  // Including a day with no tax figure in "expected" produces a shortfall of
  // exactly the tax on it -- a warning that means nothing. Those sales are
  // reported separately as unchecked instead. They are still taxable sales and
  // still belong in the filing; it is only the comparison they are out of.
  const tot = { sales: tips, taxable: 0, exempt: tips, tax: 0, unknown: 0,
                checkedTaxable: 0, uncheckedTaxable: 0, uncheckedChannels: [],
                derivedTax: 0, derivedTaxable: 0, derivedChannels: [],
                excluded };
  Object.values(byChannel).forEach(b => {
    tot.sales += b.sales; tot.taxable += b.taxable;
    tot.exempt += b.exempt; tot.tax += b.tax; tot.unknown += b.unknown;
    tot.checkedTaxable += b.checkedTaxable;
    tot.uncheckedTaxable += b.uncheckedTaxable;
    tot.derivedTax += b.derivedTax; tot.derivedTaxable += b.derivedTaxable;
  });
  Object.keys(byChannel).forEach(k => {
    if (byChannel[k].uncheckedTaxable > 0.005) tot.uncheckedChannels.push(k);
    if (byChannel[k].derivedTax > 0.005) tot.derivedChannels.push(k);
  });
  return { months, byChannel, byMonth, tips, tot };
}

// The EPX check has no panel of its own -- it is rendered at the foot of Daily
// Sales -- so a link to 'epx' switches to a panel that does not exist and
// leaves the screen blank. Switch to the panel it actually lives on, then go to
// it: landing at the top of a long page and hunting for it is most of the
// friction the link exists to remove.
function dsGoToEpx() {
  switchPanel('daily-sales');
  setTimeout(() => {
    // Not smooth: the panel scrolls inside main-content rather than the window,
    // and an animated scroll there was measured going nowhere at all. A jump
    // that lands beats a glide that does not.
    const el = document.getElementById('epx-report');
    if (el) el.scrollIntoView({ block: 'center' });
  }, 60);
}

let stYear = null, stQuarter = null;
function stSetView(y, q) {
  stYear = parseInt(y, 10); stQuarter = parseInt(q, 10);
  renderSalesTaxPanel();
}

function renderSalesTaxPanel() {
  const el = document.getElementById('sales-tax-content');
  if (!el) return;
  if (stYear == null) stYear = appData.activeYear;
  if (stQuarter == null) stQuarter = Math.floor(new Date().getMonth() / 3);

  const r = dsTaxReport(stYear, stQuarter);
  const r2 = n => Math.round(n * 100) / 100;
  const expected = r2(r.tot.checkedTaxable * bbTaxRate());
  // Only RECORDED tax is compared. A derived figure is the same arithmetic the
  // comparison applies, so including it on one side and its sales on neither
  // would report an overage of exactly itself.
  const gap = r2((r.tot.tax - r.tot.derivedTax) - expected);
  const label0 = id => (dsChannels().find(c => c.id === id) || {}).label || id;
  const qRange = (y, i) => {
    const ms = DS_QUARTERS[i].months;
    const a = ms[0], b = ms[ms.length - 1];
    return `${MONTHS_SHORT[a[1]]} ${y + a[0]} – ${MONTHS_SHORT[b[1]]} ${y + b[0]}`;
  };
  const label = id => (dsChannels().find(c => c.id === id) || {}).label || id;
  const modeSel = id => {
    const m = dsTaxMode(dsChannels().find(c => c.id === id) || { id });
    return `<select onchange="dsSetTaxMode('${jsArg(id)}', this.value)"
              style="font-size:0.68rem;border:1px solid var(--border);border-radius:4px;padding:2px 4px;background:var(--surface);font-family:Inter,sans-serif">
      <option value="detail" ${m === 'detail' ? 'selected' : ''}>per order</option>
      <option value="all" ${m === 'all' ? 'selected' : ''}>all taxable</option>
      <option value="exempt" ${m === 'exempt' ? 'selected' : ''}>all exempt</option>
    </select>`;
  };

  el.innerHTML = `
    <div class="staging-controls">
      <div class="form-group" style="min-width:110px"><label>Year</label>
        <select onchange="stSetView(this.value, ${stQuarter})">
          ${(appData.years || []).map(y => `<option value="${y}" ${y === stYear ? 'selected' : ''}>${y}</option>`).join('')}
        </select></div>
      <div class="form-group" style="min-width:210px"><label>Quarter</label>
        <select onchange="stSetView(${stYear}, this.value)">
          ${DS_QUARTERS.map((q, i) => `<option value="${i}" ${i === stQuarter ? 'selected' : ''}>Q${i + 1} — ${qRange(stYear, i)}</option>`).join('')}
        </select></div>
      <div style="align-self:flex-end;font-size:0.72rem;color:var(--mist)">
        New York's quarters, not calendar ones
      </div>
    </div>

    <div class="kpi-row">
      <div class="kpi-card revenue"><div class="kpi-label">Taxable sales</div>
        <div class="kpi-value">${fmt(r.tot.taxable)}</div>
        <div class="kpi-sub">what the filing asks for</div></div>
      <div class="kpi-card cogs"><div class="kpi-label">Exempt sales</div>
        <div class="kpi-value">${fmt(r.tot.exempt)}</div>
        <div class="kpi-sub">${r.tips ? 'incl. ' + fmt(r.tips) + ' tips' : 'house accounts, wire, tips'}</div></div>
      <div class="kpi-card profit"><div class="kpi-label">Tax collected</div>
        <div class="kpi-value">${fmt(r.tot.tax)}</div>
        <div class="kpi-sub">${[
          r.tot.checkedTaxable > 0.005
            ? `expected ${fmt(expected)} on ${fmt(r.tot.checkedTaxable)} checkable`
            : '',
          r.tot.derivedTax > 0.005
            ? `incl. ${fmt(r.tot.derivedTax)} worked out`
            : ''
        ].filter(Boolean).join(' · ') || 'nothing to check against'}</div></div>
    </div>

    ${r.tot.uncheckedTaxable ? `
      <div style="margin-bottom:16px;padding:10px;border-radius:6px;background:var(--paper);border:1px solid var(--border)">
        <strong style="font-size:0.8rem">${fmt(r.tot.uncheckedTaxable)} of taxable sales have no tax recorded against them</strong>
        <div style="font-size:0.75rem;color:var(--ink-soft);margin-top:4px">
          ${r.tot.uncheckedChannels.map(id => `<div style="margin-bottom:3px">
              <strong>${escHtml(label0(id))}</strong> ${fmt(r.byChannel[id].uncheckedTaxable)}</div>`).join('')}
          These are set to read the tax per order, and some days carry a taxable figure with no tax
          beside it. They still belong in the filing exactly as they stand — it is only the check
          below they are out of. At ${(bbTaxRate() * 100).toFixed(3)}% they would account for about
          ${fmt(r.tot.uncheckedTaxable * bbTaxRate())} of tax.
        </div>
      </div>` : ''}

    ${r.tot.derivedTax > 0.005 ? `
      <div style="margin-bottom:16px;font-size:0.74rem;color:var(--ink-soft);
                  padding:8px 10px;border-left:2px solid var(--border)">
        ${fmt(r.tot.derivedTax)} of the tax above is worked out from the sales rather than read off a
        day — ${r.tot.derivedChannels.map(id =>
          `${escHtml(label0(id))} ${fmt(r.byChannel[id].derivedTaxable)}`).join(', ')}.
        ${r.tot.derivedChannels.length === 1 ? 'That channel is' : 'Those channels are'} set to
        <em>all taxable</em>, so the tax is ${(bbTaxRate() * 100).toFixed(3)}% of the sale and there is no
        second figure to check it against. Nothing needs entering; a figure typed on a day wins over this one.
      </div>` : ''}

    ${r.tot.unknown ? `
      <div style="margin-bottom:16px;padding:10px;border-radius:6px;background:#fff3cd;border:1px solid #ffc107">
        <strong style="font-size:0.8rem">${fmt(r.tot.unknown)} of sales are unclassified</strong>
        <div style="font-size:0.75rem;color:var(--ink-soft);margin-top:4px">
          These channels are set to read the taxable split from each order, but no split was recorded —
          months entered by hand before the FloraNext import. They are left out of both columns rather than
          guessed at. Either import that period, or set the channel below to “all taxable”.
        </div>
      </div>` : ''}

    ${Math.abs(gap) > 1 ? `
      <div style="margin-bottom:16px;padding:10px;border-radius:6px;background:${Math.abs(gap) > 25 ? 'var(--red-light);border:1px solid var(--red)' : 'var(--paper);border:1px solid var(--border)'}">
        <strong style="font-size:0.8rem">Collected is ${gap > 0 ? 'over' : 'under'} expected by ${fmt(Math.abs(gap))}</strong>
        <div style="font-size:0.75rem;color:var(--ink-soft);margin-top:4px">
          Expected is taxable sales at ${(bbTaxRate() * 100).toFixed(3)}%. Small differences are rounding on each
          order; a large one means something is on the wrong side of the taxable line.
        </div>
      </div>` : ''}

    <div class="ledger-wrap">
      <div class="ledger-header"><h3>By channel</h3></div>
      <div class="staging-table-wrap">
        <table>
          <thead><tr><th>Channel</th><th>Taxable split</th><th style="text-align:right">Sales</th>
            <th style="text-align:right">Taxable</th><th style="text-align:right">Exempt</th>
            <th style="text-align:right">Unclassified</th><th style="text-align:right">Tax collected</th></tr></thead>
          <tbody>
            ${Object.keys(r.byChannel).sort((a, b) => r.byChannel[b].sales - r.byChannel[a].sales).map(id => {
              const b = r.byChannel[id];
              return `<tr>
                <td><strong>${escHtml(label(id))}</strong></td>
                <td>${modeSel(id)}</td>
                <td style="text-align:right">${fmt(b.sales)}</td>
                <td style="text-align:right" class="${b.taxable ? 'amount-in' : ''}">${b.taxable ? fmt(b.taxable) : '—'}</td>
                <td style="text-align:right;color:var(--mist)">${b.exempt ? fmt(b.exempt) : '—'}</td>
                <td style="text-align:right;color:${b.unknown ? 'var(--red)' : 'var(--mist)'}">${b.unknown ? fmt(b.unknown) : '—'}</td>
                <td style="text-align:right">${b.tax ? fmt(b.tax) : '—'}</td>
              </tr>`;
            }).join('')}
            ${r.tips ? `<tr><td><strong>Tips</strong></td><td style="font-size:0.7rem;color:var(--mist)">never taxable</td>
              <td style="text-align:right">${fmt(r.tips)}</td><td style="text-align:right">—</td>
              <td style="text-align:right;color:var(--mist)">${fmt(r.tips)}</td>
              <td style="text-align:right">—</td><td style="text-align:right">—</td></tr>` : ''}
            <tr style="font-weight:600;border-top:2px solid var(--blue-light)">
              <td>Total</td><td></td>
              <td style="text-align:right">${fmt(r.tot.sales)}</td>
              <td style="text-align:right" class="amount-in">${fmt(r.tot.taxable)}</td>
              <td style="text-align:right">${fmt(r.tot.exempt)}</td>
              <td style="text-align:right;color:${r.tot.unknown ? 'var(--red)' : 'var(--mist)'}">${r.tot.unknown ? fmt(r.tot.unknown) : '—'}</td>
              <td style="text-align:right">${fmt(r.tot.tax)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="ledger-wrap" style="margin-top:16px">
      <div class="ledger-header"><h3>By month</h3></div>
      <table>
        <thead><tr><th>Month</th><th style="text-align:right">Sales</th><th style="text-align:right">Taxable</th>
          <th style="text-align:right">Exempt</th><th style="text-align:right">Tax collected</th>
          <th style="text-align:right">Expected</th></tr></thead>
        <tbody>
          ${r.months.map(({ y, m }) => {
            const b = r.byMonth[`${y}-${m}`];
            const exp = r2(b.taxable * bbTaxRate());
            return `<tr>
              <td><strong>${MONTHS_SHORT[m]} ${y}</strong></td>
              <td style="text-align:right">${fmt(b.sales)}</td>
              <td style="text-align:right">${fmt(b.taxable)}</td>
              <td style="text-align:right;color:var(--mist)">${fmt(b.exempt)}</td>
              <td style="text-align:right">${fmt(b.tax)}${(() => {
                if (Math.abs(b.derivedTax) <= 0.005) return '';
                // "incl. $89.02 worked out" beside $89.02 reads like a second
                // figure. Where the whole month is derived, say so plainly.
                const all = Math.abs(b.derivedTax - b.tax) <= 0.005;
                const note = all ? 'worked out' : `incl. ${fmt(b.derivedTax)} worked out`;
                return ` <span style="font-size:0.65rem;color:var(--mist)" title="${
                  escHtml(fmt(b.derivedTax) + ' of this is worked out from the sales at ' +
                          (bbTaxRate() * 100).toFixed(3) + '%, not recorded on the day')
                }">${note}</span>`;
              })()}</td>
              <td style="text-align:right;color:var(--mist)">${fmt(exp)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>

    ${typeof stJurisdictionHtml === 'function' ? stJurisdictionHtml(stYear, stQuarter) : ''}

    <p style="font-size:0.72rem;color:var(--mist);margin-top:12px">
      Figures come from the Daily Sales book. Sales are tax-exclusive throughout; collected tax is
      recorded but never counted as revenue, since it is owed to New York State.
    </p>
  `;
}

// ============================================================
// USING THE DAY BOOK AS REVENUE
// ============================================================
// A single switch-over month, stored as 'YYYY-MM'. From it onwards calcMonth()
// takes revenue from here and stops counting bank credits, which are
// settlements of sales already recorded. Expressed as a start month rather
// than a list, so months that do not exist yet are covered without anyone
// remembering to switch them on.
//
// Deliberately kept as one setting and nothing else: no transaction is
// rewritten, marked or deleted, so clearing it restores the previous
// behaviour exactly. That matters for a change to somebody's books.

function dsRevenueMonth(year, month) {
  const from = appData.dailyRevenueFrom;
  if (!from) return false;
  const m = String(from).match(/^(\d{4})-(\d{1,2})$/);
  if (!m) return false;
  const fy = +m[1], fm = +m[2] - 1;
  return year > fy || (year === fy && month >= fm);
}

// What each month of a year looks like before and after the switch.
function dsRevenueComparison(year) {
  // getTransactions lives in ledger.js. Both load in the browser, but a render
  // path that throws when one script is missing takes the whole panel with it,
  // so the comparison degrades to "no deposits known" instead.
  const readTxs = (y, m) => (typeof getTransactions === 'function' ? getTransactions(y, m) : []) || [];
  const rows = [];
  for (let m = 0; m < 12; m++) {
    const txs = readTxs(year, m).filter(t => !t._vault);
    const deposits = txs.filter(t => t.category === 'Revenue' && t.type === 'in');
    const fromBank = deposits.reduce((s, t) => s + t.amount, 0);
    const fromDayBook = dsMonthTotals(year, m).revenue;
    rows.push({
      month: m, label: MONTHS_SHORT[m],
      fromBank, fromDayBook, deposits: deposits.length,
      diff: Math.round((fromDayBook - fromBank) * 100) / 100,
      active: dsRevenueMonth(year, m),
    });
  }
  return rows;
}

function dsSetRevenueFrom(value) {
  appData.dailyRevenueFrom = value || null;
  saveData();
  renderDailySalesPanel();
  notify(value ? `Revenue now comes from the day book from ${value} onwards`
               : 'Revenue is back to being counted from bank deposits');
}

function dsRevenueHtml() {
  const year = dsViewYear == null ? appData.activeYear : dsViewYear;
  const rows = dsRevenueComparison(year);
  const anyData = rows.some(r => r.fromDayBook || r.fromBank);
  if (!anyData) return '';
  const from = appData.dailyRevenueFrom || '';
  const totalBank = rows.reduce((s, r) => s + r.fromBank, 0);
  const totalBook = rows.reduce((s, r) => s + r.fromDayBook, 0);

  return `
    <div class="staging-area" style="margin-top:16px">
      <h3>Revenue source — ${year}</h3>
      <p style="color:var(--mist);font-size:0.75rem;margin-bottom:10px">
        Bank deposits are net of Stripe's fees and include collected sales tax, so they understate and
        overstate revenue at the same time. The day book records what was earned, excluding tax.
        Switching over also stops bank credits counting, since they settle sales already recorded here.
        Nothing is rewritten — clearing this puts everything back.
      </p>
      <div class="staging-table-wrap">
        <table>
          <thead><tr><th>Month</th><th style="text-align:right">From deposits</th>
            <th style="text-align:right">From day book</th><th style="text-align:right">Difference</th><th></th></tr></thead>
          <tbody>
            ${rows.filter(r => r.fromBank || r.fromDayBook).map(r => `
              <tr>
                <td><strong>${r.label}</strong></td>
                <td style="text-align:right;color:var(--mist)">${r.fromBank ? fmt(r.fromBank) : '—'}</td>
                <td style="text-align:right" class="${r.fromDayBook ? 'amount-in' : ''}">${r.fromDayBook ? fmt(r.fromDayBook) : '—'}</td>
                <td style="text-align:right;font-size:0.78rem;color:${r.diff > 0 ? 'var(--green)' : r.diff < 0 ? 'var(--red)' : 'var(--mist)'}">
                  ${r.fromBank && r.fromDayBook ? (r.diff > 0 ? '+' : '') + fmt(r.diff) : ''}</td>
                <td style="font-size:0.7rem;color:var(--mist)">${r.active ? 'day book' : (r.deposits ? r.deposits + ' deposits' : '')}</td>
              </tr>`).join('')}
            <tr style="font-weight:600;border-top:2px solid var(--blue-light)">
              <td>Year</td>
              <td style="text-align:right;color:var(--mist)">${fmt(totalBank)}</td>
              <td style="text-align:right" class="amount-in">${fmt(totalBook)}</td>
              <td style="text-align:right">${totalBank && totalBook ? (totalBook - totalBank > 0 ? '+' : '') + fmt(totalBook - totalBank) : ''}</td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div style="margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        ${from
          ? `<span style="font-size:0.8rem">Day book is the revenue source from <strong>${escHtml(from)}</strong> onwards.</span>
             <button class="btn btn-outline btn-sm" onclick="dsSetRevenueFrom('')">Undo — go back to deposits</button>`
          : `<button class="btn btn-primary" onclick="dsSetRevenueFrom('${year}-01')">Use the day book for ${year} onwards</button>
             <span style="font-size:0.72rem;color:var(--mist)">Earlier years are left exactly as they are.</span>`}
      </div>
    </div>`;
}


// ============================================================
// WHEN A DEFERRED SALE WAS ACTUALLY DELIVERED
// ============================================================
// FloraNext stamps a house-account row's Order Date with the date the PAYMENT
// arrived. That is why the export contains orders delivered before they were
// ordered: Westchester Funeral Home has deliveries dated 1 March against an
// order date of 9 May. An order cannot be delivered two months before it
// exists, so where the delivery date is the earlier of the two, the order date
// is a payment date and the delivery date is when the sale really happened.
//
// The day book still records the sale where FloraNext puts it. That is what the
// exports, the deposits and the filed sales tax returns all agree on, and moving
// it would put the books out of step with every one of them.
//
// What is recorded ALONGSIDE is how much of each month belongs to an earlier
// one. That is enough to draw the year on a delivery basis without a single
// stored figure changing -- a view, not an accounting change.
//
// Nothing is attributed earlier than the day book's own start: before that the
// year is on the deposit basis and filed, and the question does not apply.
function dsDeferrals() {
  if (!appData.deferrals) appData.deferrals = {};
  return appData.deferrals;
}

// Which month a sale was DELIVERED in, when that differs from the month its
// payment cleared -- null when they are the same. This measures the gap; it
// never decides where the sale is booked. House-account work is delivered
// weeks before the account settles, and the books follow FloraNext in counting
// it when the payment cleared. The delivered basis is a view, not a move.
function dsDeliveredMonth(orderIso, deliveryIso) {
  if (!deliveryIso || !orderIso || deliveryIso >= orderIso) return null;
  const from = appData.dailyRevenueFrom;
  if (from && deliveryIso < from + '-01') return null;
  return `${+deliveryIso.slice(0, 4)}-${+deliveryIso.slice(5, 7) - 1}`;
}

// Revenue by month with the deferrals put back where they were delivered.
function dsRevenueByDelivery(key) {
  const d = dsDeferrals()[key];
  return dsMonthTotals(...key.split('-').map(Number)).revenue + (d || 0);
}

// ============================================================
// IMPORT A FLORANEXT EXPORT
// ============================================================
// FloraNext's Sales Report exports one row per order, with the figures needed
// to fill the day book exactly. Verified against 2 Jan 2026: the eleven orders
// that day give 1,110.49, matching the figure already in the book to the penny.
//
//   sales   = Grand Total - Tax - Tips      (what the owner has always recorded)
//   tips    = Tips                          (kept by the business, so revenue,
//                                            but entered on its own line)
//   taxable = Product + Delivery + Wire Out Fee + Markup - Discount
//
// Delivery and wire fees are taxable; tips are not. Every order in the 2026
// export reconciles on both counts.
//
// WHICH ROWS COUNT
//
// "House Account Payment" rows ARE orders, not payments against orders. Their
// order numbers appear nowhere else -- 210 of them, none overlapping a Sale --
// so excluding them on the strength of the label would silently lose $29,684
// across 2026, and the shop's largest accounts with it. This is the same trap
// the original FloraNext history import fell into.
//
// Refunds and Adjustments do share order numbers with Sales, which is correct:
// they are reversals carried as negatives, and both rows belong.
//
// Proposals are included because the owner's own records include them: matching
// the day book day by day, all-types-including-proposals fits 179 of 216 days,
// against 135 for sales alone.
const FN_TYPES = new Set(['Sale', 'House Account Payment', 'Refund', 'Adjustment', 'proposal']);

// Order Method -> channel. Kept granular deliberately: collapsing columns later
// is arithmetic, splitting a combined one is impossible -- which is exactly why
// 2023-2025 is stuck as a single combined figure.
const FN_METHOD_CHANNEL = {
  'phone': 'phone',
  'walk-in': 'counter',
  'website': 'web',
  'subscription / standing order': 'standing',
  'florist-to-florist': 'wire',
  '': 'events',                       // proposals carry no order method
};

const FN_MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
                    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function fnParseDate(s) {
  const m = String(s || '').trim().match(/^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s*(\d{4})$/);
  if (!m) return null;
  const mo = FN_MONTHS[m[1].toLowerCase()];
  if (mo === undefined) return null;
  return { y: +m[3], m: mo, d: +m[2] };
}

const fnIso = dt =>
  `${dt.y}-${String(dt.m + 1).padStart(2, '0')}-${String(dt.d).padStart(2, '0')}`;

const fnMoney = v => {
  const n = parseFloat(String(v == null ? '' : v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

let fnImport = null;

function fnLoadExport(evt) {
  const file = evt.target.files && evt.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    try { fnBuildImport(String(e.target.result)); }
    catch (err) { notify('Could not read that export: ' + (err && err.message || err), true); }
  };
  reader.onerror = () => notify('Could not read that file', true);
  reader.readAsText(file);
  evt.target.value = '';
}

function fnBuildImport(text) {
  const rows = parseDelimited(text);          // shared with the statement importer
  if (rows.length < 2) { notify('That file had no rows', true); return; }
  const head = rows[0].map(h => String(h).replace(/^﻿/, '').trim().toLowerCase());
  const col = name => head.indexOf(name);
  const need = ['order date', 'grand total', 'tax', 'tips', 'order method', 'transaction type'];
  const missing = need.filter(n => col(n) < 0);
  if (missing.length) {
    notify('That does not look like a FloraNext export — missing: ' + missing.join(', '), true);
    return;
  }
  const iDate = col('order date'), iGrand = col('grand total'), iTax = col('tax'),
        iTips = col('tips'), iMethod = col('order method'), iType = col('transaction type'),
        // NOT col('delivery'), which is the delivery CHARGE.
        iDelivDate = col('delivery date'),
        iProd = col('product total'), iDeliv = col('delivery'), iWire = col('wire out fee'),
        iMark = col('product markup'), iDisc = col('discount');

  const days = {};            // 'y-m' -> { day -> { ch -> {s,t,x}, _tips } }
  const skipped = {};
  const methods = {};
  let counted = 0, minD = null, maxD = null, deferred = 0;
  const defer = {};

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || !(r[iDate] || '').trim()) continue;
    const type = String(r[iType] || '').trim();
    if (!FN_TYPES.has(type)) { skipped[type || '(blank)'] = (skipped[type || '(blank)'] || 0) + 1; continue; }
    const dt = fnParseDate(r[iDate]);
    if (!dt) { skipped['unreadable date'] = (skipped['unreadable date'] || 0) + 1; continue; }
    let deliveredIn = null;
    if (iDelivDate >= 0) {
      const dd = fnParseDate(r[iDelivDate]);
      if (dd) deliveredIn = dsDeliveredMonth(fnIso(dt), fnIso(dd));
    }

    const method = String(r[iMethod] || '').trim().toLowerCase();
    const ch = FN_METHOD_CHANNEL[method];
    if (!ch) { skipped['order method "' + (r[iMethod] || '') + '"'] = (skipped['order method "' + (r[iMethod] || '') + '"'] || 0) + 1; continue; }
    methods[method] = (methods[method] || 0) + 1;

    const grand = fnMoney(r[iGrand]), tax = fnMoney(r[iTax]), tips = fnMoney(r[iTips]);
    // Discount is exported ALREADY NEGATIVE, so it is added, not subtracted.
    // Subtracting it added discounts to the taxable base instead of removing
    // them, which made taxable exceed sales and produced negative exempt totals.
    // With the right sign the identity closes to the cent across the year:
    // taxable + nontaxable delivery = grand - tax - tips.
    const taxable = fnMoney(r[iProd]) + fnMoney(r[iDeliv]) + fnMoney(r[iWire])
                  + fnMoney(r[iMark]) + fnMoney(r[iDisc]);

    const key = `${dt.y}-${dt.m}`;
    // Measured, never moved: the sale stays in the month the payment cleared.
    if (deliveredIn && deliveredIn !== key) {
      const amt = grand - tax - tips + tips;
      defer[key] = (defer[key] || 0) - amt;
      defer[deliveredIn] = (defer[deliveredIn] || 0) + amt;
      deferred++;
    }
    if (!days[key]) days[key] = {};
    if (!days[key][dt.d]) days[key][dt.d] = {};
    const day = days[key][dt.d];
    if (!day[ch]) day[ch] = { s: 0, t: 0, x: 0 };
    // An order that was charged no tax is exempt, however taxable its contents
    // look: house accounts are the bulk of it here, and they carry a full
    // product total against zero tax. Counting their base as taxable inflates
    // the figure the filing asks for -- by $29.5k across 2026, which is the
    // house account total almost exactly. Refunds carry negative tax, so the
    // test is on magnitude.
    const taxed = Math.abs(tax) > 0.005;
    day[ch].s += grand - tax - tips;
    day[ch].t += tax;
    day[ch].x += taxed ? taxable : 0;
    day._tips = (day._tips || 0) + tips;

    counted++;
    const iso = `${dt.y}-${String(dt.m + 1).padStart(2, '0')}-${String(dt.d).padStart(2, '0')}`;
    if (!minD || iso < minD) minD = iso;
    if (!maxD || iso > maxD) maxD = iso;
  }

  fnFinishImport(days, { skipped, methods, counted, minD, maxD, mode: 'export', deferred, defer });
}

// Rounding, the change list and the channel totals are the same whichever
// FloraNext report the days were read from, so both importers finish here.
function fnFinishImport(days, meta) {
  // Round once, at the end, so a month of additions cannot drift.
  const round2 = n => Math.round(n * 100) / 100;
  Object.values(days).forEach(month => Object.values(month).forEach(day => {
    Object.keys(day).forEach(k => {
      if (k === '_tips') { day._tips = round2(day._tips); return; }
      day[k].s = round2(day[k].s); day[k].t = round2(day[k].t); day[k].x = round2(day[k].x);
    });
    if (!day._tips) delete day._tips;
  }));

  // What would change? Compare against the FloraNext-side channels already held.
  const fnChannels = dsFnIds();
  const changes = [];
  Object.keys(days).forEach(key => {
    Object.keys(days[key]).forEach(d => {
      const now = ((appData.dailySales || {})[key] || {})[d] || {};
      const had = Object.keys(now).filter(k => fnChannels.has(k))
        .reduce((s, k) => s + dsNum((now[k] || {}).s), 0) + dsNum(now._tips);
      const will = Object.keys(days[key][d]).filter(k => k !== '_tips')
        .reduce((s, k) => s + days[key][d][k].s, 0) + (days[key][d]._tips || 0);
      if (Math.abs(had - will) > 0.02) changes.push({ key, d, had: round2(had), will: round2(will) });
      // A pasted daily report carries no order method. Applying one over a day
      // already split six ways would collapse detail that cannot be rebuilt --
      // splitting a combined figure back out is impossible, which is exactly
      // why 2023-2025 is stuck as one column. Worth saying before, not after.
      if (meta.mode === 'daily' && Object.keys(now).some(k => k !== 'fn' && fnChannels.has(k)))
        (meta.collapses || (meta.collapses = [])).push({ key, d });
    });
  });

  const totals = {};
  Object.values(days).forEach(month => Object.values(month).forEach(day =>
    Object.keys(day).forEach(k => {
      if (k === '_tips') { totals._tips = (totals._tips || 0) + day._tips; return; }
      totals[k] = (totals[k] || 0) + day[k].s;
    })));

  fnImport = Object.assign({ days, totals, changes }, meta);
  renderDailySalesPanel();
}

function fnApplyImport() {
  if (!fnImport) return;
  if (!appData.dailySales) appData.dailySales = {};
  const fnChannels = new Set(Object.values(FN_METHOD_CHANNEL).concat(['fn']));
  let n = 0;
  Object.keys(fnImport.days).forEach(key => {
    if (!appData.dailySales[key]) appData.dailySales[key] = {};
    Object.keys(fnImport.days[key]).forEach(d => {
      const src = fnImport.days[key][d];
      const day = appData.dailySales[key][d] || (appData.dailySales[key][d] = {});
      // Replace every FloraNext-side channel for that day, so a re-import is a
      // correction rather than an addition. Cash, EPX and Venmo are typed by
      // hand and are never touched.
      Object.keys(day).forEach(k => { if (fnChannels.has(k)) delete day[k]; });
      Object.keys(src).forEach(k => {
        if (k === '_tips') { day._tips = src._tips; return; }
        day[k] = { s: src[k].s, t: src[k].t, x: src[k].x };
      });
      if (!src._tips) delete day._tips;
      n++;
    });
  });
  // Any channel the export produced must exist AND be active. Reactivating
  // matters as much as adding: 'web' already exists as a retired channel from
  // the days when FloraNext could not be split, so only adding the missing ones
  // would file every website sale under a channel still marked retired.
  const LABEL = { fn: 'FloraNext', phone: 'Phone', counter: 'Walk-in', web: 'Website',
                  standing: 'Standing', wire: 'Wire out', events: 'Events' };
  Object.keys(fnImport.totals).forEach(id => {
    if (id === '_tips') return;
    const existing = dsChannels().find(c => c.id === id);
    if (existing) existing.active = true;
    else dsChannels().push({ id, label: LABEL[id] || id, active: true });
  });
  // Replace the deferral figures for every month this import touched, so a
  // re-import corrects them rather than adding to them -- the same rule the
  // day book itself follows.
  if (fnImport.defer) {
    const d = dsDeferrals();
    Object.keys(fnImport.days).forEach(k => { delete d[k]; });
    Object.keys(fnImport.defer).forEach(k => { delete d[k]; });
    Object.keys(fnImport.defer).forEach(k => {
      const v = Math.round(fnImport.defer[k] * 100) / 100;
      if (Math.abs(v) > 0.005) d[k] = v;
    });
  }

  // The combined pre-split channel has no place in the years now split out --
  // unless the import IS the combined figure, which a pasted daily report is.
  const daily = fnImport.mode === 'daily';
  const fn = dsChannels().find(c => c.id === 'fn');
  if (fn && !daily) fn.active = false;

  // Recorded per month, not per import: one export can span several, and the
  // question the next morning is about a month, not about a file.
  Object.keys(fnImport.days).forEach(key => {
    dsMarkDone(key, 'fn', { days: Object.keys(fnImport.days[key]).length,
                            mode: daily ? 'pasted report' : 'export' });
  });

  fnImport = null;
  saveData();
  renderDailySalesPanel();
  notify(`Imported ${n} days from the ${daily ? 'pasted report' : 'FloraNext export'}`);
}

function fnDismissImport() { fnImport = null; renderDailySalesPanel(); }

// ============================================================
// PASTE THE DAILY SALES REPORT
// ============================================================
// A different document from the Sales Report export above, copied straight off
// the FloraNext page. It has no Order Method and no Transaction Type, is grouped
// by payment type instead, and splits products and delivery each into taxable
// and nontaxable. Without an order method the six-way split cannot be rebuilt,
// so a pasted day fills the combined 'fn' channel.
//
// It states its own Total Amount, Taxes, Tips and Total Transactions. Those are
// checked against the rows actually parsed and shown before anything is written:
// a copy can lose lines to a scroll region or a half-made selection, and a
// silently short day is indistinguishable from a quiet one.

// parseDelimited picks its delimiter from the first line, which here holds a
// single tab -- so it would choose commas and swallow the whole table into one
// column. This report is tab separated, full stop.
function fnDailyCells(text) {
  return String(text).split(/\r?\n/)
    .map(l => l.split('\t').map(c => c.trim()))
    .filter(r => r.some(c => c !== ''));
}

// The table repeats its headings once per payment type, so the mapping is
// rebuilt every time a heading row comes past rather than found once.
function fnDailyHeaderMap(row) {
  const h = row.map(c => String(c).replace(/^﻿/, '').trim().toLowerCase());
  const at = n => h.indexOf(n);
  if (at('order date') < 0 || at('grand total') < 0) return null;
  return { date: at('order date'), deliv: at('delivery date'),
           grand: at('grand total'), tax: at('tax'),
           tips: at('tips'), prodT: at('taxable products'),
           delivT: at('taxable delivery'), wire: at('wire fee'),
           markup: at('product markup'), disc: at('discounts'), id: at('order id') };
}

function fnBuildDaily(text) {
  const rows = fnDailyCells(text);
  if (!rows.length) { notify('Nothing to read in that paste', true); return; }

  const summary = {};
  const noteSummary = (label, val) => {
    label = String(label).replace(/:\s*$/, '').trim().toLowerCase();
    val = String(val).trim();
    if (label && /^-?\$?[\d,]+(\.\d+)?$/.test(val)) summary[label] = fnMoney(val);
  };

  let map = null;
  const days = {}, skipped = {};
  let counted = 0, minD = null, maxD = null, deferred = 0;
  let sumGrand = 0, sumTax = 0, sumTips = 0, worstTax = null;
  const defer = {};

  rows.forEach(r => {
    const hdr = fnDailyHeaderMap(r);
    if (hdr) { map = hdr; return; }

    // 'Taxable Products:\t$100.00' and 'Total Amount\t$121.38' are two cells;
    // 'Subtotal: $121.38' is one. Take both shapes.
    if (r.length >= 2) noteSummary(r[0], r[1]);
    else if (r[0].indexOf(':') > 0) {
      const i = r[0].indexOf(':');
      noteSummary(r[0].slice(0, i), r[0].slice(i + 1));
    }

    if (!map) return;
    const dt = fnParseDate(r[map.date]);
    if (!dt) return;
    let deliveredIn = null;
    if (map.deliv >= 0) {
      const dd = fnParseDate(r[map.deliv]);
      if (dd) deliveredIn = dsDeliveredMonth(fnIso(dt), fnIso(dd));
    }

    const pick  = i => (i >= 0 ? fnMoney(r[i]) : 0);
    const grand = pick(map.grand), tax = pick(map.tax), tips = pick(map.tips);
    // Discounts come through already negative, as in the Sales Report export.
    // If this report ever differs, the per-order tax check below is what shows
    // it: a flipped sign moves the taxable base off the tax that was charged.
    const taxable = pick(map.prodT) + pick(map.delivT) + pick(map.wire)
                  + pick(map.markup) + pick(map.disc);
    const taxed = Math.abs(tax) > 0.005;
    if (taxed) {
      const diff = Math.abs(taxable * bbTaxRate() - tax);
      if (!worstTax || diff > worstTax.diff)
        worstTax = { diff, id: map.id >= 0 ? r[map.id] : '', taxable, tax };
    }

    const key = `${dt.y}-${dt.m}`;
    if (deliveredIn && deliveredIn !== key) {
      defer[key] = (defer[key] || 0) - (grand - tax);
      defer[deliveredIn] = (defer[deliveredIn] || 0) + (grand - tax);
      deferred++;
    }
    if (!days[key]) days[key] = {};
    if (!days[key][dt.d]) days[key][dt.d] = {};
    const day = days[key][dt.d];
    if (!day.fn) day.fn = { s: 0, t: 0, x: 0 };
    day.fn.s += grand - tax - tips;
    day.fn.t += tax;
    day.fn.x += taxed ? taxable : 0;
    day._tips = (day._tips || 0) + tips;

    sumGrand += grand; sumTax += tax; sumTips += tips;
    counted++;
    const iso = `${dt.y}-${String(dt.m + 1).padStart(2, '0')}-${String(dt.d).padStart(2, '0')}`;
    if (!minD || iso < minD) minD = iso;
    if (!maxD || iso > maxD) maxD = iso;
  });

  if (!counted) {
    notify('No order rows found. Copy the report including the column headings — '
         + 'Order ID, Order Date, … Grand Total.', true);
    return;
  }

  const r2 = n => Math.round(n * 100) / 100;
  const check = {
    orders:  { ours: counted,       theirs: summary['total transactions'] },
    amount:  { ours: r2(sumGrand),  theirs: summary['total amount'] },
    tax:     { ours: r2(sumTax),    theirs: summary['taxes'] },
    tips:    { ours: r2(sumTips),   theirs: summary['tips'] },
    worstTax,
  };
  fnFinishImport(days, { skipped, methods: {}, counted, minD, maxD, mode: 'daily', check, deferred, defer });
}

function fnLoadPaste() {
  const el = document.getElementById('fn-paste');
  const text = el ? el.value : '';
  if (!String(text).trim()) { notify('Nothing pasted yet', true); return; }
  try { fnBuildDaily(text); }
  catch (err) { notify('Could not read that paste: ' + (err && err.message || err), true); }
}

function fnImportHtml() {
  if (!fnImport) {
    return `
      <div class="staging-area" style="margin-top:16px">
        <h3>Import a FloraNext export</h3>
        <p style="color:var(--mist);font-size:0.75rem;margin-bottom:10px">
          Takes the Sales Report CSV straight from FloraNext, for a single day or any date range.
          Sales, tax and tips are read per order and split by how the order was taken.
          Cash, EPX and Venmo are never touched. Nothing is written until you approve it.
        </p>
        <button class="btn btn-outline" onclick="document.getElementById('fn-export-file').click()">📂 Choose export</button>
        <input type="file" id="fn-export-file" accept=".csv,.txt" style="display:none" onchange="fnLoadExport(event)">

        <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border)">
          <strong style="font-size:0.82rem">Or paste the Daily Sales Report</strong>
          <p style="color:var(--mist);font-size:0.75rem;margin:4px 0 8px">
            Select the report on screen in FloraNext, copy it, and paste it here — headings
            included. Its totals are checked against the rows read before anything is written.
            The screen report carries no order method, so a pasted day fills the combined
            <em>FloraNext</em> line; only the export can split phone, website and walk-in.
          </p>
          <textarea id="fn-paste" placeholder="Paste the report here…"></textarea>
          <button class="btn btn-outline" style="margin-top:6px" onclick="fnLoadPaste()">Read pasted report</button>
        </div>
      </div>`;
  }
  const { totals, skipped, counted, minD, maxD, changes, mode, check, collapses, deferred } = fnImport;
  const dayCount = Object.values(fnImport.days).reduce((s, m) => s + Object.keys(m).length, 0);
  const chanLabel = id => (dsChannels().find(c => c.id === id) || {}).label
    || ({ phone: 'Phone', counter: 'Walk-in', web: 'Website', standing: 'Standing',
          wire: 'Wire out', events: 'Events' })[id] || id;
  const grand = Object.keys(totals).filter(k => k !== '_tips').reduce((s, k) => s + totals[k], 0);

  // A paste is the one import that can silently arrive short — a scroll region,
  // a half-made selection — so it is reconciled against the figures the report
  // states about itself, and the answer is shown whether it agrees or not.
  const checkRows = !check ? [] : [
    ['Orders',       check.orders.ours, check.orders.theirs, false],
    ['Total amount', check.amount.ours, check.amount.theirs, true],
    ['Tax',          check.tax.ours,    check.tax.theirs,    true],
    ['Tips',         check.tips.ours,   check.tips.theirs,   true],
  ].filter(x => x[2] !== undefined);
  const checkOff = checkRows.filter(x => Math.abs(x[1] - x[2]) > 0.02);
  const checkHtml = !checkRows.length ? '' : `
    <div style="margin-top:12px;padding:10px;border-radius:6px;
                background:${checkOff.length ? '#fff3cd' : 'var(--paper)'};
                border:1px solid ${checkOff.length ? '#ffc107' : 'var(--border)'}">
      <strong style="font-size:0.8rem">${checkOff.length
        ? 'The report&rsquo;s own totals do not match what was read'
        : 'Agrees with the report&rsquo;s own totals'}</strong>
      <table style="width:100%;font-size:0.75rem;margin-top:6px">
        <tr style="color:var(--mist)"><td></td><td style="text-align:right">read</td>
            <td style="text-align:right">report</td><td></td></tr>
        ${checkRows.map(([label, ours, theirs, money]) => `
          <tr><td>${label}</td>
              <td style="text-align:right">${money ? fmt(ours) : ours}</td>
              <td style="text-align:right;color:var(--ink-soft)">${money ? fmt(theirs) : theirs}</td>
              <td style="text-align:right;width:1%">${Math.abs(ours - theirs) > 0.02 ? '⚠️' : '✓'}</td></tr>`).join('')}
      </table>
      ${check.worstTax && check.worstTax.diff > 0.05 ? `
        <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:6px">
          Largest gap between taxable base and tax charged on one order: ${fmt(check.worstTax.diff)}
          (order ${escHtml(String(check.worstTax.id || '—'))} — ${fmt(check.worstTax.taxable)} taxable
          against ${fmt(check.worstTax.tax)} charged).
        </div>` : ''}
    </div>`;

  const collapseHtml = !(collapses && collapses.length) ? '' : `
    <div style="margin-top:12px;padding:10px;border-radius:6px;background:#f8d7da;border:1px solid #dc3545">
      <strong style="font-size:0.8rem">${collapses.length} day${collapses.length === 1 ? '' : 's'}
        would lose the channel split</strong>
      <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:4px">
        These days are split by order method from an export. The screen report has no order
        method, so importing it replaces that with one combined figure — and a combined
        figure cannot be split back out. Use the export for these days.
      </div>
    </div>`;

  // The reassurance that nothing has been written belongs HERE, on the preview,
  // not only on the screen before a file is chosen -- this is the moment it
  // matters, and a preview that looks finished is easy to walk away from
  // believing the import happened.
  return `
    <div class="staging-area" style="margin-top:16px;border:2px solid var(--accent2)">
      <h3>${mode === 'daily' ? 'Pasted daily report' : 'FloraNext export'} — ${counted} orders, ${minD} to ${maxD}</h3>
      <div style="margin:-4px 0 12px;padding:8px 10px;border-radius:6px;background:var(--blue-light);
                  font-size:0.78rem;color:var(--ink)">
        <strong>Nothing has been saved yet.</strong> This is what the import would do —
        press <em>Import ${Object.values(fnImport.days).reduce((s, m) => s + Object.keys(m).length, 0)} days</em> at the bottom to apply it.
      </div>
      <div class="staging-table-wrap">
        <table>
          <thead><tr><th>Channel</th><th style="text-align:right">Sales</th></tr></thead>
          <tbody>
            ${Object.keys(totals).filter(k => k !== '_tips')
              .sort((a, b) => totals[b] - totals[a]).map(id => `
              <tr><td><strong>${escHtml(chanLabel(id))}</strong></td>
                  <td class="amount-in" style="text-align:right">${fmt(totals[id])}</td></tr>`).join('')}
            ${totals._tips ? `<tr><td>Tips</td><td style="text-align:right">${fmt(totals._tips)}</td></tr>` : ''}
            <tr style="font-weight:600;border-top:2px solid var(--blue-light)">
              <td>${dayCount} days</td>
              <td class="amount-in" style="text-align:right">${fmt(grand + (totals._tips || 0))}</td>
            </tr>
          </tbody>
        </table>
      </div>

      ${deferred ? `
        <div style="margin-top:12px;padding:8px 10px;border-radius:6px;background:var(--blue-light);font-size:0.75rem">
          ${deferred} sale${deferred === 1 ? ' was' : 's were'} delivered in a different month
          from the one the payment cleared in — house-account work, mostly.
          ${deferred === 1 ? 'It stays' : 'They stay'} in the month the payment cleared, which is
          how FloraNext reports ${deferred === 1 ? 'it' : 'them'} and how the books are kept.
          The delivered-month toggle on the revenue chart measures the difference without
          moving anything.
        </div>` : ''}
      ${checkHtml}
      ${collapseHtml}

      ${Object.keys(skipped).length ? `
        <div style="margin-top:12px;padding:10px;border-radius:6px;background:var(--paper);border:1px solid var(--border)">
          <strong style="font-size:0.8rem">Rows not counted</strong>
          <ul style="margin:6px 0 0 18px;font-size:0.75rem;color:var(--ink-soft)">
            ${Object.keys(skipped).map(k => `<li>${escHtml(k)} — ${skipped[k]}</li>`).join('')}
          </ul>
        </div>` : ''}

      ${changes.length ? `
        <div style="margin-top:12px;padding:10px;border-radius:6px;background:#fff3cd;border:1px solid #ffc107">
          <strong style="font-size:0.8rem">${changes.length} day${changes.length === 1 ? '' : 's'} will change</strong>
          <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:4px">
            FloraNext-side figures are replaced for every day in the export. Cash, EPX and Venmo are untouched.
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
        <button class="btn btn-primary" onclick="fnApplyImport()">Import ${dayCount} days</button>
        <button class="btn btn-outline" onclick="fnDismissImport()">Cancel</button>
      </div>
    </div>`;
}

// ============================================================
// IMPORT FROM THE OLD SALES SHEETS
// ============================================================
// One-time migration of 2023-2026. Reuses the workbook reader the Holiday
// Revenue refresh uses, so the calendar validation that catches a tab holding
// another year's figures applies here too.
//
// Row labels are matched case-insensitively and drift between months --
// December 2025 writes "fsn" where every other month writes "FN" -- so
// anything unrecognised is REPORTED rather than dropped. An unmapped label is
// a whole channel of takings going missing, which would look like a quiet,
// plausible shortfall rather than an error.
//
// Sales only. Historical tax is deliberately not imported: it is already paid,
// so there is nothing left to track, and the recorded figures are patchy.
const DS_LABEL_MAP = {
  fn: 'fn', fsn: 'fn',          // pre-split combined channel
  cc: 'epx',                    // "CC" is the EPX card machine
  web: 'web',
  c: 'cash',
  tf: 'tf',
  venmo: 'venmo',
};

let dsImport = null;   // { year, days, months, byChannel, unknown, problems, existing }

async function dsRunImport(year) {
  year = parseInt(year, 10);
  if (!accessToken) { notify('Sign in to sync first', true); return; }
  const sheetId = getSalesSheetId(year);
  if (!sheetId) { notify(`No Sales workbook set for ${year} — add it on the Holiday Revenue page`, true); return; }

  dsImport = { year, loading: true };
  renderDailySalesPanel();

  const problems = [];
  let byChannel, dailyTotals;
  try {
    ({ byChannel, daily: dailyTotals } = await readSalesWorkbook(sheetId, year, problems));
  } catch (e) {
    dsImport = null;
    renderDailySalesPanel();
    notify('Could not read that workbook: ' + describeSheetError(e), true);
    return;
  }

  const days = {};          // 'YYYY-MM-DD' -> { channelId: sales }
  const totals = {};        // channelId -> sales
  const unknown = {};       // raw label -> total amount that would be lost
  const months = new Set();

  Object.keys(byChannel).forEach(iso => {
    const row = byChannel[iso];
    Object.keys(row).forEach(label => {
      const id = DS_LABEL_MAP[label.trim().toLowerCase()];
      const amt = row[label];
      if (!id) { unknown[label] = (unknown[label] || 0) + amt; return; }
      if (!days[iso]) days[iso] = {};
      days[iso][id] = (days[iso][id] || 0) + amt;
      totals[id] = (totals[id] || 0) + amt;
      months.add(iso.slice(0, 7));
    });
  });

  // Does each day's Total row agree with the channel rows beneath it? The
  // import takes the channels, because that is the breakdown being migrated,
  // but the Total is what the sheet has always shown and what the Holiday
  // Revenue figures were read from. Where they disagree, money exists in one
  // view and not the other, and the difference would vanish without a word.
  // Real case: 24 Dec 2025 totals $1,285.00 while its channels add to
  // $1,245.00, leaving $40 attributed to nothing.
  const mismatches = [];
  Object.keys(dailyTotals || {}).forEach(iso => {
    const total = dailyTotals[iso];
    const summed = Object.keys(byChannel[iso] || {}).reduce((s, k) => s + byChannel[iso][k], 0);
    if (Math.abs(total - summed) > 0.005) {
      mismatches.push({ iso, total, summed, diff: Math.round((total - summed) * 100) / 100 });
    }
  });

  // Which months already hold figures? Importing must not silently overwrite
  // anything entered by hand since the migration began.
  const existing = [];
  months.forEach(ym => {
    const [y, m] = ym.split('-');
    const key = dsKey(+y, +m - 1);
    const have = (appData.dailySales || {})[key];
    if (have && Object.keys(have).length) existing.push(ym);
  });

  dsImport = { year, days, totals, unknown, problems, mismatches, months: [...months].sort(), existing, loading: false };
  renderDailySalesPanel();
}

function dsApplyImport() {
  if (!dsImport || dsImport.loading) return;
  if (!appData.dailySales) appData.dailySales = {};
  let n = 0;
  Object.keys(dsImport.days).forEach(iso => {
    const [y, m, d] = iso.split('-').map(Number);
    const day = dsDay(y, m - 1, d);
    Object.keys(dsImport.days[iso]).forEach(id => {
      if (!day[id]) day[id] = {};
      day[id].s = Math.round(dsImport.days[iso][id] * 100) / 100;
    });
    n++;
  });
  // Any legacy channel that arrived with figures must exist, or its takings
  // would be stored but never displayed.
  const known = new Set(dsChannels().map(c => c.id));
  Object.keys(dsImport.totals).forEach(id => {
    if (known.has(id)) return;
    dsChannels().push({ id, label: id.toUpperCase(), active: false });
  });
  const year = dsImport.year;
  dsImport = null;
  saveData();
  dsViewYear = year;
  renderDailySalesPanel();
  notify(`Imported ${n} days from Sales ${year}`);
}

function dsDismissImport() { dsImport = null; renderDailySalesPanel(); }

function dsImportHtml() {
  if (!dsImport) {
    return `
      <div class="staging-area" style="margin-top:16px">
        <h3>Import from the old Sales sheets</h3>
        <p style="color:var(--mist);font-size:0.75rem;margin-bottom:10px">
          Brings the daily figures across from the “Sales &lt;year&gt;” workbooks. Sales only —
          historical tax is not imported, since it has already been paid. Nothing is written until you approve it.
        </p>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          ${(appData.years || []).slice().sort((a, b) => a - b).map(y =>
            `<button class="btn btn-outline btn-sm" onclick="dsRunImport(${y})">Read Sales ${y}</button>`).join('')}
        </div>
      </div>`;
  }
  if (dsImport.loading) {
    return `<div class="staging-area" style="margin-top:16px"><h3>Reading Sales ${dsImport.year}…</h3></div>`;
  }

  const { year, totals, unknown, problems, months, existing, mismatches } = dsImport;
  const chanLabel = id => (dsChannels().find(c => c.id === id) || {}).label || id.toUpperCase();
  const unknownKeys = Object.keys(unknown);
  const dayCount = Object.keys(dsImport.days).length;

  return `
    <div class="staging-area" style="margin-top:16px;border:2px solid var(--accent2)">
      <h3>Sales ${year} — what this would bring in</h3>
      <div style="margin:-4px 0 12px;padding:8px 10px;border-radius:6px;background:var(--blue-light);
                  font-size:0.78rem;color:var(--ink)">
        <strong>Nothing has been saved yet.</strong> Press <em>Import ${dayCount} days</em> at the bottom to apply it.
      </div>
      <div class="staging-table-wrap">
        <table>
          <thead><tr><th>Channel</th><th style="text-align:right">Sales</th></tr></thead>
          <tbody>
            ${Object.keys(totals).sort((a, b) => totals[b] - totals[a]).map(id => `
              <tr><td><strong>${escHtml(chanLabel(id))}</strong></td>
                  <td class="amount-in" style="text-align:right">${fmt(totals[id])}</td></tr>`).join('')}
            <tr style="font-weight:600;border-top:2px solid var(--blue-light)">
              <td>${dayCount} days across ${months.length} month${months.length === 1 ? '' : 's'}</td>
              <td class="amount-in" style="text-align:right">${fmt(Object.values(totals).reduce((a, b) => a + b, 0))}</td>
            </tr>
          </tbody>
        </table>
      </div>

      ${unknownKeys.length ? `
        <div style="margin-top:12px;padding:10px;border-radius:6px;background:var(--red-light);border:1px solid var(--red)">
          <strong style="font-size:0.8rem;color:var(--red)">Unrecognised rows — these would NOT be imported</strong>
          <ul style="margin:6px 0 0 18px;font-size:0.75rem;color:var(--ink-soft)">
            ${unknownKeys.map(k => `<li>“${escHtml(k)}” — ${fmt(unknown[k])}</li>`).join('')}
          </ul>
          <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:6px">
            Tell Claude about these rather than importing without them.
          </div>
        </div>` : ''}

      ${mismatches && mismatches.length ? `
        <div style="margin-top:12px;padding:10px;border-radius:6px;background:#fff3cd;border:1px solid #ffc107">
          <strong style="font-size:0.8rem">The day's Total disagrees with its channels (${mismatches.length})</strong>
          <div style="font-size:0.72rem;color:var(--ink-soft);margin-top:4px">
            Only the channel figures are imported, so the difference is not carried across.
            Add it to whichever channel it belongs to after importing.
          </div>
          <ul style="margin:6px 0 0 18px;font-size:0.75rem;color:var(--ink-soft)">
            ${mismatches.slice(0, 10).map(m =>
              `<li>${escHtml(m.iso)} — total ${fmt(m.total)}, channels ${fmt(m.summed)}, ${m.diff > 0 ? 'missing' : 'over by'} ${fmt(Math.abs(m.diff))}</li>`).join('')}
            ${mismatches.length > 10 ? `<li>…and ${mismatches.length - 10} more</li>` : ''}
          </ul>
        </div>` : ''}

      ${existing.length ? `
        <div style="margin-top:12px;padding:10px;border-radius:6px;background:#fff3cd;border:1px solid #ffc107">
          <strong style="font-size:0.8rem">Already has figures — importing overwrites these months</strong>
          <div style="font-size:0.75rem;margin-top:4px">${existing.map(escHtml).join(', ')}</div>
        </div>` : ''}

      ${problems.length ? `
        <div style="margin-top:12px;padding:10px;border-radius:6px;background:var(--paper);border:1px solid var(--border)">
          <strong style="font-size:0.8rem">Notes from the workbook (${problems.length})</strong>
          <ul style="margin:6px 0 0 18px;font-size:0.72rem;color:var(--ink-soft)">
            ${problems.slice(0, 12).map(p => `<li>${escHtml(p)}</li>`).join('')}
            ${problems.length > 12 ? `<li>…and ${problems.length - 12} more</li>` : ''}
          </ul>
        </div>` : ''}

      <div style="margin-top:12px;display:flex;gap:8px">
        <button class="btn btn-primary" onclick="dsApplyImport()" ${dayCount ? '' : 'disabled'}>
          ${dayCount ? `Import ${dayCount} days` : 'Nothing to import'}
        </button>
        <button class="btn btn-outline" onclick="dsDismissImport()">Cancel</button>
      </div>
    </div>`;
}

// ---- rendering --------------------------------------------
let dsViewYear = null, dsViewMonth = null;

// How the grid is laid out is a view preference, not business data, so it lives
// in localStorage rather than appData -- no sync, no allowlist, nothing to lose.
function dsPref(name) {
  try { return localStorage.getItem('bb_ds_' + name) === '1'; } catch (e) { return false; }
}
function dsTogglePref(name) {
  try { localStorage.setItem('bb_ds_' + name, dsPref(name) ? '0' : '1'); } catch (e) {}
  renderDailySalesPanel();
}

function dsSetView(year, month) {
  dsViewYear = parseInt(year, 10);
  dsViewMonth = parseInt(month, 10);
  renderDailySalesPanel();
}


// ============================================================
// THE YEAR AS A SHAPE
// ============================================================
// Two questions the day book could not answer at a glance: which months were
// actually good, and how much of a month was work delivered earlier and paid
// for late. Both are a view over figures already stored -- nothing here writes.
let dsRevChart = null;

function dsChartHtml(year) {
  const defer = dsDeferrals();
  const any = Object.keys(defer).some(k => k.startsWith(year + '-'));
  return `
    <div class="ledger-wrap" style="margin-bottom:16px">
      <div class="ledger-header" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <h3 style="margin:0">Revenue by month — ${year}</h3>
        ${any ? `
          <label style="font-size:0.75rem;display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:400">
            <input type="checkbox" ${dsPref('deliveryView') ? 'checked' : ''}
                   onchange="dsTogglePref('deliveryView')">
            Show what was delivered that month
          </label>
          <span style="font-size:0.7rem;color:var(--mist)">
            House-account work is paid for weeks after it goes out; this shows it
            against the month it was delivered. Nothing in the books moves.
          </span>`
        : `<span style="font-size:0.7rem;color:var(--mist)">
             Import a FloraNext export to see the delivered-month view.</span>`}
      </div>
      <div style="padding:14px 16px"><div style="position:relative;height:230px">
        <canvas id="ds-rev-chart"></canvas>
      </div></div>
    </div>`;
}

function dsDrawRevChart(year) {
  const canvas = document.getElementById('ds-rev-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  if (dsRevChart) { dsRevChart.destroy(); dsRevChart = null; }

  const MN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const booked = [], delivered = [];
  for (let m = 0; m < 12; m++) {
    const key = year + '-' + m;
    booked.push(Math.round(dsMonthTotals(year, m).revenue * 100) / 100);
    delivered.push(Math.round(dsRevenueByDelivery(key) * 100) / 100);
  }
  // A month with nothing on either basis is not yet reached; leaving it as a
  // zero bar makes a part-finished year look like a collapse.
  const upto = booked.reduce((last, v, i) => (v || delivered[i] ? i : last), 0);
  const labels = MN.slice(0, upto + 1);

  const sets = [{ label: 'As booked', data: booked.slice(0, upto + 1),
                  backgroundColor: '#4a7ba7', borderRadius: 3 }];
  if (dsPref('deliveryView')) {
    sets.push({ label: 'By month delivered', data: delivered.slice(0, upto + 1),
                backgroundColor: '#2a7a4f', borderRadius: 3 });
  }
  dsRevChart = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: { labels, datasets: sets },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: sets.length > 1, labels: { boxWidth: 12, font: { size: 11 } } },
        tooltip: { callbacks: { label: c => c.dataset.label + ': ' + fmt(c.parsed.y) } }
      },
      scales: {
        y: { beginAtZero: true, ticks: { callback: v => '$' + (v / 1000) + 'k', font: { size: 11 } } },
        x: { ticks: { font: { size: 11 } } }
      }
    }
  });
}

// ============================================================
// MONTH CLOSE — what has been uploaded, and when
//
// The month-end uploads leave no trace once the toast fades: the FloraNext
// import writes into the day book and the EPX statement is read and thrown
// away. The next morning there is no way to tell a month that was done from
// one that was forgotten, so it gets done twice or not at all.
//
// Kept in appData rather than localStorage because losing the record is the
// whole failure being fixed -- it has to survive a cleared browser and follow
// the shop to another machine. NOTE: a top-level appData key missing from
// sync.js's allowlist is silently dropped on every sync; `monthClose` is in it.
// ============================================================
function dsCloseLog() {
  if (!appData.monthClose) appData.monthClose = {};
  return appData.monthClose;
}

function dsMarkDone(key, what, detail) {
  const log = dsCloseLog();
  const rec = log[key] || (log[key] = {});
  rec[what] = Object.assign({ at: new Date().toISOString() }, detail || {});
  saveData();
}

function dsDoneFor(year, month) { return (appData.monthClose || {})[`${year}-${month}`] || {}; }

// "today" and "yesterday" are what actually answer the question being asked --
// did I do this already? An exact timestamp does not, at a glance.
function dsWhen(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today - day) / 864e5);
  const stamp = `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}`;
  if (diff === 0) return `today, ${stamp}`;
  if (diff === 1) return `yesterday, ${stamp}`;
  if (diff > 1 && diff < 30) return `${stamp} — ${diff} days ago`;
  return stamp + (d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : '');
}

// The steps of the monthly routine. Two record themselves when the upload
// happens, two are read straight off the ledger, and two have no artefact at
// all and are ticked by hand. Detecting what can be detected matters: a
// checklist where every line is ticked manually becomes a checklist that gets
// ticked without being done.
//
// Each carries WHERE TO GET IT. Which Stripe report to export is the question
// that gets asked every month -- there are three plausible ones and only two
// are right -- and an answer that lives in a manual you have to go and find is
// an answer you ask for again. Shown only while a step is outstanding, so a
// finished checklist stays a checklist rather than becoming instructions.
const DS_OS_FIRST = [2026, 11];   // December 2026 — OneStem's first month
const DS_FN_LAST  = [2026, 11];   // and FloraNext's last: December runs both
const dsOrd = (y, m) => y * 12 + m;

const DS_CLOSE_STEPS = [
  { id: 'bank',    name: 'Bank imported to month end',
    how: 'Chase → statements → CSV, through the last day of the month' },
  { id: 'fn',      name: 'FloraNext report', until: DS_FN_LAST,
    how: 'FloraNext → Sales report → CSV, by date range. From December 2026 ' +
         'this is pre-cutover house-account invoices only' },
  { id: 'os',      name: 'OneStem sales', from: DS_OS_FIRST,
    how: 'OneStem → Sales → Export Spreadsheet, by date range. Upload it ' +
         'below, or paste the daily sales screen a day at a time' },
  // The sales step above says what the shop CHARGED. This one says what it
  // kept: card processing and OneStem's own cut are both netted out of each
  // deposit, so neither appears in the bank as itself and neither is deducted
  // anywhere unless it is entered from this report.
  { id: 'deposits', name: 'OneStem deposit fees', from: DS_OS_FIRST,
    how: 'OneStem → Credit card deposits → Export, a few days past month end ' +
         'so the last day has settled. Upload it below' },
  { id: 'epx',     name: 'EPX statement',
    how: 'PaymentsHub → Statements → the monthly PDF' },
  { id: 'fee',     name: 'Stripe fee entered',
    how: 'Stripe → Reports → Balance summary. Upload it below, or enter the fee ' +
         'total as Payment Processing dated month-end. Expect 2.95–3.00% of charges' },
  { id: 'payouts', name: 'Stripe payouts matched',
    how: 'dashboard.stripe.com/payouts → Export — the payouts page itself, ' +
         'not Reports. One row per payout, with Amount and Arrival Date' },
  // The farmers market runs on a Venmo card reader, which nets its fee out of
  // the payout -- so the sale is GROSS in the POS and the money arrives short.
  // Nothing else records that difference: the Venmo statement is no longer
  // uploaded, and the fee never appears on the Chase statement as itself.
  //
  // Transfers out of the Venmo balance to personal checking ride along here
  // because they come off the same page in the same visit, and because they are
  // the half that is actually worth money -- a missed fee is pennies, a missed
  // transfer is a draw that goes unrecorded. Asking "where did my money go" and
  // getting a wrong answer is what that costs.
  //
  // Ticked by hand on purpose, unlike the Stripe fee above. A month the market
  // rained off legitimately has no fee row, and a month with no transfer
  // legitimately has no draw row, so an empty ledger cannot tell "nothing to
  // do" from "not done yet" -- and a step that reads false every winter is a
  // step that teaches you to ignore the checklist. What IS behind the tick is
  // shown beside it, so a tick with nothing under it is visible.
  { id: 'venmo',   name: 'Venmo fee and transfers',
    how: 'venmo.com → Statements → the month. Enter the fee as Payment ' +
         'Processing, and any transfer to personal checking as Owner Draw, ' +
         'both dated month-end. No market and no transfer? Tick it to say so' },
];

// Which steps apply to a given month. FloraNext and OneStem overlap in exactly
// one month -- December 2026 -- because a pre-cutover house-account invoice
// raised in December is FloraNext revenue and exists nowhere in OneStem. Either
// side of that, an out-of-window step would sit reading "not yet" for ever on a
// month that never had one, and a line that can never be ticked is a line
// people learn to skip -- which costs the lines beside it too.
function dsCloseSteps(year, month) {
  const o = dsOrd(year, month);
  return DS_CLOSE_STEPS.filter(s =>
    (!s.from  || o >= dsOrd(s.from[0],  s.from[1])) &&
    (!s.until || o <= dsOrd(s.until[0], s.until[1])));
}

// The last day any transaction is recorded, anywhere. Nothing else knows how
// far the bank has actually been entered.
function dsBankThrough() {
  let last = '';
  Object.keys(appData.transactions || {}).forEach(k => {
    (appData.transactions[k] || []).forEach(t => {
      const d = String(t.date || '');
      if (d > last) last = d;
    });
  });
  return last;
}

function dsMonthEnd(year, month) {
  const d = new Date(year, month + 1, 0).getDate();
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Read off the ledger rather than remembered. A remembered tick can be wrong;
// the row either exists or it does not.
function dsAutoStep(id, year, month) {
  if (id === 'bank') {
    const end = dsMonthEnd(year, month), through = dsBankThrough();
    if (!through) return { done: false, detail: 'nothing entered yet' };
    return through >= end
      ? { done: true, detail: 'through ' + end.slice(5) }
      : { done: false, detail: 'only to ' + escHtml(through.slice(5)) };
  }
  if (id === 'fee') {
    const rows = (appData.transactions[`${year}-${month}`] || []).filter(t =>
      t.type === 'out' && /stripe/i.test((t.vendor || '') + ' ' + (t.desc || '')));
    if (!rows.length) return { done: false, detail: '' };
    const total = rows.reduce((s, t) => s + t.amount, 0);
    return { done: true, detail: fmt(total) + (rows.length > 1 ? ` across ${rows.length} rows` : '') };
  }
  // Read off the ledger for the same reason the Stripe fee is: the only thing
  // that makes this step true is a row in the books, so a tick that says
  // otherwise is a tick that lies. Both rows are named so a month that got one
  // and not the other shows it.
  if (id === 'deposits') {
    const rows = (appData.transactions[`${year}-${month}`] || []).filter(t =>
      t.type === 'out' && /onestem/i.test((t.vendor || '') + ' ' + (t.desc || '')));
    if (!rows.length) return { done: false, detail: '' };
    const total = rows.reduce((s, t) => s + t.amount, 0);
    return { done: true, detail: fmt(total) + (rows.length > 1 ? ` across ${rows.length} rows` : '') };
  }
  return null;
}

function dsToggleDone(year, month, what) {
  const key = `${year}-${month}`;
  const log = dsCloseLog();
  const rec = log[key] || (log[key] = {});
  if (rec[what]) delete rec[what]; else rec[what] = { at: new Date().toISOString(), byHand: true };
  saveData();
  renderDailySalesPanel();
}

function dsMonthStatusHtml(year, month) {
  const done = dsDoneFor(year, month);
  const label = `${MONTHS_SHORT[month]} ${year}`;

  const summaryFor = (id, rec) => {
    if (id === 'epx' && rec) {
      return `${rec.batches || 0} batch${rec.batches === 1 ? '' : 'es'}` +
             (rec.toCheck ? ` · <span style="color:var(--red)">${rec.toCheck} to look at</span>`
                          : ' · all clear');
    }
    if ((id === 'fn' || id === 'os') && rec) {
      return `${rec.days || 0} day${rec.days === 1 ? '' : 's'}` +
             (rec.mode ? ' from the ' + escHtml(rec.mode) : '');
    }
    // Read off the ledger, not off the tick. This step is ticked by hand, so
    // the tick alone says only that somebody looked; naming the rows that
    // exist is what makes "ticked and nothing entered" visible. "nothing
    // entered" is a legitimate answer in a month the market rained off.
    if (id === 'venmo' && rec) {
      const rows = (appData.transactions[`${year}-${month}`] || [])
        .filter(t => !t._vault && t.type === 'out' &&
                     /venmo/i.test((t.vendor || '') + ' ' + (t.desc || '')));
      const sum = f => rows.filter(f).reduce((s, t) => s + t.amount, 0);
      const fee  = sum(t => t.category === 'Payment Processing');
      const draw = sum(t => typeof isOwnerDrawCat === 'function' && isOwnerDrawCat(t.category));
      const bits = [];
      if (fee) bits.push('fee ' + fmt(fee));
      if (draw) bits.push('to personal ' + fmt(draw));
      return bits.length ? bits.join(' · ') : 'nothing entered';
    }
    return '';
  };

  const steps = dsCloseSteps(year, month);

  const rows = steps.map(step => {
    const auto = dsAutoStep(step.id, year, month);
    const rec = done[step.id];
    const ok = auto ? auto.done : !!(rec && rec.at);
    const detail = auto
      ? auto.detail
      : (rec ? escHtml(dsWhen(rec.at)) + (summaryFor(step.id, rec) ? ' · ' + summaryFor(step.id, rec) : '') : '');
    // Only a step with no artefact to read gets a by-hand toggle. The others
    // would be lying if they could be ticked without the work behind them.
    const toggle = auto ? '' : `
      <a href="#" onclick="dsToggleDone(${year},${month},'${step.id}');return false"
         style="font-size:0.68rem;color:var(--link);margin-left:6px"
         title="${ok ? 'Mark this as not done' : 'Mark this done'}">${ok ? 'undo' : 'mark done'}</a>`;
    return `
      <div style="padding:3px 0">
        <div style="display:flex;align-items:baseline;gap:8px;font-size:0.76rem">
          <span style="width:14px;color:${ok ? 'var(--green)' : 'var(--mist)'};font-weight:700">${ok ? '✓' : '–'}</span>
          <span style="min-width:172px;font-weight:${ok ? 500 : 400}">${escHtml(step.name)}</span>
          <span style="color:var(--mist)">${ok ? detail : (detail || 'not yet')}</span>
          ${toggle}
        </div>
        ${!ok && step.how ? `<div style="font-size:0.69rem;color:var(--mist);margin:1px 0 0 22px">
          ${escHtml(step.how)}</div>` : ''}
      </div>`;
  }).join('');

  const outstanding = steps.filter(s => {
    const a = dsAutoStep(s.id, year, month);
    return a ? !a.done : !done[s.id];
  }).length;

  return `
    <div class="ledger-wrap no-print" style="margin-top:14px">
      <div style="padding:12px 16px">
        <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-bottom:6px">
          <strong style="font-size:0.8rem">Month close &mdash; ${escHtml(label)}</strong>
          <span style="font-size:0.7rem;color:${outstanding ? 'var(--mist)' : 'var(--green)'}">
            ${outstanding ? `${outstanding} of ${steps.length} still to do`
                          : `all ${steps.length} done`}</span>
        </div>
        ${rows}
      </div>
    </div>`;
}

function renderDailySalesPanel() {
  const el = document.getElementById('daily-sales-content');
  if (!el) return;

  if (dsViewYear == null) dsViewYear = appData.activeYear;
  if (dsViewMonth == null) dsViewMonth = new Date().getMonth();

  const year = dsViewYear, month = dsViewMonth;
  const allChans = dsChannelsFor(year, month);
  const len = new Date(year, month + 1, 0).getDate();
  const totals = dsMonthTotals(year, month);
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  // The FloraNext split is six channels wide, and with a tax cell each that is
  // eighteen inputs a row -- enough to push the day's total off the screen,
  // which is the one number worth seeing at a glance. So the FloraNext side
  // collapses to a single computed column by default, and tax is hidden
  // entirely unless asked for: it is imported rather than typed, and is never
  // part of revenue.
  const showTax = dsPref('showTax');

  // Two POS channel GROUPS now, not one: FloraNext through the cutover and
  // OneStem from it. Each collapses to a single computed column, because six
  // channels with a tax cell each is eighteen inputs on a row -- enough to push
  // the day's total off the screen, which is the one figure worth seeing at a
  // glance.
  //
  // A group shows on a month that is INSIDE ITS WINDOW, or on any month where
  // it carries a figure. The second half is what matters, and it is the same
  // rule dsChannelsFor already applies to a retired channel: money recorded is
  // never hidden. Without the first half the import has nowhere to land in
  // December before it has run; without the second, the window would have to
  // guess when the last pre-cutover house-account invoice gets raised -- and
  // one straggler in January would silently vanish from the month it was
  // recorded in. The window is the default, the figure is the authority.
  const allGroups = [
    { key: 'fn', label: 'FloraNext', ids: dsFnIds(), until: DS_FN_LAST },
    { key: 'os', label: 'OneStem', from: DS_OS_FIRST,
      ids: typeof osIds === 'function' ? osIds() : new Set() },
  ].map(g => {
    const chans = allChans.filter(c => g.ids.has(c.id));
    const o = dsOrd(year, month);
    return Object.assign(g, {
      chans,
      inWindow: (!g.from  || o >= dsOrd(g.from[0],  g.from[1])) &&
                (!g.until || o <= dsOrd(g.until[0], g.until[1])),
      // Sales or tax, like dsChannelsFor: a channel holding only a tax figure
      // is still a channel holding something.
      carries: chans.some(c => {
        const b = totals.byChannel[c.id] || {};
        return Math.abs(b.s || 0) > 0.005 || Math.abs(b.t || 0) > 0.005;
      }),
      expanded: dsPref(g.key + 'Expanded'),
      dayTotal: day => {
        const d = dsMonth(year, month)[day] || {};
        return chans.reduce((s, c) => s + dsNum((d[c.id] || {}).s), 0);
      },
      monthTotal: chans.reduce((s, c) => s + ((totals.byChannel[c.id] || {}).s || 0), 0),
    });
  });

  // Built from EVERY group, not just the shown ones: a hidden group's channels
  // must disappear with it, not fall through and reappear as loose columns of
  // their own -- which is what "manual" would otherwise mean for them.
  const grouped = new Set();
  allGroups.forEach(g => g.chans.forEach(c => grouped.add(c.id)));
  const manualChans = allChans.filter(c => !grouped.has(c.id));

  const groups = allGroups.filter(g => g.chans.length && (g.inWindow || g.carries));

  // Column order: each group either expanded into its own channels or collapsed
  // to one read-only total, then the hand-typed channels. One list, so the two
  // header rows, every day row and the footer cannot drift out of step.
  const cols = [];
  groups.forEach(g => {
    if (g.expanded) g.chans.forEach(c => cols.push({ ch: c }));
    else cols.push({ group: g });
  });
  manualChans.forEach(c => cols.push({ ch: c }));
  const shownChans = cols.filter(x => x.ch).map(x => x.ch);

  const cell = (day, ch, field) => {
    const v = ((dsMonth(year, month)[day] || {})[ch.id] || {})[field];
    return `<input type="number" step="0.01" value="${v == null ? '' : v}"
      onchange="dsSet(${year},${month},${day},'${jsArg(ch.id)}','${field}',this.value)"
      class="ds-cell" inputmode="decimal">`;
  };

  el.innerHTML = `
    <div class="staging-controls">
      <div class="form-group" style="min-width:120px">
        <label>Year</label>
        <select onchange="dsSetView(this.value, ${month})">
          ${(appData.years || []).map(y => `<option value="${y}" ${y === year ? 'selected' : ''}>${y}</option>`).join('')}
        </select>
      </div>
      <div class="form-group" style="min-width:140px">
        <label>Month</label>
        <select onchange="dsSetView(${year}, this.value)">
          ${MONTHS.map((m, i) => `<option value="${i}" ${i === month ? 'selected' : ''}>${m}</option>`).join('')}
        </select>
      </div>
      <div style="align-self:flex-end;display:flex;gap:6px">
        ${groups.map(g => `<button class="btn btn-outline btn-sm" onclick="dsTogglePref('${g.key}Expanded')">
          ${g.expanded ? '▾ Collapse ' + escHtml(g.label) : '▸ Expand ' + escHtml(g.label)}
        </button>`).join('')}
        <button class="btn btn-outline btn-sm" onclick="dsTogglePref('showTax')"
                title="Tax is recorded but never counted as revenue">
          ${showTax ? '✓ Tax' : 'Show tax'}
        </button>
      </div>
      <div style="align-self:flex-end;margin-left:auto;text-align:right">
        <div style="font-size:0.7rem;color:var(--mist);text-transform:uppercase;letter-spacing:0.08em">Month revenue (ex tax)</div>
        <div class="kpi-value" style="font-size:1.3rem">${fmt(totals.revenue)}</div>
        <div style="font-size:0.72rem;color:var(--mist)">
          ${totals.tips ? `incl. ${fmt(totals.tips)} tips · ` : ''}tax ${fmt(totals.taxAll)}${
            Math.abs(totals.derivedTax) <= 0.005 ? ''
              : Math.abs(totals.derivedTax - totals.taxAll) <= 0.005 ? ' (worked out)'
              : ` (incl. ${fmt(totals.derivedTax)} worked out)`} — not revenue
        </div>
      </div>
    </div>

    ${dsMonthStatusHtml(year, month)}

    ${dsChartHtml(year)}

    <div class="ledger-wrap">
      <div class="ds-table-wrap">
        <table class="ds-table">
          <thead>
            <tr>
              <th rowspan="2" style="text-align:left">Day</th>
              ${cols.map(x => x.group
                  ? `<th rowspan="2" style="text-align:right">
                <button class="ds-group-toggle" onclick="dsTogglePref('${x.group.key}Expanded')"
                        title="Show the ${escHtml(x.group.label)} channels separately">▸ ${escHtml(x.group.label)}</button></th>`
                  : `<th colspan="${showTax ? 2 : 1}" style="text-align:center${x.ch.active ? '' : ';opacity:0.6'}">${escHtml(x.ch.label)}${x.ch.active ? '' : ' <span style="font-size:0.6rem">(retired)</span>'}</th>`).join('')}
              <th rowspan="2" title="Delivery tips, which you keep — counted as revenue">Tips</th>
              <th rowspan="2">Total</th>
              <th rowspan="2" style="text-align:left">Note</th>
            </tr>
            <tr>
              ${shownChans.map(() => showTax
                  ? `<th style="font-size:0.6rem">sales</th><th style="font-size:0.6rem">tax</th>`
                  : `<th style="font-size:0.6rem">sales</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${Array.from({ length: len }, (_, i) => i + 1).map(day => {
              const dow = DOW[new Date(year, month, day).getDay()];
              const tot = dsDayTotal(year, month, day, 's');
              const note = (dsMonth(year, month)[day] || {})._note || '';
              const weekend = dow === 'Sun';
              return `<tr${weekend ? ' style="background:var(--paper)"' : ''}>
                <td style="white-space:nowrap"><strong>${day}</strong> <span style="color:var(--mist);font-size:0.72rem">${dow}</span></td>
                ${cols.map(x => {
                  if (x.group) {
                    const gt = x.group.dayTotal(day);
                    return `<td style="text-align:right;white-space:nowrap;color:var(--ink-soft)">${gt ? fmt(gt) : ''}</td>`;
                  }
                  return showTax
                    ? `<td>${cell(day, x.ch, 's')}</td><td>${cell(day, x.ch, 't')}</td>`
                    : `<td>${cell(day, x.ch, 's')}</td>`;
                }).join('')}
                <td><input type="number" step="0.01" class="ds-cell" inputmode="decimal"
                     value="${(dsMonth(year, month)[day] || {})._tips == null ? '' : (dsMonth(year, month)[day] || {})._tips}"
                     onchange="dsSetTips(${year},${month},${day},this.value)"></td>
                <td class="${tot ? 'amount-in' : ''}" style="text-align:right;white-space:nowrap">${tot ? fmt(tot) : ''}</td>
                <td><input type="text" value="${escHtml(note)}" placeholder="—"
                     onchange="dsSetNote(${year},${month},${day},this.value)"
                     style="width:100%;min-width:120px;border:1px solid var(--border);border-radius:4px;padding:3px 6px;font-family:Inter,sans-serif;font-size:0.75rem"></td>
              </tr>`;
            }).join('')}
          </tbody>
          <tfoot>
            <tr style="font-weight:600;border-top:2px solid var(--blue-light)">
              <td>Total</td>
              ${cols.map(x => {
                if (x.group) return `<td style="text-align:right;white-space:nowrap">${x.group.monthTotal ? fmt(x.group.monthTotal) : ''}</td>`;
                const b = totals.byChannel[x.ch.id] || { s: 0, t: 0 };
                return `<td style="text-align:right;white-space:nowrap">${b.s ? fmt(b.s) : ''}</td>`
                     + (showTax ? `<td style="text-align:right;white-space:nowrap;color:var(--mist)">${b.t ? fmt(b.t) : ''}</td>` : '');
              }).join('')}
              <td style="text-align:right;white-space:nowrap">${totals.tips ? fmt(totals.tips) : ''}</td>
              <td class="amount-in" style="text-align:right;white-space:nowrap">${fmt(totals.revenue)}</td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>

    <div class="staging-area" style="margin-top:16px">
      <h3>Channels</h3>
      <p style="color:var(--mist);font-size:0.75rem;margin-bottom:10px">
        Retiring a channel hides it from entry but keeps every figure already recorded under it,
        and it reappears on any month that used it.
      </p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        ${dsChannels().map(c => `
          <button class="btn btn-sm ${c.active ? 'btn-primary' : 'btn-outline'}"
                  onclick="dsToggleChannel('${jsArg(c.id)}')"
                  title="${c.active ? 'Retire this channel' : 'Bring this channel back'}">
            ${escHtml(c.label)}${c.active ? '' : ' · retired'}
          </button>`).join('')}
        <button class="btn btn-outline btn-sm" onclick="dsAddChannel()">+ Add channel</button>
      </div>
    </div>

    ${dsRevenueHtml()}
    ${fnImportHtml()}
    ${typeof osImportHtml === 'function' ? osImportHtml() : ''}
    ${dsImportHtml()}
    ${typeof dpPanelHtml === 'function' ? dpPanelHtml() : ''}
    ${typeof epxPanelHtml === 'function' ? epxPanelHtml() : ''}
    ${typeof sfPanelHtml === 'function' ? sfPanelHtml() : ''}
    ${typeof vmPanelHtml === 'function' ? vmPanelHtml() : ''}
    ${typeof poPanelHtml === 'function' ? poPanelHtml() : ''}
  `;
  // After innerHTML, or the canvas does not exist yet.
  dsDrawRevChart(year);
}
