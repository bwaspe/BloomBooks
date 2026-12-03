// ===========================================================================
// SALES TAX BY JURISDICTION — what the return actually asks for.
//
// The owner's own observation, and the reason this exists: "when I pay it asks
// me for the jurisdiction and my sales. it never asks how much i collected."
// That is exactly right. ST-100 Step 3 is a grid — Column C taxable sales and
// services, Column E the rate, Column F the tax due COMPUTED as (C + D) × E.
// Nothing on the form asks what the till took. So the day book's tax column is
// a cross-check and its taxable column is the input, which is the reverse of
// how the Sales Tax page weighted them before this.
//
// RATE DOES NOT IDENTIFY THE LINE. Four Westchester jurisdictions share 8.375%
// and file on four separate lines. Grouping by rate would merge Mount Vernon,
// New Rochelle, White Plains and the rest of the county into one figure that
// belongs on none of them. So the grouping is by REPORTING CODE, and a
// jurisdiction with no code mapped is shown on its own and left out of the
// totals rather than folded into the county line.
//
// ZIP IS ALSO THE WRONG KEY, which is why nothing here uses one: 10707 covers
// Tuckahoe village at 8.375% and Crestwood at 8.875%, because Crestwood is
// Yonkers with its mail routed through Tuckahoe. The POS resolves the
// jurisdiction per order; this reads what it resolved.
//
// WHAT THIS DOES NOT COVER: Column D, purchases subject to use tax — the tax
// owed on things the shop bought for itself without paying tax. Nothing in the
// sales data can see those. The table says so rather than looking complete.
// ===========================================================================

// Reporting codes are Publication 718's, the edition effective 1 March 2025.
// They are DEFAULTS, editable on the page, because a code or a rate can change
// and a wrong one here would be copied onto a return. The return in front of
// you is the authority; this is a starting point that saves typing.
const ST_LINES = {
  '5581': { label: 'Westchester County (rest of)', rate: 0.08375 },
  '5521': { label: 'Mount Vernon',                 rate: 0.08375 },
  '6861': { label: 'New Rochelle',                 rate: 0.08375 },
  '6513': { label: 'White Plains',                 rate: 0.08375 },
  '6511': { label: 'Yonkers',                      rate: 0.08875 },
};

// Jurisdiction name as the POS reports it -> the line it files under.
//
// Only names actually seen in the shop's own data, plus the four Westchester
// cities that file separately. Everything else arrives UNMAPPED on purpose.
// Pre-filling the rest of the county would be a guess in the one direction
// that is expensive: a Bronx delivery silently filed as Westchester is
// 8.875% tax reported on an 8.375% line, and nothing downstream would catch
// it. One click per new place is the cheaper mistake.
const ST_DEFAULT_CODES = {
  'TUCKAHOE':       '5581',
  'BRONXVILLE':     '5581',
  'EASTCHESTER':    '5581',
  'CHAPPAQUA':      '5581',
  'PELHAM MANOR':   '5581',
  'UNINCORPORATED': '5581',
  'MOUNT VERNON':   '5521',
  'NEW ROCHELLE':   '6861',
  'WHITE PLAINS':   '6513',
  'YONKERS':        '6511',
};

// What the POS calls an order it could not place. Its taxable side is the
// whole point of this page — see stRollup.
const ST_UNKNOWN = 'Unknown jurisdiction';

const stKey = (y, m) => `${y}-${m}`;
const stNum = v => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const stR2 = n => Math.round(n * 100) / 100;

function stStore() {
  if (!appData.salesTaxJurisdictions) appData.salesTaxJurisdictions = {};
  return appData.salesTaxJurisdictions;
}
function stMonth(y, m) {
  const s = stStore();
  const k = stKey(y, m);
  if (!s[k]) s[k] = {};
  return s[k];
}

// The user's own mapping wins over the default, and an explicit '' means
// "I have looked at this and it has no line yet" -- different from never
// having seen it, which is why a blank is stored rather than deleted.
function stCodeFor(name) {
  const over = (appData.salesTaxCodes || {})[name];
  if (over !== undefined) return over;
  const d = ST_DEFAULT_CODES[String(name || '').trim().toUpperCase()];
  return d === undefined ? null : d;
}

function stLineFor(code) {
  const over = (appData.salesTaxLines || {})[code];
  return Object.assign({ label: '', rate: null }, ST_LINES[code] || {}, over || {});
}

// Most places in Westchester file under the rest-of-county line, so that is
// worth OFFERING on an unmapped name. It is never applied: the one case it
// would get wrong -- a delivery outside the county -- is the expensive one.
function stSuggestCode(name) {
  const n = String(name || '').trim().toUpperCase();
  if (n === ST_UNKNOWN.toUpperCase()) return null;
  if (ST_DEFAULT_CODES[n]) return ST_DEFAULT_CODES[n];
  return '5581';
}

// ---------------------------------------------------------------------------
// Reading the report
//
// The Transactions sheet, never the Summary one. The Summary carries the same
// figures -- verified to the cent against a real three-day export -- but it
// has no dates, so a file spanning two months could not be split between them
// and a re-import of three days would have to overwrite a whole month. Per
// order, per day, it can only ever correct the days it actually covers.
// ---------------------------------------------------------------------------

const ST_COLS = {
  date:   'activity date',
  jur:    'tax jurisdiction',
  taxable:'taxable amount',
  nontax: 'non-taxable amount',
  rate:   'tax rate',
  coll:   'tax collected',
};

function stFindHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const cells = (rows[i] || []).map(c => String(c == null ? '' : c).trim().toLowerCase());
    if (cells.indexOf(ST_COLS.jur) >= 0 && cells.indexOf(ST_COLS.taxable) >= 0) {
      return { row: i, cells };
    }
  }
  return null;
}

// Money cells are checked for shape rather than trusted, the same rule the day
// book importer follows: a blank name or a merged cell shifts the whole stride
// and every figure after it lands in the wrong column, still looking like a
// number. Better to refuse a row and say which than to file it wrongly.
function stLooksMoney(v) {
  if (v === null || v === undefined || v === '') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  return /^-?\$?\s*[\d,]*\.?\d*$/.test(String(v).trim());
}

function stReadTaxReport(wb) {
  const sheet = wb.sheets['Transactions'] ||
                wb.sheets[Object.keys(wb.sheets).find(n => /transaction/i.test(n)) || ''];
  if (!sheet) {
    return { entries: [], problems: ['That file has no Transactions sheet. ' +
      'Export the sales tax report again and keep both sheets — the Summary ' +
      'sheet alone carries no dates, so it cannot be filed by quarter.'] };
  }
  const head = stFindHeader(sheet);
  if (!head) {
    return { entries: [], problems: ['Could not find the column headings ' +
      '(Tax Jurisdiction, Taxable Amount) on the Transactions sheet.'] };
  }
  const at = name => head.cells.indexOf(name);
  const iDate = at(ST_COLS.date), iJur = at(ST_COLS.jur);
  const iTax = at(ST_COLS.taxable), iNon = at(ST_COLS.nontax);
  const iRate = at(ST_COLS.rate), iColl = at(ST_COLS.coll);
  const missing = Object.keys(ST_COLS).filter(k => at(ST_COLS[k]) < 0)
    .map(k => ST_COLS[k]);
  if (missing.length) {
    return { entries: [], problems: ['The Transactions sheet is missing ' +
      missing.join(', ') + '.'] };
  }

  const entries = [], problems = [];
  for (let i = head.row + 1; i < sheet.length; i++) {
    const r = sheet[i] || [];
    if (r.every(c => c === null || c === undefined || c === '')) continue;
    const jur = String(r[iJur] == null ? '' : r[iJur]).trim();
    if (!jur) continue;
    const bad = [iTax, iNon, iRate, iColl].filter(c => !stLooksMoney(r[c]));
    if (bad.length) {
      problems.push(`Row ${i + 1} (${jur}) has something that is not a number ` +
                    `where a figure should be — the row was left out.`);
      continue;
    }
    const d = typeof xlsxSerialDate === 'function' ? xlsxSerialDate(r[iDate]) : null;
    if (!d) {
      problems.push(`Row ${i + 1} (${jur}) has no readable date — left out.`);
      continue;
    }
    entries.push({
      y: d.y, m: d.m, d: d.d, iso: d.iso, jurisdiction: jur,
      taxable: stNum(r[iTax]), nontaxable: stNum(r[iNon]),
      rate: stNum(r[iRate]), collected: stNum(r[iColl]),
    });
  }
  return { entries, problems };
}

// One bucket per day per jurisdiction. Refunds and cancellations carry
// negative figures and are kept: the return reports the period NET, and the
// report's own Summary totals include them, which is what makes the two tie.
function stBuildDays(entries) {
  const days = {}, rateConflicts = [];
  entries.forEach(e => {
    const k = stKey(e.y, e.m);
    const month = days[k] || (days[k] = {});
    const day = month[e.d] || (month[e.d] = {});
    const b = day[e.jurisdiction] ||
              (day[e.jurisdiction] = { x: 0, n: 0, c: 0, r: e.rate });
    // A rate that moves inside one day for one place is either a rate change
    // or a POS fault, and both are worth seeing rather than averaging away.
    if (Math.abs(b.r - e.rate) > 1e-9 && Math.abs(e.taxable) > 0.005) {
      rateConflicts.push({ iso: e.iso, jurisdiction: e.jurisdiction,
                           had: b.r, saw: e.rate });
    }
    b.x = stR2(b.x + e.taxable);
    b.n = stR2(b.n + e.nontaxable);
    b.c = stR2(b.c + e.collected);
  });
  return { days, rateConflicts };
}

// ---------------------------------------------------------------------------
// The rollup
// ---------------------------------------------------------------------------

// monthKeys is the quarter, as dsTaxReport builds it: New York's quarters are
// not calendar ones, and Dec-Feb straddles a year end.
function stRollup(monthKeys) {
  const store = stStore();
  const byJur = {};
  monthKeys.forEach(k => {
    const month = store[k] || {};
    Object.keys(month).forEach(d => {
      const day = month[d] || {};
      Object.keys(day).forEach(j => {
        const v = day[j] || {};
        const b = byJur[j] || (byJur[j] = { taxable: 0, nontaxable: 0, collected: 0, rates: [] });
        b.taxable += stNum(v.x);
        b.nontaxable += stNum(v.n);
        b.collected += stNum(v.c);
        const r = stNum(v.r);
        if (!b.rates.some(x => Math.abs(x - r) < 1e-9)) b.rates.push(r);
      });
    });
  });

  const lines = {}, unmapped = [];
  let unknown = null;
  Object.keys(byJur).sort().forEach(j => {
    const b = byJur[j];
    b.taxable = stR2(b.taxable);
    b.nontaxable = stR2(b.nontaxable);
    b.collected = stR2(b.collected);
    b.jurisdiction = j;
    if (j === ST_UNKNOWN) { unknown = b; return; }
    const code = stCodeFor(j);
    if (!code) { unmapped.push(b); return; }
    const line = lines[code] || (lines[code] = {
      code, taxable: 0, nontaxable: 0, collected: 0, jurisdictions: [], reportedRates: [],
    });
    line.taxable = stR2(line.taxable + b.taxable);
    line.nontaxable = stR2(line.nontaxable + b.nontaxable);
    line.collected = stR2(line.collected + b.collected);
    line.jurisdictions.push(j);
    b.rates.forEach(r => {
      if (r > 0 && !line.reportedRates.some(x => Math.abs(x - r) < 1e-9)) line.reportedRates.push(r);
    });
  });

  // Column F is computed at the STATUTORY rate, not at whatever was charged --
  // that is what the form does, and it is why an under-charging till costs the
  // shop its own margin rather than the state its tax. Where no statutory rate
  // is known the reported one stands in, and the row says so.
  const rows = Object.keys(lines).sort().map(code => {
    const line = lines[code];
    const def = stLineFor(code);
    const rate = def.rate == null
      ? (line.reportedRates.length === 1 ? line.reportedRates[0] : null)
      : def.rate;
    const due = rate == null ? null : stR2(line.taxable * rate);
    return Object.assign(line, {
      label: def.label,
      rate,
      rateIsReported: def.rate == null,
      due,
      difference: due == null ? null : stR2(line.collected - due),
      // A till charging a rate the state does not levy is a finding in itself:
      // short on every sale, invisibly, and owed anyway because F is computed.
      rateMismatch: def.rate != null && line.reportedRates.length > 0 &&
        line.reportedRates.some(r => Math.abs(r - def.rate) > 1e-9),
    });
  });

  const tot = rows.reduce((s, r) => ({
    taxable: stR2(s.taxable + r.taxable),
    nontaxable: stR2(s.nontaxable + r.nontaxable),
    collected: stR2(s.collected + r.collected),
    due: r.due == null ? s.due : stR2(s.due + r.due),
  }), { taxable: 0, nontaxable: 0, collected: 0, due: 0 });

  return { rows, unmapped, unknown, totals: tot, hasData: Object.keys(byJur).length > 0 };
}

// The quarter's month keys, in the shape the store uses. Mirrors
// DS_QUARTERS so the two halves of the Sales Tax page always cover the same
// period -- deriving it separately is how they would come to disagree.
function stQuarterKeys(year, quarter) {
  const spec = (typeof DS_QUARTERS !== 'undefined' && DS_QUARTERS[quarter]) || null;
  if (!spec) return [];
  return spec.months.map(([off, m]) => stKey(year + off, m));
}

// What the day book holds for the same months, from the OneStem channels
// alone. Comparing against the whole day book would show a false gap for
// December, when FloraNext is still running beside it and has no jurisdiction
// data at all.
function stDayBookTaxable(monthKeys) {
  if (typeof osIds !== 'function' || typeof appData === 'undefined') return null;
  const mine = osIds();
  let taxable = 0, seen = false;
  monthKeys.forEach(k => {
    const month = (appData.dailySales || {})[k] || {};
    Object.keys(month).forEach(d => {
      const day = month[d] || {};
      Object.keys(day).forEach(ch => {
        if (!mine.has(ch)) return;
        seen = true;
        taxable += stNum((day[ch] || {}).x);
      });
    });
  });
  return seen ? stR2(taxable) : null;
}

// ---------------------------------------------------------------------------
// The import
// ---------------------------------------------------------------------------
let stImport = null;

function stLoadTaxReport(evt) {
  const file = evt.target.files && evt.target.files[0];
  evt.target.value = '';
  if (!file) return;
  file.arrayBuffer()
    .then(buf => xlsxRead(buf))
    .then(wb => stBuildImport(wb, file.name))
    .catch(err => notify('Could not read that spreadsheet: ' + (err && err.message || err), true));
}

function stBuildImport(wb, fileName) {
  const read = stReadTaxReport(wb);
  if (!read.entries.length) {
    notify(read.problems[0] || 'No rows found in that report.', true);
    return;
  }
  const built = stBuildDays(read.entries);

  // What is already held for the days this file covers, so the preview can say
  // what changes rather than only what arrives. A re-import of the same days is
  // a correction; a re-import of a shorter range must not look like a loss.
  const store = stStore();
  let dayCount = 0, newDays = 0, changedDays = 0;
  const months = {};
  Object.keys(built.days).forEach(k => {
    Object.keys(built.days[k]).forEach(d => {
      dayCount++;
      const had = (store[k] || {})[d];
      if (!had) newDays++;
      else if (JSON.stringify(had) !== JSON.stringify(built.days[k][d])) changedDays++;
      months[k] = (months[k] || 0) + 1;
    });
  });

  const totals = read.entries.reduce((s, e) => ({
    taxable: s.taxable + e.taxable,
    nontaxable: s.nontaxable + e.nontaxable,
    collected: s.collected + e.collected,
  }), { taxable: 0, nontaxable: 0, collected: 0 });

  const names = {};
  read.entries.forEach(e => { names[e.jurisdiction] = true; });
  const fresh = Object.keys(names).filter(j => j !== ST_UNKNOWN && !stCodeFor(j)).sort();

  const isos = read.entries.map(e => e.iso).sort();

  stImport = {
    days: built.days, rateConflicts: built.rateConflicts, problems: read.problems,
    file: fileName, dayCount, newDays, changedDays, months, fresh,
    rows: read.entries.length,
    totals: { taxable: stR2(totals.taxable), nontaxable: stR2(totals.nontaxable),
              collected: stR2(totals.collected) },
    from: isos[0], to: isos[isos.length - 1],
  };
  renderSalesTaxPanel();
}

function stApplyTaxImport() {
  if (!stImport) return;
  const store = stStore();
  Object.keys(stImport.days).forEach(k => {
    if (!store[k]) store[k] = {};
    // Replace each day outright. Per day, not per month, so a three-day export
    // corrects three days instead of wiping the rest of the month around them.
    Object.keys(stImport.days[k]).forEach(d => { store[k][d] = stImport.days[k][d]; });
  });
  const n = stImport.dayCount;
  stImport = null;
  saveData();
  renderSalesTaxPanel();
  notify(`Imported ${n} day${n === 1 ? '' : 's'} of jurisdiction figures`);
}

function stDismissTaxImport() { stImport = null; renderSalesTaxPanel(); }

function stSetCode(name, code) {
  if (!appData.salesTaxCodes) appData.salesTaxCodes = {};
  const c = String(code || '').trim();
  // A blank is STORED, not deleted: "looked at, no line yet" and "never seen"
  // are different, and only the first should stop the page offering again.
  appData.salesTaxCodes[name] = c;
  saveData();
  renderSalesTaxPanel();
}

function stSetLineRate(code, pct) {
  const n = Number(pct);
  if (!Number.isFinite(n) || n < 0 || n > 25) { notify('Rate looks wrong', true); return; }
  if (!appData.salesTaxLines) appData.salesTaxLines = {};
  const cur = appData.salesTaxLines[code] || {};
  appData.salesTaxLines[code] = Object.assign({}, cur, { rate: n / 100 });
  saveData();
  renderSalesTaxPanel();
}

function stAddYear(y) {
  if (!Array.isArray(appData.years)) appData.years = [];
  if (!appData.years.includes(y)) {
    appData.years.push(y);
    appData.years.sort((a, b) => a - b);
    saveData();
  }
  if (typeof updateYearSelects === 'function') updateYearSelects();
  stSetView(y, stQuarter);
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

const stPct = r => (r == null ? '—' : (r * 100).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') + '%');

function stCodeBox(name, value, suggestion) {
  return `<input type="text" value="${escHtml(value || '')}" maxlength="6" placeholder="code"
    onchange="stSetCode('${jsArg(name)}', this.value)"
    style="width:62px;font-family:Inter,sans-serif;font-size:0.74rem;padding:2px 5px;
           border:1px solid var(--border);border-radius:4px;background:var(--surface)">`
    + (suggestion ? ` <a href="#" onclick="stSetCode('${jsArg(name)}','${jsArg(suggestion)}');return false"
         style="font-size:0.68rem;color:var(--link)">use ${escHtml(suggestion)}</a>` : '');
}

function stJurisdictionHtml(year, quarter) {
  const keys = stQuarterKeys(year, quarter);
  const r = stRollup(keys);
  const store = stStore();

  // Figures held for a quarter the year list cannot reach. December 2026 is
  // Q1 2027 for filing, and until 2027 exists there is no way to select it --
  // an import that lands nowhere visible reads as an import that failed.
  const stranded = [];
  Object.keys(store).forEach(k => {
    if (!Object.keys(store[k] || {}).length) return;
    const [ky, km] = k.split('-').map(Number);
    // Which filing quarter does this calendar month belong to? Every month
    // sits in exactly one. December carries an offset of -1, so a December
    // calendar year is one BEHIND its filing year -- hence the subtraction.
    const quarters = typeof DS_QUARTERS !== 'undefined' ? DS_QUARTERS : [];
    const q = quarters.findIndex(spec => spec.months.some(([, m]) => m === km));
    if (q < 0) return;
    const spec = quarters[q];
    const off = spec.months.find(([, m]) => m === km)[0];
    const fy = ky - off;
    if (!(appData.years || []).includes(fy) && !stranded.some(s => s.y === fy && s.q === q)) {
      stranded.push({ y: fy, q, label: spec.label });
    }
  });

  const dayBook = stDayBookTaxable(keys);
  const gap = dayBook == null ? null : stR2(dayBook - r.totals.taxable);

  const table = !r.hasData ? '' : `
    <div class="staging-table-wrap">
      <table>
        <thead><tr>
          <th style="width:70px">Code</th><th>Files as</th><th>Jurisdictions</th>
          <th style="text-align:right">Taxable sales</th>
          <th style="text-align:right">Rate</th>
          <th style="text-align:right">Tax due</th>
          <th style="text-align:right">Collected</th>
          <th style="text-align:right">Difference</th>
        </tr></thead>
        <tbody>
          ${r.rows.map(row => `<tr>
            <td style="font-weight:600">${escHtml(row.code)}</td>
            <td style="font-size:0.76rem">${escHtml(row.label || '—')}</td>
            <td style="font-size:0.72rem;color:var(--ink-soft)">${row.jurisdictions.map(escHtml).join(', ')}</td>
            <td class="amount-in" style="text-align:right;white-space:nowrap">${fmt(row.taxable)}</td>
            <td style="text-align:right;white-space:nowrap">${stPct(row.rate)}${
              row.rateIsReported ? ' <span style="color:var(--mist);font-size:0.68rem" title="Taken from the report; no statutory rate is set for this code">as charged</span>' : ''}</td>
            <td style="text-align:right;white-space:nowrap;font-weight:600">${row.due == null ? '—' : fmt(row.due)}</td>
            <td style="text-align:right;white-space:nowrap;color:var(--ink-soft)">${fmt(row.collected)}</td>
            <td style="text-align:right;white-space:nowrap;color:${
              row.difference == null ? 'var(--mist)'
                : Math.abs(row.difference) < 0.05 ? 'var(--mist)' : 'var(--red)'}">${
              row.difference == null ? '—'
                : Math.abs(row.difference) < 0.005 ? '—'
                : (row.difference > 0 ? '+' : '') + fmt(row.difference)}</td>
          </tr>${row.rateMismatch ? `<tr><td></td><td colspan="7" style="font-size:0.72rem;color:var(--red);padding-top:0">
            The till charged ${row.reportedRates.map(stPct).join(' and ')} on this line, not ${stPct(row.rate)}.
            Tax due is worked out at the rate the state levies, so the difference is the shop's,
            not the state's — and it repeats on every sale until the till is changed.</td></tr>` : ''}`).join('')}
          <tr style="font-weight:600;border-top:2px solid var(--blue-light)">
          <td colspan="3">Total</td>
          <td class="amount-in" style="text-align:right;white-space:nowrap">${fmt(r.totals.taxable)}</td>
          <td></td>
          <td style="text-align:right;white-space:nowrap">${fmt(r.totals.due)}</td>
          <td style="text-align:right;white-space:nowrap">${fmt(r.totals.collected)}</td>
          <td style="text-align:right;white-space:nowrap">${
            Math.abs(r.totals.collected - r.totals.due) < 0.005 ? '—'
              : (r.totals.collected > r.totals.due ? '+' : '') + fmt(stR2(r.totals.collected - r.totals.due))}</td>
          </tr>
        </tbody>
      </table>
    </div>`;

  return `
    <div class="ledger-wrap" style="margin-top:18px">
      <div class="ledger-header">
        <h3>By jurisdiction — what the return asks for</h3>
        <span style="font-size:0.72rem;color:var(--mist)">
          Taxable sales per reporting code. The return computes the tax from these,
          so the collected column is the check, not the figure you file.</span>
      </div>
      <div style="padding:${r.hasData ? '0 0 14px' : '14px 16px'}">
        ${!r.hasData ? `<div style="font-size:0.78rem;color:var(--ink-soft)">
            Nothing imported for this quarter yet. The sales tax report below is what fills it in.
          </div>` : ''}
        ${table}
      </div>

      ${r.unknown && r.unknown.taxable > 0.005 ? `
        <div style="margin:0 16px 14px;padding:10px;border-radius:6px;background:var(--red-light);border:1px solid var(--red)">
          <strong style="font-size:0.82rem">${fmt(r.unknown.taxable)} of taxable sales had no tax charged at all</strong>
          <div style="font-size:0.75rem;color:var(--ink-soft);margin-top:4px">
            The till recorded these under <em>${escHtml(ST_UNKNOWN)}</em> at 0%, and collected nothing.
            That is what an out-of-state delivery does: no New York jurisdiction resolves, so the rate
            falls to zero. For a florist an out-of-state delivery is a wire order, and a wire order is
            taxed where the order is TAKEN — here — so these belong on a line above at the local rate.
            They are left out of the totals until a line is chosen for them, rather than quietly added
            to one. Exempt sales land in the same bucket harmlessly, showing taxable 0;
            it is a figure above zero that means tax was missed.
            ${r.unknown.nontaxable ? `<div style="margin-top:4px">(Also ${fmt(r.unknown.nontaxable)}
              of genuinely non-taxable sales here — house accounts, churches, test orders.
              Those are fine.)</div>` : ''}
          </div>
        </div>` : ''}

      ${r.unmapped.length ? `
        <div style="margin:0 16px 14px;padding:10px;border-radius:6px;background:#fff3cd;border:1px solid #ffc107">
          <strong style="font-size:0.82rem">${r.unmapped.length} place${r.unmapped.length === 1 ? ' has' : 's have'} no reporting code yet</strong>
          <div style="font-size:0.75rem;color:var(--ink-soft);margin:4px 0 8px">
            Left out of the totals above rather than added to the county line. Most places in
            Westchester file under 5581, but a delivery outside it does not — which is why this
            asks instead of assuming.
          </div>
          ${r.unmapped.map(u => `<div style="display:flex;gap:8px;align-items:center;margin-bottom:4px;font-size:0.76rem">
            <span style="min-width:170px">${escHtml(u.jurisdiction)}</span>
            <span style="min-width:90px;text-align:right">${fmt(u.taxable)}</span>
            <span style="min-width:60px;text-align:right;color:var(--mist)">${stPct(u.rates[0])}</span>
            ${stCodeBox(u.jurisdiction, stCodeFor(u.jurisdiction) || '', stSuggestCode(u.jurisdiction))}
          </div>`).join('')}
        </div>` : ''}

      ${stranded.length ? `
        <div style="margin:0 16px 14px;padding:10px;border-radius:6px;background:var(--paper);border:1px solid var(--border)">
          <strong style="font-size:0.8rem">Figures are held for a quarter you cannot select yet</strong>
          <div style="font-size:0.75rem;color:var(--ink-soft);margin-top:4px">
            ${stranded.map(s => `Q${s.q + 1} ${s.y} (${escHtml(s.label)}) —
              <a href="#" onclick="stAddYear(${s.y});return false" style="color:var(--link)">add ${s.y}</a>`).join('<br>')}
            <div style="margin-top:4px">New York's year runs December to November, so December's sales
            are filed in the following year's first quarter.</div>
          </div>
        </div>` : ''}

      ${r.hasData && gap != null && Math.abs(gap) > 0.5 ? `
        <div style="margin:0 16px 14px;font-size:0.74rem;color:var(--ink-soft);padding:8px 10px;border-left:2px solid var(--border)">
          The day book holds ${fmt(dayBook)} of taxable sales from the till for these months, against
          ${fmt(r.totals.taxable)} here — a difference of ${fmt(Math.abs(gap))}.
          The two come from different exports of the same sales, so they should agree; a gap usually
          means one of the two was imported for a shorter run of days than the other. Only the till's
          own channels are counted, so anything still coming through FloraNext is not part of this.
        </div>` : ''}

      ${r.hasData ? `
        <div style="margin:0 16px 14px;font-size:0.72rem;color:var(--mist)">
          Codes and rates are Publication 718's, effective 1 March 2025, and are editable — the return
          in front of you is the authority. This covers Column C only; Column D, tax on things the shop
          bought for itself without paying tax, is not in any sales report.
        </div>` : ''}
    </div>

    ${stTaxImportHtml()}`;
}

function stTaxImportHtml() {
  if (!stImport) {
    return `
      <div class="staging-area" style="margin-top:16px">
        <h3>Import the sales tax report</h3>
        <p style="color:var(--mist);font-size:0.78rem;margin:4px 0 10px">
          OneStem &rarr; Sales &rarr; <em>Sales Tax Report</em>, by date range. It is read from the
          <em>Transactions</em> sheet, which carries a date per order, so one file can cover a whole
          quarter and a shorter one corrects only the days it covers.
        </p>
        <button class="btn btn-outline" onclick="document.getElementById('st-tax-file').click()">📂 Choose spreadsheet</button>
        <input type="file" id="st-tax-file" accept=".xlsx" style="display:none" onchange="stLoadTaxReport(event)">
      </div>`;
  }

  const i = stImport;
  const monthLabel = k => {
    const [y, m] = k.split('-').map(Number);
    return `${MONTHS_SHORT[m]} ${y}`;
  };
  return `
    <div class="staging-area" style="margin-top:16px;border:2px solid var(--blue-light)">
      <h3>Ready to import — ${escHtml(i.file)}</h3>
      <div style="font-size:0.78rem;margin:6px 0 10px">
        <div><strong>${i.rows}</strong> rows over <strong>${i.dayCount}</strong> day${i.dayCount === 1 ? '' : 's'},
             ${escHtml(i.from)} to ${escHtml(i.to)}
             (${Object.keys(i.months).sort().map(monthLabel).join(', ')})</div>
        <div style="color:var(--ink-soft);margin-top:3px">
          Taxable ${fmt(i.totals.taxable)} · non-taxable ${fmt(i.totals.nontaxable)} ·
          collected ${fmt(i.totals.collected)}
        </div>
        <div style="color:var(--ink-soft);margin-top:3px">
          ${i.newDays} new day${i.newDays === 1 ? '' : 's'}${
            i.changedDays ? `, <strong>${i.changedDays}</strong> that will change` : ''}${
            i.dayCount - i.newDays - i.changedDays ? `, ${i.dayCount - i.newDays - i.changedDays} unchanged` : ''}.
          Only these days are touched.
        </div>
      </div>

      ${i.fresh.length ? `<div style="font-size:0.75rem;padding:8px 10px;border-radius:6px;background:#fff3cd;border:1px solid #ffc107;margin-bottom:10px">
        <strong>${i.fresh.length} place${i.fresh.length === 1 ? '' : 's'} not seen before:</strong>
        ${i.fresh.map(escHtml).join(', ')}. They will need a reporting code before they count towards a total.
      </div>` : ''}

      ${i.rateConflicts.length ? `<div style="font-size:0.75rem;padding:8px 10px;border-radius:6px;background:var(--red-light);border:1px solid var(--red);margin-bottom:10px">
        <strong>Two different rates on one day for one place:</strong>
        ${i.rateConflicts.slice(0, 5).map(c =>
          `${escHtml(c.jurisdiction)} on ${escHtml(c.iso)} (${stPct(c.had)} and ${stPct(c.saw)})`).join('; ')}${
          i.rateConflicts.length > 5 ? ` and ${i.rateConflicts.length - 5} more` : ''}.
        Either a rate changed mid-period or the till is inconsistent. Worth knowing which.
      </div>` : ''}

      ${i.problems.length ? `<div style="font-size:0.75rem;padding:8px 10px;border-radius:6px;background:var(--paper);border:1px solid var(--border);margin-bottom:10px">
        <strong>${i.problems.length} row${i.problems.length === 1 ? '' : 's'} left out:</strong>
        <ul style="margin:4px 0 0 16px">${i.problems.slice(0, 6).map(p => `<li>${escHtml(p)}</li>`).join('')}</ul>
      </div>` : ''}

      <div style="display:flex;gap:8px">
        <button class="btn btn-primary" onclick="stApplyTaxImport()">Import ${i.dayCount} day${i.dayCount === 1 ? '' : 's'}</button>
        <button class="btn btn-outline" onclick="stDismissTaxImport()">Cancel</button>
      </div>
    </div>`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ST_LINES, ST_DEFAULT_CODES, ST_UNKNOWN, ST_COLS,
    stKey, stNum, stR2, stCodeFor, stLineFor, stSuggestCode, stLooksMoney,
    stFindHeader, stReadTaxReport, stBuildDays, stRollup, stQuarterKeys,
    stDayBookTaxable, stStore, stMonth, stPct,
  };
}
