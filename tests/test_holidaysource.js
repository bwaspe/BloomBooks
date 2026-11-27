// Where a year's holiday revenue is read from.
//
// It used to be the "Sales <year>" workbooks, always. Those are bank deposits
// -- net of the processor's cut and including sales tax -- and they carry the
// defects listed at the top of holiday-sync.js. The worst one lands exactly
// here: Sales 2026's Sep-Dec tabs were byte-identical copies of 2025's, so a
// Christmas refresh wrote last year's figure into this year, silently.
//
// From 2025 the shop keeps a day book, which is what the rest of the app
// already treats as revenue. So a year with a day book is read from it, and
// only the years before it fall back to a workbook.
//
// The rule is per YEAR and never mixed inside one, because the two sources are
// different measures and a seam between them would run straight through the
// year-on-year comparison this page exists to make.
const F = require('./fixtures');
const vm = require('vm');

function app(appData) {
  const sb = F.sandbox({ setTimeout: () => 0 });
  sb.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  vm.createContext(sb);
  vm.runInContext(F.src(['config.js', 'utils.js', 'ledger.js', 'holiday-sync.js']), sb, { filename: 'bb.js' });
  sb.__A__ = appData || { years: [2026], activeYear: 2026, transactions: {}, dailySales: {} };
  vm.runInContext('appData = __A__;', sb);
  return sb;
}
const get = (sb, e) => vm.runInContext(e, sb);
const fail = [];
const t = (l, c, d) => { if (!c) fail.push(l); console.log('  ' + (c ? 'PASS' : 'FAIL') + '  ' + l + (d !== undefined ? '  [' + d + ']' : '')); };

// A year's worth of day-book days, n per month, each one sale of `each`.
function book(year, perMonth, each) {
  const ds = {};
  for (let m = 0; m < 12; m++) {
    const days = {};
    for (let d = 1; d <= perMonth; d++) days[String(d)] = { fn: { s: each, t: 0, x: each } };
    ds[year + '-' + m] = days;
  }
  return ds;
}

console.log('which source a year uses');
{
  const sb = app({ years: [2026], transactions: {}, dailySales: Object.assign(book(2026, 25, 100), book(2025, 25, 100)) });
  t('a year with a day book reads from it', get(sb, 'holidayYearSource(2026)') === 'daybook');
  t('and so does the year before', get(sb, 'holidayYearSource(2025)') === 'daybook');
  t('a year with no day book falls back to the workbook', get(sb, 'holidayYearSource(2024)') === 'sheets');

  // The floor exists for this: one stray entry in an old year must not flip
  // the source and leave that year's workbook unreachable.
  const sb2 = app({ years: [2024], transactions: {}, dailySales: { '2024-3': { '7': { fn: { s: 100 } } } } });
  t('one stray day does not flip an old year', get(sb2, 'holidayYearSource(2024)') === 'sheets',
    get(sb2, 'hsDayBookDays(2024)') + ' days');

  const sb3 = app({ years: [2024], transactions: {}, dailySales: {} });
  t('no day book at all is 0 days', get(sb3, 'hsDayBookDays(2024)') === 0);
  t('and a missing dailySales does not throw', get(app({ years: [2024], transactions: {} }), 'hsDayBookDays(2024)') === 0);
}

console.log('\nturning the day book into daily totals');
{
  const sb = app({ years: [2026], transactions: {}, dailySales: { '2026-1': {
    // Several channels on one day: the holiday figure is all of them.
    '14': { fn: { s: 1000, t: 83.75, x: 1000 }, cash: { s: 250 }, epx: { s: 125.5 }, _tips: 40 },
    // A day the shop opened and sold nothing is DATA, not a gap.
    '15': { fn: { s: 0, t: 0, x: 0 } }
  } } });
  const daily = get(sb, 'hsDailyFromDayBook(2026)');
  t('channels are summed', daily['2026-02-14'] === 1375.5, daily['2026-02-14']);
  // Tips are not a sale, and tax is not revenue -- `s` is already tax-exclusive.
  t('tips are excluded', daily['2026-02-14'] !== 1415.5);
  t('tax is excluded', daily['2026-02-14'] !== 1459.25);
  t('a zero day is present, not missing', daily['2026-02-15'] === 0);
  t('a day the shop was closed is absent', daily['2026-02-16'] === undefined);
  // The store keys months 0-indexed; the dates have to come out as real ISO.
  t('month 1 becomes February', Object.keys(daily).every(k => k.startsWith('2026-02')),
    Object.keys(daily).join(','));
}

console.log('\nthe window maths is unchanged by the new source');
{
  // Valentine's 2026 is the 7 days to 14 Feb. $100 a day on the 25 days this
  // fixture records means the 8th to the 14th are all present.
  const sb = app({ years: [2026], transactions: {}, dailySales: book(2026, 25, 100) });
  const daily = get(sb, 'hsDailyFromDayBook(2026)');
  const w = get(sb, 'JSON.parse(JSON.stringify(holidayWindowsFor(2026).map(x=>({key:x.key,from:hsIso(x.from),to:hsIso(x.to)}))))');
  const val = w.find(x => x.key === '2026-1');
  t("Valentine's window ends on the 14th", val.to === '2026-02-14', val.to);
  const days = [];
  for (let d = new Date(val.from); d <= new Date(val.to); d = new Date(d.getTime() + 864e5)) days.push(d.toISOString().slice(0, 10));
  const present = days.filter(k => daily[k] !== undefined);
  t('seven days in the window', days.length === 7, days.length);
  t('and the day book covers them', present.length === 7, present.length);
  t('totalling $700', present.reduce((s, k) => s + daily[k], 0) === 700);
}

console.log('\nthe window is shown against the figure');
{
  // It used to appear only while a refresh was pending -- the moment you are
  // deciding whether to ACCEPT a number, not reading one. The cost side has
  // shown "buying from X to Y" on its row all along.
  const sb = app({ years: [2026], transactions: {}, dailySales: {} });
  const lab = (y, m) => get(sb, `holidayWindowLabel(${y}, ${m})`);

  t("Valentine's reads as one month", lab(2026, 1) === 'Feb 8–14', lab(2026, 1));
  t('Thanksgiving is Mon to Thu of its week', lab(2026, 10) === 'Nov 23–26', lab(2026, 10));
  // Christmas is the whole month; spelling the dates invites arithmetic.
  t('Christmas says all of Dec', lab(2026, 11) === 'all of Dec', lab(2026, 11));
  // Easter 2026 is 5 April, so its week starts in March.
  t('a window spanning two months names both', lab(2026, 3) === 'Mar 30 – Apr 5', lab(2026, 3));
  // It moves with the year, which is why it sits against the year's cell and
  // not against the holiday's label.
  t('and it differs by year', lab(2025, 3) !== lab(2026, 3), lab(2025, 3) + ' vs ' + lab(2026, 3));
  t('"Other" has no window', lab(2026, -1) === '');
}

console.log('\nthe revenue window can be overridden');
{
  // The buying side has always been adjustable; the selling side was fixed.
  // A late Easter or a snowed-off weekend moves the days that earned the money.
  const sb = app({ years: [2026], transactions: {}, dailySales: {}, holidayRev: {} });
  vm.runInContext('saveData = function(){}; renderHolidayPanel = function(){};', sb);
  const lab = (y, m) => get(sb, `holidayWindowLabel(${y}, ${m})`);

  t('Christmas starts on the rule', lab(2026, 11) === 'all of Dec', lab(2026, 11));
  get(sb, "setHolidayWindow(2026, 11, 'from', '2026-11-15')");
  // Typing one end only must still take effect -- the other comes from the
  // rule, or the override would sit there doing nothing.
  t('setting one end seeds the other', lab(2026, 11) === 'Nov 15 – Dec 31', lab(2026, 11));
  get(sb, "setHolidayWindow(2026, 11, 'to', '2026-12-24')");
  t('and then both hold', lab(2026, 11) === 'Nov 15 – Dec 24', lab(2026, 11));
  t('the window reports itself as set',
    get(sb, "holidayWindowsFor(2026).find(w=>w.key==='2026-11').set") === true);

  // A backwards or half-typed pair is not a window; keeping the rule beats
  // inventing a range nobody chose.
  get(sb, "appData.holidayRev['2026-11'] = { from: '2026-12-31', to: '2026-12-01' }");
  t('a backwards pair falls back to the rule', lab(2026, 11) === 'all of Dec', lab(2026, 11));
  get(sb, "appData.holidayRev['2026-11'] = { from: 'not-a-date', to: '2026-12-24' }");
  t('and so does a malformed one', lab(2026, 11) === 'all of Dec', lab(2026, 11));

  get(sb, "setHolidayWindow(2026, 1, 'from', '2026-02-01')");
  t("Valentine's can move too", lab(2026, 1) === 'Feb 1–14', lab(2026, 1));
  get(sb, 'resetHolidayWindow(2026, 1)');
  t('reset goes back to the rule', lab(2026, 1) === 'Feb 8–14', lab(2026, 1));
  t('and clears the stored override',
    get(sb, "JSON.stringify(appData.holidayRev['2026-1'] || null)") === 'null');
}

console.log('\nand the refresh honours it');
{
  // The whole point: a changed window has to change the figure, not just the
  // caption under it.
  const sb = app({ years: [2026], transactions: {}, dailySales: book(2026, 28, 100), holidays: {}, holidayRev: {} });
  vm.runInContext('saveData = function(){}; renderHolidayPanel = function(){}; accessToken = null; notify = function(){};', sb);
  const totalFor = async () => {
    await vm.runInContext('refreshHolidaysFromSheets(2026)', sb);
    return get(sb, "holidayRefresh.rows.find(r=>r.key==='2026-1').total");
  };
  return totalFor().then(async before => {
    t("Valentine's week is 7 days at $100", before === 700, before);
    get(sb, "setHolidayWindow(2026, 1, 'from', '2026-02-01')");
    const after = await totalFor();
    // 1-14 Feb, but the fixture only records the first 28 of each month, so
    // all 14 days are present.
    t('a wider window totals more', after === 1400, after);
  }).then(() => runRest());
}

function runRest() {
console.log('\na figure taken from other days says so');
{
  // Changing the window does NOT rewrite a figure -- nothing is written until
  // Apply. So the caption under a number can start describing days the number
  // never covered, which is worse than no caption at all.
  const sb = app({ years: [2026], transactions: {}, dailySales: book(2026, 28, 100),
                   holidays: {}, holidayRev: {}, holidayTakenFrom: {} });
  // saveHoliday lives in reports.js and clears the record holiday-sync.js
  // writes, so the pair has to be exercised together.
  vm.runInContext(F.src(['cost-tracker.js', 'reports.js']), sb, { filename: 'rep.js' });
  vm.runInContext('saveData = function(){}; renderHolidayPanel = function(){}; accessToken = null; notify = function(){};', sb);

  t('nothing stale before anything is applied', get(sb, 'holidayFigureStale(2026, 1)') === false);
  return vm.runInContext('refreshHolidaysFromSheets(2026)', sb).then(() => {
    get(sb, 'applyHolidayRefresh()');
    t("Valentine's was written", get(sb, "appData.holidays['2026-1']") === 700,
      get(sb, "appData.holidays['2026-1']"));
    t('and the days it came from were recorded',
      get(sb, "appData.holidayTakenFrom['2026-1'].from") === '2026-02-08');
    t('so it is not stale', get(sb, 'holidayFigureStale(2026, 1)') === false);

    get(sb, "setHolidayWindow(2026, 1, 'from', '2026-02-01')");
    t('moving the window makes it stale', get(sb, 'holidayFigureStale(2026, 1)') === true);
    t('but the figure itself is untouched until Apply',
      get(sb, "appData.holidays['2026-1']") === 700);
    t('and the cell says so',
      /figure is from other days/.test(get(sb, 'holidayWindowCellHtml(2026, 1)')));

    // Typing a number over it is the owner overriding the whole question.
    get(sb, "saveHoliday('2026-1', '1234')");
    t('a hand-typed figure clears the claim', get(sb, 'holidayFigureStale(2026, 1)') === false);
    t('and the warning goes with it',
      !/figure is from other days/.test(get(sb, 'holidayWindowCellHtml(2026, 1)')));

    // A holiday that was never refreshed must never warn.
    t('an untouched holiday is never stale', get(sb, 'holidayFigureStale(2026, 10)') === false);
    return staleClears();
  });
}

// The stale warning has to be clearable. It told the owner to refresh; if a
// refresh that lands on the same total then offers "Nothing to apply", the
// warning stays up for ever and the advice was a dead end. This happened.
async function staleClears() {
  console.log('\nand a refresh can actually clear it');
  // Its own book, holding ONLY Thanksgiving week. Widening the window
  // backwards over the empty days before it cannot move the total -- which is
  // the case the bug lived in. Widening forwards would push the window end
  // past today and the row would be skipped as unfinished instead.
  // The year still needs enough days to count as having a day book at all,
  // so January to October are full and only November is sparse.
  const ds = book(2026, 26, 100);
  ds['2026-10'] = {};
  [23, 24, 25, 26].forEach(d => { ds['2026-10'][String(d)] = { fn: { s: 100, t: 0, x: 100 } }; });
  const sb = app({ years: [2026], transactions: {}, dailySales: ds,
                   holidays: {}, holidayRev: {}, holidayTakenFrom: {} });
  vm.runInContext(F.src(['cost-tracker.js', 'reports.js']), sb, { filename: 'rep.js' });
  vm.runInContext('saveData = function(){}; renderHolidayPanel = function(){}; accessToken = null; notify = function(){};', sb);

  await vm.runInContext('refreshHolidaysFromSheets(2026)', sb);
  get(sb, 'applyHolidayRefresh()');
  const first = get(sb, "appData.holidays['2026-10']");
  t('Thanksgiving applied under its own window', first === 400, first);   // 23-26 Nov
  t('and is not stale', get(sb, 'holidayFigureStale(2026, 10)') === false);

  get(sb, "setHolidayWindow(2026, 10, 'from', '2026-11-20')");
  t('widening into empty days leaves it stale', get(sb, 'holidayFigureStale(2026, 10)') === true);

  await vm.runInContext('refreshHolidaysFromSheets(2026)', sb);
  const row = get(sb, "JSON.parse(JSON.stringify(holidayRefresh.rows.find(r=>r.key==='2026-10')))");
  t('the refreshed total really is unchanged', row.total === first, row.total + ' vs ' + first);
  // This used to be 0, so the button read "Nothing to apply" and the warning
  // it told you to clear could never be cleared.
  t('yet there is still something to apply',
    get(sb, 'holidayRefresh.rows.filter(hsRowNeedsApply).length') === 1,
    get(sb, 'holidayRefresh.rows.filter(hsRowNeedsApply).length'));
  t('and the row says why', /same figure, new window/.test(get(sb, 'holidayRefreshHtml()')));

  get(sb, 'applyHolidayRefresh()');
  t('applying clears the warning', get(sb, 'holidayFigureStale(2026, 10)') === false);
  t('records the new days', get(sb, "appData.holidayTakenFrom['2026-10'].from") === '2026-11-20',
    get(sb, "appData.holidayTakenFrom['2026-10'].from"));
  t('and leaves the figure alone', get(sb, "appData.holidays['2026-10']") === first);
  return runRest2();
}

function runRest2() {
console.log('\na running window gives a figure, marked so far');
{
  // It used to be withheld entirely until the window closed. That protected
  // against Christmas read on the 10th being taken for the final figure --
  // which is now said rather than enforced, so the running total is available
  // while it is still useful.
  const sb = app({ years: [2026], transactions: {}, dailySales: book(2026, 26, 100),
                   holidays: {}, holidayRev: {}, holidayTakenFrom: {} });
  vm.runInContext('saveData = function(){}; renderHolidayPanel = function(){}; accessToken = null; notify = function(){};', sb);
  return vm.runInContext('refreshHolidaysFromSheets(2026)', sb).then(() => {
    // Christmas runs to 31 Dec, so with the clock before then it is open.
    const xmas = get(sb, "JSON.parse(JSON.stringify(holidayRefresh.rows.find(r=>r.key==='2026-11')))");
    t('an open window is no longer skipped', !xmas.skip, xmas.skip);
    t('it carries a total', xmas.total === 2600, xmas.total);
    t('and is flagged as still running', xmas.running === true);
    t('the panel says so far', /so far/.test(get(sb, 'holidayRefreshHtml()')));

    get(sb, 'applyHolidayRefresh()');
    t('applying writes the running figure', get(sb, "appData.holidays['2026-11']") === 2600);
    t('and records it as partial', get(sb, "appData.holidayTakenFrom['2026-11'].partial") === true);
    t('the cell marks it so far', /so far/.test(get(sb, 'holidayWindowCellHtml(2026, 11)')));

    // A closed window must NOT be marked partial -- that is the whole
    // distinction the flag exists to carry.
    t("a finished holiday is not partial",
      get(sb, "appData.holidayTakenFrom['2026-1'].partial") === false,
      get(sb, "appData.holidayTakenFrom['2026-1'].partial"));
    t('and is not marked so far', !/so far/.test(get(sb, 'holidayWindowCellHtml(2026, 1)')));
    return invoiceHoliday();
  });
}

// Pinning an invoice to a holiday the date would not have put it in.
function invoiceHoliday() {
  console.log('\nan invoice can be pinned to a holiday');
  const sb = app({ years: [2026], transactions: {}, dailySales: {}, holidayBuy: {}, holidayBuyEnd: {} });
  vm.runInContext(F.src(['cost-tracker.js', 'reports.js']), sb, { filename: 'rep.js' });
  vm.runInContext('saveData = function(){}; ctSave = function(){}; renderHolidayPanel = function(){};', sb);
  // Balsam wreaths landing on 20 November: Christmas stock, Thanksgiving dates.
  vm.runInContext(`ctData = { invoices: [
    { id: 'a', date: '2026-11-20', supplier: 'Main', total: 300,
      items: [{ name: 'Wreaths Balsam 10"', qty: 1, unitPrice: 300, total: 300, category: 'Seasonal' }] },
    { id: 'b', date: '2026-11-21', supplier: 'Perri', total: 100,
      items: [{ name: 'Roses Red', qty: 1, unitPrice: 100, total: 100, category: 'Flowers' }] }
  ] };`, sb);
  const totals = () => ({
    thanks: get(sb, 'hcInvoiceCost(2026, 10).total'),
    xmas: get(sb, 'hcInvoiceCost(2026, 11).total')
  });

  let a = totals();
  t('by date both land in Thanksgiving', a.thanks === 400, a.thanks);
  t('and Christmas has nothing', a.xmas === 0, a.xmas);

  get(sb, "ctSetInvoiceHoliday('a', '2026-11')");
  a = totals();
  t('pinning moves it out of Thanksgiving', a.thanks === 100, a.thanks);
  // Moved, not lost -- the money has to turn up where it belongs.
  t('and into Christmas', a.xmas === 300, a.xmas);
  t('even though its date is in November',
    get(sb, "hcInvoiceCost(2026, 11).list[0].date") === '2026-11-20');

  get(sb, "ctSetInvoiceHoliday('a', 'none')");
  a = totals();
  t('"no holiday" keeps it out of both', a.thanks === 100 && a.xmas === 0, a.thanks + '/' + a.xmas);

  get(sb, "ctSetInvoiceHoliday('a', '')");
  a = totals();
  t('clearing it goes back to the date', a.thanks === 400, a.thanks);
  t('and nothing was written to the invoice itself',
    get(sb, "ctData.invoices[0].date") === '2026-11-20');
  return runRest3();
}

function runRest3() {
console.log('\nthe buying window end can be overridden');
{
  const sb = app({ years: [2026], transactions: {}, dailySales: {}, holidayBuy: {}, holidayBuyEnd: {} });
  // hcWindow lives in reports.js and reads the override cost-tracker.js owns,
  // so the pair has to be exercised together.
  vm.runInContext(F.src(['cost-tracker.js', 'reports.js']), sb, { filename: 'ct.js' });
  vm.runInContext('saveData = function(){}; renderHolidayPanel = function(){};', sb);

  t('it defaults to the holiday itself',
    get(sb, 'ctHolidayBuyEnd(2026, 11)') === '2026-12-25', get(sb, 'ctHolidayBuyEnd(2026, 11)'));
  // The Christmas mismatch: revenue ran to the 31st while buying stopped on
  // the 25th, so the last week of sales carried no cost.
  get(sb, "ctSetHolidayBuyEnd(2026, 11, '2026-12-31')");
  t('and takes an override', get(sb, 'ctHolidayBuyEnd(2026, 11)') === '2026-12-31');
  t('which the cost window picks up',
    get(sb, 'JSON.stringify(hcWindow(2026, 11))').indexOf('2026-12-31') > 0,
    get(sb, 'JSON.stringify(hcWindow(2026, 11))'));
  t('and it says so', get(sb, 'hcWindow(2026, 11).endSet') === true);
  get(sb, "ctSetHolidayBuyEnd(2026, 11, '')");
  t('clearing it returns to the holiday', get(sb, 'ctHolidayBuyEnd(2026, 11)') === '2026-12-25');
  // The start override is stored separately and must be untouched by any of
  // this -- it already holds dates the owner set.
  get(sb, "ctSetHolidayBuyStart(2026, 11, '2026-12-01')");
  get(sb, "ctSetHolidayBuyEnd(2026, 11, '2026-12-31')");
  const w = get(sb, 'JSON.parse(JSON.stringify(hcWindow(2026, 11)))');
  t('start and end are both honoured', w.from === '2026-12-01' && w.to === '2026-12-31',
    w.from + ' to ' + w.to);
  t('and neither map clobbers the other',
    get(sb, "appData.holidayBuy['2026-11']") === '2026-12-01' &&
    get(sb, "appData.holidayBuyEnd['2026-11']") === '2026-12-31');
}

console.log('\na day-book year needs no Google');
{
  // The workbook path asks for a token and a sheet id and refuses without
  // them. A day-book year is read from data already in hand, so it has to work
  // signed out -- otherwise this page stops working whenever the token lapses.
  const sb = app({ years: [2026], transactions: {}, dailySales: book(2026, 25, 100), holidays: {} });
  const notes = [];
  vm.runInContext('accessToken = null; renderHolidayPanel = function(){}; notify = function(m,bad){ __N__.push({m:m,bad:bad}); };', sb);
  sb.__N__ = notes;
  vm.runInContext('getSalesSheetId = function(){ return ""; };', sb);   // no workbook configured
  const done = vm.runInContext('refreshHolidaysFromSheets(2026)', sb);
  return Promise.resolve(done).then(() => {
    const ref = get(sb, 'holidayRefresh && JSON.parse(JSON.stringify(holidayRefresh))');
    t('it did not refuse for want of a sign-in',
      !notes.some(n => /sign in/i.test(n.m)), notes.map(n => n.m).join(' | '));
    t('it did not refuse for want of a workbook',
      !notes.some(n => /workbook/i.test(n.m)), notes.map(n => n.m).join(' | '));
    t('a refresh is waiting to be confirmed', !!ref);
    t('and it says it came from the day book', ref && ref.source === 'daybook', ref && ref.source);
    t('with a row per holiday', ref && ref.rows.length === 5, ref && ref.rows.length);
    // Nothing may be written before the owner presses Apply.
    t('nothing was saved yet', Object.keys(get(sb, 'appData.holidays')).length === 0);

    console.log(fail.length ? '\n' + fail.length + ' FAILED' : '\nall assertions passed');
    process.exit(fail.length ? 1 : 0);
  });
}
}
}
}
