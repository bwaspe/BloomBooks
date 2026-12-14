// ===========================================================================
// SALES MIX — what was SOLD, by kind.
//
// The cost tracker answers "what did we buy". Nothing answered "what did we
// sell", because OneStem's POS rings everything up as a CUSTOM ITEM, and a
// custom item belongs to no collection. So the website has Sympathy /
// Christmas / Fall and the till has a flat list of shortcut names, with
// nothing joining them. The Sales Statistics export reflects that exactly:
// `Sales by product type` is two columns, a name and a dollar figure. No
// quantity, no category, and on OneStem's own screen the rows are not even
// clickable.
//
// This reads that section and rolls it up into groups the shop thinks in.
//
// WHY THE ANSWERS ARE PER NAME, NOT A KEYWORD ENGINE
//
// The cost side (ctGuessFamily) matches keywords because invoice text is
// free-typed and endless -- every supplier spells a rose differently. These
// names are not that. They are the shop's OWN shortcut list: a couple of dozen
// entries, stable for months, that the owner typed. So the owner's ANSWER is
// stored against the name itself and is exact and final, while keywords serve
// only as the first guess for a name nobody has ruled on yet. That is a
// smaller mechanism than the family engine and a better fit for the data; do
// not "unify" the two without a reason, because the failure modes differ --
// a wrong keyword here would silently re-file a name already answered.
//
// WHY AN AMBIGUOUS NAME IS LEFT UNASSIGNED RATHER THAN GUESSED
//
// `Seasonal`, `Long Low`, `Wreath`, `Vase`, `Flowers` and `Gift` genuinely
// cannot be read off the name. A wreath is Christmas or sympathy depending on
// the week. Guessing produces a number that looks right and is wrong, and
// nobody ever checks it; leaving it unassigned puts the question on screen
// where it is answered once and for good. Flag, never force -- the same rule
// the repricing flag and the holiday pinning already follow.
//
// THE CHECK THAT MATTERS: every row lands in exactly one group or in
// unassigned, so the parts must sum to the export's own product total. If they
// ever do not, the rollup has lost a line and the whole screen is a lie.
// smRollup returns `reconciles` for precisely that, and the test asserts it.
// ===========================================================================

function smNorm(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();
}

// Display order, not alphabetical: the groups the shop asks about first come
// first. `Uncategorized` is OneStem's own bucket for a sale rung up with no
// product type at all -- it is an answer, not a question, so it is a group
// here rather than something to assign.
const SM_GROUPS = ['Everyday', 'Sympathy', 'Christmas', 'Roses', 'Plants', 'Uncategorized'];

// Longest keyword wins, so a specific name beats a generic one no matter what
// order these sit in. Two pairs are deliberate duplicates of a sort:
//   - `sympathy` (8) beats nothing, because there is NO plain `wreath` rule --
//     adding one would drag "Sympathy Wreath" toward Christmas on length alone.
//   - `pointsettia` is the shop's own misspelling, live in the data as its own
//     shortcut. Both spellings are listed rather than corrected, because the
//     export says what the till says.
const DEFAULT_SALES_RULES = [
  ['sympathy', 'Sympathy'], ['funeral', 'Sympathy'], ['casket', 'Sympathy'],
  ['standing spray', 'Sympathy'], ['altar', 'Sympathy'], ['grave', 'Sympathy'],
  ['cemetery', 'Sympathy'],

  ['christmas', 'Christmas'], ['poinsettia', 'Christmas'], ['pointsettia', 'Christmas'],
  ['boxwood', 'Christmas'], ['sleigh', 'Christmas'], ['hanukkah', 'Christmas'],

  ['rose', 'Roses'],

  ['plant', 'Plants'], ['orchid', 'Plants'],

  ['bouquet', 'Everyday'], ['arrangement', 'Everyday'],

  ['uncategorized', 'Uncategorized'], ['uncategorised', 'Uncategorized']
];

// "Put this back on the open list." It has to be a STORED answer rather than
// the absence of one: deleting the answer for a name a keyword already guesses
// -- `Plant`, say -- just lets the keyword file it again, so the × beside it
// appeared to do nothing at all. Caught in the browser, not in the unit tests,
// because both halves were individually correct.
const SM_ASK = '?';

// answers: { normalisedName: 'Group' | SM_ASK } — the owner's exact rulings,
// which win outright, keywords included. Returns '' when nothing settles it or
// when they have asked to be asked, which is the signal to put it on the list.
function smGuessGroup(name, answers) {
  const key = smNorm(name);
  if (!key) return '';
  if (answers && answers[key]) return answers[key] === SM_ASK ? '' : answers[key];
  const rules = DEFAULT_SALES_RULES.slice().sort((a, b) => b[0].length - a[0].length);
  for (const [kw, group] of rules) if (key.includes(kw)) return group;
  return '';
}

// ---------------------------------------------------------------------------
// Reading the export
// ---------------------------------------------------------------------------

// The Summary sheet is a stack of little tables separated by blank rows:
// a heading row, a column-header row, then the data. We want the one under
// "Sales by product type" and must stop at the blank row before the next
// heading ("Sales by customer"), or the customer list silently becomes
// product types -- with plausible-looking money against every name.
function smReadProductTypes(wb) {
  const rows = (wb && wb.sheets && (wb.sheets['Summary'] || wb.sheets[(wb.names || [])[0]])) || [];
  const cell = (r, i) => (r && r[i] !== undefined && r[i] !== null) ? r[i] : '';

  let start = -1;
  for (let i = 0; i < rows.length; i++) {
    if (smNorm(cell(rows[i], 0)).indexOf('sales by product type') === 0) { start = i; break; }
  }
  if (start < 0) return null;

  // Skip the heading, then the column-header row if that is what follows. It is
  // identified by its second cell not being a number -- "Sales" rather than a figure.
  let i = start + 1;
  if (i < rows.length && typeof cell(rows[i], 1) !== 'number') i++;

  const out = [];
  for (; i < rows.length; i++) {
    const name = String(cell(rows[i], 0)).trim();
    const val = cell(rows[i], 1);
    if (!name && val === '') break;            // blank row — table over
    if (typeof val !== 'number') break;        // next heading
    out.push({ name, sales: val });
  }
  if (!out.length) return null;

  // The period, off the subtitle row. The export writes an EN DASH between the
  // dates, not a hyphen, so this matches on "two ISO dates with something
  // between them" rather than on the separator.
  let from = '', to = '';
  for (let j = 0; j < Math.min(rows.length, 6); j++) {
    const m = String(cell(rows[j], 0)).match(/(\d{4}-\d{2}-\d{2})\D+(\d{4}-\d{2}-\d{2})/);
    if (m) { from = m[1]; to = m[2]; break; }
  }

  // "Total sales" from the same sheet is the WHOLE receipt — it includes
  // delivery, tax, tips and wire, so it is deliberately NOT the product total
  // and must never be used to check this rollup. Kept only to show the gap.
  let totalSales = null;
  for (let j = 0; j < Math.min(rows.length, 10); j++) {
    if (smNorm(cell(rows[j], 0)) === 'total sales' && typeof cell(rows[j], 1) === 'number') {
      totalSales = cell(rows[j], 1); break;
    }
  }

  const products = out.reduce((s, r) => s + r.sales, 0);
  return { from, to, rows: out, products: Math.round(products * 100) / 100, totalSales };
}

function smPeriodKey(read) {
  return (read && read.from && read.to) ? (read.from + '_' + read.to) : '';
}

// ---------------------------------------------------------------------------
// The rollup
// ---------------------------------------------------------------------------

function smRollup(read, answers) {
  if (!read || !read.rows) return null;
  const r2 = n => Math.round(n * 100) / 100;

  const byGroup = {};
  const unassigned = [];
  read.rows.forEach(row => {
    const g = smGuessGroup(row.name, answers);
    if (!g) { unassigned.push(row); return; }
    if (!byGroup[g]) byGroup[g] = { group: g, sales: 0, members: [] };
    byGroup[g].sales += row.sales;
    byGroup[g].members.push(row);
  });

  // Known groups in their stated order, then anything the owner invented by
  // typing a group of their own, so a new name is never dropped off the screen.
  const order = SM_GROUPS.concat(Object.keys(byGroup).filter(g => SM_GROUPS.indexOf(g) < 0).sort());
  const groups = order.filter(g => byGroup[g]).map(g => {
    const e = byGroup[g];
    e.sales = r2(e.sales);
    e.members.sort((a, b) => b.sales - a.sales);
    return e;
  });

  unassigned.sort((a, b) => b.sales - a.sales);
  const assigned = r2(groups.reduce((s, g) => s + g.sales, 0));
  const open = r2(unassigned.reduce((s, u) => s + u.sales, 0));

  return {
    from: read.from, to: read.to,
    groups, unassigned,
    assigned, open,
    products: read.products,
    totalSales: read.totalSales,
    // Within a cent, because every figure here is money already rounded.
    reconciles: Math.abs(assigned + open - read.products) < 0.005
  };
}

// ---------------------------------------------------------------------------
// The screen
//
// Everything above is pure and tested; everything below touches appData and
// the DOM and is not. Two things are stored, and the split matters:
//   appData.salesMix     the imported ROWS, verbatim, per period. A snapshot,
//                        like a line item's price -- re-filing a name later
//                        must re-group history, never rewrite what was sold.
//   appData.salesGroups  the owner's answers, keyed on the normalised name.
// So the rollup is always derived, never stored. Change an answer and every
// period you have re-groups at once, which is the point.
// ---------------------------------------------------------------------------

function smArg(s) { return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }

// fmt() prints the magnitude only -- the ledger shows direction with a colour
// class instead, and that convention is right there and must not be changed.
// It is wrong HERE: a negative in this list is a refund sitting among sales,
// where nothing else carries the sign -- so a cancelled order printed as a
// POSITIVE figure, reading as money taken when it was money given back. The
// group totals were always correct; only the printing was not.
function smMoney(n) { return (n < 0 ? '-' : '') + fmt(n); }

function smStore()   { if (!appData.salesMix) appData.salesMix = {}; return appData.salesMix; }
function smAnswers() { if (!appData.salesGroups) appData.salesGroups = {}; return appData.salesGroups; }

function smPeriods() {
  return Object.keys(smStore()).sort().reverse();
}

let smShown = '';

function smLoadExport(evt) {
  const file = evt.target.files && evt.target.files[0];
  evt.target.value = '';
  if (!file) return;
  file.arrayBuffer()
    .then(buf => xlsxRead(buf))
    .then(wb => {
      const read = smReadProductTypes(wb);
      if (!read) throw new Error('no "Sales by product type" table in that file — this wants the Sales STATISTICS export, not Sales Summary');
      const key = smPeriodKey(read);
      if (!key) throw new Error('could not read the date range from that file');
      smStore()[key] = { from: read.from, to: read.to, rows: read.rows,
                         products: read.products, totalSales: read.totalSales,
                         loadedAt: Date.now(), file: file.name };
      smShown = key;
      saveData();
      const roll = smRollup(read, smAnswers());
      notify(read.rows.length + ' product types read · ' +
             (roll.unassigned.length ? roll.unassigned.length + ' still to file' : 'all filed'));
      renderSalesMixPanel();
    })
    .catch(err => notify('Could not read that spreadsheet: ' + (err && err.message || err), true));
}

function smSetGroup(name, group) {
  const key = smNorm(name);
  if (!key) return;
  const a = smAnswers();
  // An empty choice means "ask me about this one", and is RECORDED as that --
  // see SM_ASK above for why deleting the answer is not the same thing.
  a[key] = group || SM_ASK;
  saveData();
  renderSalesMixPanel();
}

function smAskNewGroup(name) {
  const g = prompt('File "' + name + '" under which group?');
  if (g && g.trim()) smSetGroup(name, g.trim());
}

function smForget(key) {
  if (!confirm('Remove the imported figures for ' + key.replace('_', ' to ') +
               '?\n\nYour group answers are kept — only this period\u2019s numbers go.')) return;
  delete smStore()[key];
  if (smShown === key) smShown = '';
  saveData();
  renderSalesMixPanel();
}

function smGroupOptions(current) {
  const used = {};
  Object.values(smAnswers()).forEach(g => { if (g) used[g] = 1; });
  SM_GROUPS.forEach(g => used[g] = 1);
  const all = Object.keys(used).sort((a, b) => {
    const ia = SM_GROUPS.indexOf(a), ib = SM_GROUPS.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
  return '<option value="">not filed yet</option>' +
    all.map(g => `<option value="${escHtml(g)}"${g === current ? ' selected' : ''}>${escHtml(g)}</option>`).join('');
}

function renderSalesMixPanel() {
  const el = document.getElementById('salesmix-content');
  if (!el) return;
  const periods = smPeriods();
  const key = (smShown && smStore()[smShown]) ? smShown : (periods[0] || '');

  const importBtn = `
    <label class="btn btn-outline btn-sm no-print" style="cursor:pointer">
      Import a Sales Statistics export
      <input type="file" accept=".xlsx" style="display:none" onchange="smLoadExport(event)">
    </label>`;

  if (!key) {
    el.innerHTML = `
      <div class="ledger-wrap" style="padding:18px">
        <p style="font-size:0.85rem;margin:0 0 10px">
          OneStem rings every sale up as a custom item, and a custom item belongs to no
          collection — so its report is a flat list of till-shortcut names with no
          Sympathy, Christmas or Everyday behind them. Drop that list in here and it
          becomes groups you can read.</p>
        <p style="font-size:0.78rem;color:var(--mist);margin:0 0 14px">
          In OneStem: <strong>Reports &rsaquo; Sales Statistics</strong>, set the dates,
          then Export. It is the <strong>statistics</strong> file, not Sales Summary —
          that one carries money per order and no product types at all.</p>
        ${importBtn}
      </div>`;
    return;
  }

  const saved = smStore()[key];
  const roll = smRollup(saved, smAnswers());
  const pct = v => roll.products ? (v / roll.products * 100).toFixed(0) + '%' : '—';
  const gap = (saved.totalSales || 0) - roll.products;

  el.innerHTML = `
    <div class="ledger-wrap">
      <div class="ledger-header" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <h3 style="margin:0">What sold, by kind</h3>
        <span style="font-size:0.72rem;color:var(--mist)">
          ${escHtml(saved.from)} to ${escHtml(saved.to)} · ${saved.rows.length} product types</span>
        <span style="margin-left:auto;display:flex;gap:8px;align-items:center">
          ${periods.length > 1 ? `
            <select onchange="smShown=this.value;renderSalesMixPanel()" style="font-size:0.74rem">
              ${periods.map(p => `<option value="${escHtml(p)}"${p === key ? ' selected' : ''}>${escHtml(p.replace('_', ' to '))}</option>`).join('')}
            </select>` : ''}
          ${importBtn}
          <button class="btn btn-outline btn-sm no-print" onclick="smForget('${smArg(key)}')">Remove</button>
        </span>
      </div>

      ${!roll.reconciles ? `
        <div style="margin:10px 16px;padding:8px 10px;background:var(--paper);border-left:3px solid var(--red);font-size:0.76rem;color:var(--red)">
          The groups below sum to ${smMoney(roll.assigned + roll.open)} but the export says
          ${smMoney(roll.products)}. A line has been lost — do not trust this screen until
          that is explained.</div>` : ''}

      ${roll.unassigned.length ? `
        <div style="margin:10px 16px;padding:10px 12px;background:var(--paper);border-left:3px solid var(--blue-light)">
          <strong style="font-size:0.78rem">Still to file — ${smMoney(roll.open)} across
            ${roll.unassigned.length} name${roll.unassigned.length === 1 ? '' : 's'}</strong>
          <div style="font-size:0.72rem;color:var(--mist);margin:2px 0 8px">
            These cannot be read off the name — a wreath is Christmas or sympathy depending
            on the week. Answer once and it holds for every period, past and future.</div>
          <table style="width:100%;font-size:0.76rem">
            ${roll.unassigned.map(u => `
              <tr>
                <td>${escHtml(u.name)}</td>
                <td style="text-align:right;width:90px">${smMoney(u.sales)}</td>
                <td style="text-align:right;width:190px">
                  <select onchange="smSetGroup('${smArg(u.name)}', this.value)" style="font-size:0.74rem">
                    ${smGroupOptions('')}
                  </select>
                  <a href="#" onclick="smAskNewGroup('${smArg(u.name)}');return false"
                     style="color:var(--link);font-size:0.7rem;margin-left:6px"
                     title="File it under a group of your own">new…</a>
                </td>
              </tr>`).join('')}
          </table>
        </div>` : ''}

      <div class="staging-table-wrap">
        <table>
          <thead><tr>
            <th>Group</th><th style="text-align:right">Sales</th>
            <th style="text-align:right">Share</th><th>What is in it</th>
          </tr></thead>
          <tbody>
            ${roll.groups.map(grp => `
              <tr>
                <td><strong>${escHtml(grp.group)}</strong></td>
                <td style="text-align:right">${smMoney(grp.sales)}</td>
                <td style="text-align:right">${pct(grp.sales)}</td>
                <td style="font-size:0.72rem;color:var(--mist)">
                  ${grp.members.map(m => `
                    <span style="white-space:nowrap">${escHtml(m.name)}
                      <span style="opacity:.75">${smMoney(m.sales)}</span>
                      <a href="#" onclick="smSetGroup('${smArg(m.name)}', '');return false"
                         style="color:var(--link)" title="Unfile this name and ask again">×</a></span>`)
                    .join(' &nbsp;·&nbsp; ')}
                </td>
              </tr>`).join('')}
            ${roll.unassigned.length ? `
              <tr style="color:var(--mist)">
                <td><em>Still to file</em></td>
                <td style="text-align:right">${smMoney(roll.open)}</td>
                <td style="text-align:right">${pct(roll.open)}</td>
                <td style="font-size:0.72rem">${roll.unassigned.map(u => escHtml(u.name)).join(' · ')}</td>
              </tr>` : ''}
            <tr style="font-weight:600;border-top:2px solid var(--blue-light)">
              <td>Product sales</td>
              <td style="text-align:right">${smMoney(roll.products)}</td>
              <td style="text-align:right">100%</td>
              <td style="font-size:0.72rem;color:var(--mist);font-weight:400">
                ${saved.totalSales != null ? `
                  The export\u2019s own Total sales is ${smMoney(saved.totalSales)}; the
                  ${smMoney(gap)} difference is delivery, tax, tips and wire, which are not
                  product and are deliberately not grouped here.` : ''}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { smNorm, smGuessGroup, smReadProductTypes, smRollup, smPeriodKey,
                     SM_GROUPS, SM_ASK, DEFAULT_SALES_RULES };
}
