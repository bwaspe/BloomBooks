// Sales tax by jurisdiction — the figure the return actually asks for.
//
// ST-100 Step 3 is a grid: Column C taxable sales, Column E the rate, Column F
// the tax due COMPUTED as (C + D) x E. Nothing on it asks what the till took.
// So the taxable column is the input and the collected column is a check, and
// getting the GROUPING right is the whole job.
//
// The trap this file exists for: RATE DOES NOT IDENTIFY THE LINE. Westchester
// rest-of-county, Mount Vernon, New Rochelle and White Plains all levy 8.375%
// and file on four separate lines. Group by rate -- the obvious thing to do,
// and what a glance at the report invites -- and the four merge into one
// figure that belongs on none of them. Only Yonkers, at 8.875%, would survive
// that mistake intact, which is exactly why it would look like it worked.
const path = require('path');
const F = require('./fixtures');
const vm = require('vm');

function app() {
  const sb = F.sandbox({ setTimeout: () => 0 });
  sb.document.getElementById = () => null;
  sb.notify = (m, bad) => { sb.__note = { m, bad }; };
  sb.saveData = () => { sb.__saves = (sb.__saves || 0) + 1; };
  sb.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  vm.createContext(sb);
  vm.runInContext(F.src(['config.js', 'utils.js', 'ledger.js', 'import-trainer.js',
                         'daily-sales.js', 'payouts.js', 'stripe-fee.js',
                         'xlsx.js', 'onestem.js', 'jurisdiction.js']),
                  sb, { filename: 'bb.js' });
  vm.runInContext(`appData = { years: [2026], activeYear: 2026, transactions: {}, rules: [],
                               dailySales: {}, monthClose: {} };`, sb);
  return sb;
}

const get = (sb, e) => vm.runInContext(e, sb);
const call = (sb, fn, ...args) =>
  vm.runInContext(`${fn}(${args.map(a => JSON.stringify(a)).join(',')})`, sb);
const fail = [];
const t = (l, c, d) => { if (!c) fail.push(l); console.log('  ' + (c ? 'PASS' : 'FAIL') + '  ' + l + (d !== undefined ? '  [' + d + ']' : '')); };
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

// A workbook in the shape xlsxRead returns, so no file is needed for the
// refusal cases -- those have to be provoked, and a real export never will.
const HEAD = ['Order ID', 'Activity Date', 'Activity', 'Tax Jurisdiction',
              'Taxable Amount', 'Non-taxable Amount', 'Tax Rate', 'Tax Collected'];
const DEC1 = 46357, DEC2 = 46358, DEC3 = 46359;
const wbOf = (rows, head) => ({ sheets: { Transactions: [
  ['Sales Tax Report Transactions'], ['Dec 1, 2026 to Dec 3, 2026'], [],
  ['Orders and refunds'], head || HEAD, ...rows] } });
const row = (serial, jur, taxable, nontax, rate, coll, act) =>
  [90000, serial, act || 'Order placed', jur, taxable, nontax, rate, coll];

console.log('a place files where the state says, not where the rate suggests');
{
  const sb = app();
  t('Tuckahoe files under the county line', call(sb, 'stCodeFor', 'TUCKAHOE') === '5581');
  t('Yonkers has its own', call(sb, 'stCodeFor', 'YONKERS') === '6511');
  // The one that matters. 8.375% in both places; two different lines.
  t('New Rochelle has its own, despite sharing the county rate',
    call(sb, 'stCodeFor', 'NEW ROCHELLE') === '6861');
  t('Mount Vernon too', call(sb, 'stCodeFor', 'MOUNT VERNON') === '5521');
  t('White Plains too', call(sb, 'stCodeFor', 'WHITE PLAINS') === '6513');
  // Never guessed. A Bronx delivery filed as Westchester is 8.875% of tax
  // reported on an 8.375% line, and nothing downstream would catch it.
  t('a place never seen before has no code', call(sb, 'stCodeFor', 'THE BRONX') === null);
  t('and is not quietly given the county one', call(sb, 'stCodeFor', 'SOMEWHERE ELSE') !== '5581');
}

console.log('\nthe mapping is the owner’s, not ours');
{
  const sb = app();
  call(sb, 'stSetCode', 'TUCKAHOE', '9999');
  t('an override beats the default', call(sb, 'stCodeFor', 'TUCKAHOE') === '9999');
  // "Looked at it, no line yet" must not be re-offered as if never seen --
  // otherwise the page nags about the same place every quarter.
  call(sb, 'stSetCode', 'BRONXVILLE', '');
  t('a deliberate blank is kept', call(sb, 'stCodeFor', 'BRONXVILLE') === '');
  t('and it is not the default any more', call(sb, 'stCodeFor', 'BRONXVILLE') !== '5581');
  t('a suggestion is offered for an unknown place',
    call(sb, 'stSuggestCode', 'HARTSDALE') === '5581');
  t('but suggesting is not applying', call(sb, 'stCodeFor', 'HARTSDALE') === null);
  t('and nothing is suggested for the no-jurisdiction bucket',
    call(sb, 'stSuggestCode', 'Unknown jurisdiction') === null);
}

console.log('\nthe report is refused clearly rather than read wrongly');
{
  const sb = app();
  sb.__wb = { sheets: { Summary: [['Sales Tax Report']] } };
  let r = get(sb, 'stReadTaxReport(__wb)');
  t('a file with no Transactions sheet is refused', r.entries.length === 0 && r.problems.length === 1);
  t('and says why the Summary sheet will not do', /no dates|carries no dates/i.test(r.problems[0]),
    r.problems[0].slice(0, 60) + '…');

  sb.__wb = wbOf([], ['Order ID', 'Activity Date', 'Activity', 'Tax Jurisdiction',
                      'Taxable Amount', 'Non-taxable Amount']);
  r = get(sb, 'stReadTaxReport(__wb)');
  t('a missing column is named', /tax rate/i.test(r.problems[0] || ''), r.problems[0]);

  // A blank cell anywhere shifts the stride, and every figure after it lands
  // in the wrong column still looking like a number.
  sb.__wb = wbOf([
    row(DEC1, 'TUCKAHOE', 100, 0, 0.08375, 8.38),
    [90001, DEC1, 'Order placed', 'YONKERS', 'n/a', 0, 0.08875, 8.88],
    row(DEC1, 'BRONXVILLE', 50, 0, 0.08375, 4.19),
  ]);
  r = get(sb, 'stReadTaxReport(__wb)');
  t('a cell that is not a figure costs its row, not the file', r.entries.length === 2);
  t('and the row is named', /YONKERS/.test(r.problems[0] || ''), r.problems[0]);

  sb.__wb = wbOf([row('not a date', 'TUCKAHOE', 100, 0, 0.08375, 8.38)]);
  r = get(sb, 'stReadTaxReport(__wb)');
  t('an unreadable date costs its row too', r.entries.length === 0 && r.problems.length === 1);

  // Headers are matched by NAME: the export's column order is not a promise.
  sb.__wb = { sheets: { Transactions: [
    ['x'], [], ['Tax Collected', 'Tax Rate', 'Non-taxable Amount', 'Taxable Amount',
                'Tax Jurisdiction', 'Activity', 'Activity Date', 'Order ID'],
    [8.38, 0.08375, 0, 100, 'TUCKAHOE', 'Order placed', DEC1, 1]] } };
  r = get(sb, 'stReadTaxReport(__wb)');
  t('columns in a different order still read', r.entries.length === 1 &&
    near(r.entries[0].taxable, 100) && r.entries[0].jurisdiction === 'TUCKAHOE');
}

console.log('\ndays are kept apart, and refunds net inside one');
{
  const sb = app();
  sb.__e = get(sb, 'stReadTaxReport(' + JSON.stringify(wbOf([
    row(DEC1, 'TUCKAHOE', 100, 0, 0.08375, 8.38),
    row(DEC1, 'TUCKAHOE', -40, 0, 0.08375, -3.35, 'Refund'),
    row(DEC2, 'TUCKAHOE', 75, 0, 0.08375, 6.28),
    row(DEC2, 'YONKERS', 0, -65, 0, 0, 'Cancellation'),
  ])) + ').entries');
  const b = get(sb, 'stBuildDays(__e)');
  t('two days, not one', Object.keys(b.days['2026-11']).length === 2);
  t('the refund nets within its own day', near(b.days['2026-11'][1].TUCKAHOE.x, 60),
    b.days['2026-11'][1].TUCKAHOE.x);
  t('and does not reach the other day', near(b.days['2026-11'][2].TUCKAHOE.x, 75));
  t('a cancellation keeps its non-taxable sign', near(b.days['2026-11'][2].YONKERS.n, -65));

  // A rate that moves inside one day for one place is a rate change or a till
  // fault. Averaging it away would hide both.
  sb.__e2 = get(sb, 'stReadTaxReport(' + JSON.stringify(wbOf([
    row(DEC1, 'YONKERS', 100, 0, 0.08875, 8.88),
    row(DEC1, 'YONKERS', 100, 0, 0.08375, 8.38),
  ])) + ').entries');
  const c = get(sb, 'stBuildDays(__e2)');
  t('two rates in one day for one place is reported', c.rateConflicts.length === 1,
    JSON.stringify(c.rateConflicts[0] || {}));
}

console.log('\nthe rollup groups by LINE, never by rate');
{
  const sb = app();
  // Invented figures in the shape of a real quarter. The repo is public, so
  // nothing here is the shop's. Each place's collected amount is a correct
  // rounding of its own sale, which is what puts the county line two cents
  // above the figure the return computes from the same sales.
  sb.__e = get(sb, 'stReadTaxReport(' + JSON.stringify(wbOf([
    row(DEC1, 'TUCKAHOE', 400, 0, 0.08375, 33.50),
    row(DEC1, 'BRONXVILLE', 200, 25, 0.08375, 16.75),
    row(DEC2, 'CHAPPAQUA', 100, 0, 0.08375, 8.38),
    row(DEC2, 'EASTCHESTER', 50, 0, 0.08375, 4.19),
    row(DEC3, 'PELHAM MANOR', 150, 0, 0.08375, 12.57),
    row(DEC3, 'UNINCORPORATED', 100, 0, 0.08375, 8.38),
    row(DEC1, 'NEW ROCHELLE', 200, 0, 0.08375, 16.75),
    row(DEC2, 'YONKERS', 800, 50, 0.08875, 70.99),
    row(DEC3, 'Unknown jurisdiction', 500, 75, 0, 0),
  ])) + ').entries');
  vm.runInContext('appData.salesTaxJurisdictions = stBuildDays(__e).days;', sb);
  const r = get(sb, 'stRollup(["2026-11"])');
  const line = c => r.rows.find(x => x.code === c);

  t('six places roll into the county line', line('5581').jurisdictions.length === 6);
  t('and it carries their taxable sales', near(line('5581').taxable, 1000), line('5581').taxable);
  t('tax due is worked out, not read off', near(line('5581').due, 83.75), line('5581').due);
  t('collected sits beside it', near(line('5581').collected, 83.77), line('5581').collected);
  t('and the couple of pence is shown as the difference',
    near(line('5581').difference, 0.02), line('5581').difference);

  // THE one. Same rate as the county line, different return line.
  t('New Rochelle stays separate at the same rate',
    line('6861') && near(line('6861').taxable, 200), (line('6861') || {}).taxable);
  t('it is not inside the county figure', !line('5581').jurisdictions.includes('NEW ROCHELLE'));
  t('Yonkers is its own line', near(line('6511').taxable, 800));
  t('at its own rate', near(line('6511').rate, 0.08875));
  t('due $71.00 against $70.99 taken', near(line('6511').due, 71) && near(line('6511').collected, 70.99),
    line('6511').due + ' vs ' + line('6511').collected);

  t('three lines, not two and not one', r.rows.length === 3,
    r.rows.map(x => x.code).join(','));
  t('the total is the three added', near(r.totals.taxable, 2000), r.totals.taxable);
  t('which is everything less what has no line', near(r.totals.taxable, 2500 - 500));
}

console.log('\nsales with no jurisdiction are flagged, never absorbed');
{
  const sb = app();
  sb.__e = get(sb, 'stReadTaxReport(' + JSON.stringify(wbOf([
    row(DEC1, 'TUCKAHOE', 100, 0, 0.08375, 8.38),
    row(DEC1, 'Unknown jurisdiction', 325, 0, 0, 0),
    row(DEC1, 'Unknown jurisdiction', 0, 53, 0, 0),
  ])) + ').entries');
  vm.runInContext('appData.salesTaxJurisdictions = stBuildDays(__e).days;', sb);
  const r = get(sb, 'stRollup(["2026-11"])');
  t('it is not a line of its own', !r.rows.some(x => /unknown/i.test(x.code)));
  t('nor folded into the county line', near(r.totals.taxable, 100), r.totals.taxable);
  t('but it is handed back to be shown', r.unknown && near(r.unknown.taxable, 325));
  t('with its exempt side kept apart', near(r.unknown.nontaxable, 53));

  // Exempt orders land in the same bucket harmlessly. Only taxable above zero
  // means tax was missed, which is what makes the detector low-noise.
  const sb2 = app();
  sb2.__e = get(sb2, 'stReadTaxReport(' + JSON.stringify(wbOf([
    row(DEC1, 'Unknown jurisdiction', 0, 86, 0, 0),
  ])) + ').entries');
  vm.runInContext('appData.salesTaxJurisdictions = stBuildDays(__e).days;', sb2);
  const r2 = get(sb2, 'stRollup(["2026-11"])');
  t('a house account there raises nothing', near(r2.unknown.taxable, 0) && near(r2.unknown.nontaxable, 86));
}

console.log('\nan unmapped place waits rather than joining a total');
{
  const sb = app();
  sb.__e = get(sb, 'stReadTaxReport(' + JSON.stringify(wbOf([
    row(DEC1, 'TUCKAHOE', 100, 0, 0.08375, 8.38),
    row(DEC1, 'HARTSDALE', 200, 0, 0.08375, 16.75),
  ])) + ').entries');
  vm.runInContext('appData.salesTaxJurisdictions = stBuildDays(__e).days;', sb);
  let r = get(sb, 'stRollup(["2026-11"])');
  t('it is held out of the totals', near(r.totals.taxable, 100), r.totals.taxable);
  t('not added to the county line it resembles', near(r.rows.find(x => x.code === '5581').taxable, 100));
  t('and it is reported so it can be mapped', r.unmapped.length === 1 &&
    r.unmapped[0].jurisdiction === 'HARTSDALE');

  call(sb, 'stSetCode', 'HARTSDALE', '5581');
  r = get(sb, 'stRollup(["2026-11"])');
  t('once mapped it joins the line', near(r.totals.taxable, 300), r.totals.taxable);
  t('and nothing is left waiting', r.unmapped.length === 0);
}

console.log('\na till charging the wrong rate costs the shop, and says so');
{
  // Column F is computed at the statutory rate whatever the till charged, so
  // under-charging is the shop's own money, gone, on every sale.
  const sb = app();
  sb.__e = get(sb, 'stReadTaxReport(' + JSON.stringify(wbOf([
    row(DEC1, 'YONKERS', 1000, 0, 0.08375, 83.75),
  ])) + ').entries');
  vm.runInContext('appData.salesTaxJurisdictions = stBuildDays(__e).days;', sb);
  const r = get(sb, 'stRollup(["2026-11"])');
  const y = r.rows.find(x => x.code === '6511');
  t('the mismatch is flagged', y.rateMismatch === true);
  t('tax due uses the rate the state levies', near(y.due, 88.75), y.due);
  t('not the one charged', !near(y.due, 83.75));
  t('and the shortfall shows as the difference', near(y.difference, -5), y.difference);
}

console.log('\nDecember is filed in the following year');
{
  const sb = app();
  const q1of2027 = get(sb, 'stQuarterKeys(2027, 0)');
  t('Q1 2027 begins with December 2026', q1of2027[0] === '2026-11', q1of2027.join(' '));
  t('and runs to February', q1of2027.join(' ') === '2026-11 2027-0 2027-1', q1of2027.join(' '));
  t('Q1 2026 is a year earlier', get(sb, 'stQuarterKeys(2026, 0)')[0] === '2025-11');
}

console.log('\nimporting corrects the days it covers, and only those');
{
  const sb = app();
  vm.runInContext(`appData.salesTaxJurisdictions = { '2026-11': {
    1: { TUCKAHOE: { x: 10, n: 0, c: 0.84, r: 0.08375 } },
    9: { TUCKAHOE: { x: 500, n: 0, c: 41.88, r: 0.08375 } } } };`, sb);
  sb.__wb = wbOf([row(DEC1, 'TUCKAHOE', 999, 0, 0.08375, 83.66)]);
  vm.runInContext('stBuildImport(__wb, "x.xlsx")', sb);
  t('the preview counts what changes', get(sb, 'stImport.changedDays') === 1 &&
    get(sb, 'stImport.newDays') === 0, get(sb, 'JSON.stringify({c:stImport.changedDays,n:stImport.newDays})'));
  vm.runInContext('stApplyTaxImport()', sb);
  const store = get(sb, 'appData.salesTaxJurisdictions');
  t('the covered day is replaced', near(store['2026-11'][1].TUCKAHOE.x, 999));
  // A three-day export must not wipe the rest of the month around it.
  t('the day it never mentioned is untouched', near(store['2026-11'][9].TUCKAHOE.x, 500));

  vm.runInContext('stBuildImport(__wb, "x.xlsx"); stApplyTaxImport();', sb);
  t('re-importing replaces rather than doubles',
    near(get(sb, 'appData.salesTaxJurisdictions')['2026-11'][1].TUCKAHOE.x, 999));
}

console.log('\nthe cross-check compares like with like');
{
  // The day book holds FloraNext too in December, and FloraNext has no
  // jurisdiction data at all -- counting it would show a gap that is not one.
  const sb = app();
  vm.runInContext(`appData.dailySales['2026-11'] = {
    1: { 'os-card': { s: 300, t: 25, x: 300 }, phone: { s: 400, t: 33, x: 400 },
         cash: { s: 50 } } };`, sb);
  t('only the till’s own channels count', near(call(sb, 'stDayBookTaxable', ['2026-11']), 300),
    call(sb, 'stDayBookTaxable', ['2026-11']));
  const sb2 = app();
  t('and a month with none of them reports nothing rather than zero',
    call(sb2, 'stDayBookTaxable', ['2026-11']) === null);
}

console.log('\nagainst the shop’s own sales tax report');
{
  const p = F.findFile('sales-tax-report-2026-12-01-to-2026-12-03*.xlsx');
  if (!p) {
    console.log('  SKIP  sales-tax-report-2026-12-01-to-2026-12-03.xlsx not found');
  } else {
    const fs = require('fs');
    const X = require(path.join(F.APP, 'xlsx.js'));
    const sb = app();
    // RELATIONAL ONLY — the repo is public and these are the shop's own sales,
    // so nothing here states a figure. Every check compares what we built
    // against what the file itself says, which is the stronger test anyway: a
    // literal would still pass if the export changed underneath it, and would
    // have to be rewritten every time the data did.
    const done = X.xlsxRead(new Uint8Array(fs.readFileSync(p))).then(wb => {
      sb.__wb = { sheets: wb.sheets };
      const r = get(sb, 'stReadTaxReport(__wb)');
      t('every row reads, none refused', r.entries.length > 0 && r.problems.length === 0,
        r.entries.length + ' rows, ' + r.problems.length + ' problems');

      // The Summary sheet is the file's own arithmetic over the same orders.
      // Ours is built from the per-order rows, so the two agreeing to the cent
      // is two independent paths meeting — and a shifted column could not
      // survive it.
      const stated = {};
      (wb.sheets['Summary'] || []).forEach(rw => {
        const k = String((rw || [])[0] == null ? '' : rw[0]).trim().toLowerCase();
        if (k === 'taxable amount' || k === 'non-taxable amount' ||
            k === 'tax collected' || k === 'transaction count') stated[k] = Number(rw[1]);
      });
      const sum = f => r.entries.reduce((s, e) => s + e[f], 0);
      t('row count ties to the report itself', r.entries.length === stated['transaction count']);
      t('taxable ties to the cent', near(sum('taxable'), stated['taxable amount']));
      t('non-taxable too', near(sum('nontaxable'), stated['non-taxable amount']));
      t('and collected', near(sum('collected'), stated['tax collected']));

      vm.runInContext('appData.salesTaxJurisdictions = stBuildDays(' +
        JSON.stringify(r.entries) + ').days;', sb);
      const days = get(sb, 'appData.salesTaxJurisdictions')['2026-11'];
      const dayTaxable = d => Object.keys(days[d]).reduce((s, j) => s + days[d][j].x, 0);
      const spread = Object.keys(days).map(Number).sort((a, b) => a - b);
      t('the orders land on more than one day', spread.length > 1, spread.length + ' days');
      t('and the days add back to the whole',
        near(spread.reduce((s, d) => s + dayTaxable(d), 0), stated['taxable amount']));

      const roll = get(sb, 'stRollup(["2026-11"])');
      const line = c => roll.rows.find(x => x.code === c);
      t('every place reaches a line', roll.unmapped.length === 0,
        roll.unmapped.map(u => u.jurisdiction).join(','));
      t('the county line gathers several places', line('5581').jurisdictions.length > 1,
        line('5581').jurisdictions.length + ' places');
      // The point of the whole feature, on the shop's real data: these two
      // share a rate and must not share a line.
      t('New Rochelle is kept out of it',
        !!line('6861') && !line('5581').jurisdictions.includes('NEW ROCHELLE'));
      t('though it charges the county rate', near(line('6861').rate, line('5581').rate));
      t('Yonkers is a line of its own, at a higher rate',
        !!line('6511') && line('6511').rate > line('5581').rate);
      roll.rows.forEach(x => {
        t('line ' + x.code + ': tax due is its taxable at its rate',
          near(x.due, Math.round(x.taxable * x.rate * 100) / 100));
      });
      t('the lines plus what has no line is the whole report',
        near(roll.totals.taxable + (roll.unknown ? roll.unknown.taxable : 0),
             stated['taxable amount']));
      // The wire order out of state: taxable, with nothing collected on it.
      t('the order with no jurisdiction is caught, and it is taxable',
        !!roll.unknown && roll.unknown.taxable > 0 && near(roll.unknown.collected, 0));
    });
    done.then(() => {
      console.log(fail.length ? '\n' + fail.length + ' FAILED' : '\nall good');
      process.exit(fail.length ? 1 : 0);
    }).catch(e => { console.log('  FAIL  reading the report threw: ' + e.message); process.exit(1); });
  }
}

if (!F.findFile('sales-tax-report-2026-12-01-to-2026-12-03*.xlsx')) {
  console.log(fail.length ? '\n' + fail.length + ' FAILED' : '\nall good');
  process.exit(fail.length ? 1 : 0);
}
