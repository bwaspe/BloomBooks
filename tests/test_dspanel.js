// Two POS systems in one day book, and the month where both are live.
//
// FloraNext stopped taking orders on 2026-12-01 and OneStem started the same
// day -- but FloraNext books a house-account sale on the day it is INVOICED, so
// November work invoiced in December is FloraNext revenue that exists nowhere in
// OneStem. Switch FloraNext off on 1 December and that money is never recognised
// anywhere. So December runs both, and the panel has to hold two POS column
// groups at once without either one bleeding into the other.
//
// The hazard this file exists for: osApplyImport marks its channels active, and
// dsChannelsFor returns every active channel on EVERY month. So the naive
// version grew an empty OneStem column on August 2024, and would have kept an
// empty FloraNext column on every month of 2027 -- six blank cells a row,
// for ever, on a screen whose whole point is that the day's total stays visible.
const F = require('./fixtures');
const vm = require('vm');

function app() {
  const els = {};
  const sb = F.sandbox({ setTimeout: () => 0 });
  sb.document.getElementById = id => els[id] || null;
  sb.notify = () => {};
  sb.saveData = () => {};
  // A real store, not a null one: the expand/collapse state lives here, so a
  // stub that forgets everything cannot exercise it.
  const store = {};
  sb.localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; },
  };
  vm.createContext(sb);
  vm.runInContext(F.src(['config.js', 'utils.js', 'ledger.js', 'import-trainer.js',
                         'daily-sales.js', 'payouts.js', 'stripe-fee.js',
                         'xlsx.js', 'onestem.js']), sb, { filename: 'bb.js' });
  vm.runInContext(`appData = { years: [2026], activeYear: 2026, transactions: {}, rules: [],
                               dailySales: {}, monthClose: {} };
    dsChannels();
    // What a first OneStem import leaves behind: its channels, active.
    // FloraNext's channel ids are bare -- 'phone', not 'fn-phone'.
    appData.channels.push({ id: 'phone',   label: 'Phone',      active: true });
    appData.channels.push({ id: 'os-card',  label: 'Card',       active: true });
    appData.channels.push({ id: 'os-house', label: 'House acct', active: true });
    appData.dailySales['2026-11'] = {
      1: { phone: { s: 100, t: 8, x: 100 }, 'os-card': { s: 300, t: 25, x: 300 },
           cash: { s: 50 } },
      2: { 'os-card': { s: 40, t: 3, x: 40 }, 'os-house': { s: 60, t: 0, x: 0 } },
    };`, sb);
  els['daily-sales-content'] = { innerHTML: '' };
  return { sb, els };
}

const get = (a, e) => vm.runInContext(e, a.sb);
const fail = [];
const t = (l, c, d) => { if (!c) fail.push(l); console.log('  ' + (c ? 'PASS' : 'FAIL') + '  ' + l + (d !== undefined ? '  [' + d + ']' : '')); };

function draw(a, year, month) {
  vm.runInContext(`dsViewYear = ${year}; dsViewMonth = ${month}; renderDailySalesPanel();`, a.sb);
  return a.els['daily-sales-content'].innerHTML;
}

// The window governs exactly three things, and these name them: the collapsed
// group header, that group's channel sub-columns, and its checklist line.
//
// It deliberately governs nothing else on the screen. The two import boxes are
// not month-scoped -- a spreadsheet carries its own dates and can write any
// month, so a late FloraNext upload has to stay reachable from a January screen,
// which is exactly the straggler the column rule exists for. Nor is the channel
// manager, which is shop-wide and is where a channel gets retired by hand.
const groupHeader = (h, label) => new RegExp('>▸ ' + label + '</button>').test(h);
const subColumn = (h, label) => new RegExp('>' + label + '(</th>| <span)').test(h);
const checklistLine = (h, name) => h.includes(name);

console.log('December shows both POS groups, each collapsed to its own total');
{
  const a = app();
  const h = draw(a, 2026, 11);
  t('FloraNext has a column', /▸ FloraNext/.test(h));
  t('OneStem has one beside it', /▸ OneStem/.test(h));
  // The two totals must be the two systems' own, not one shared figure.
  t("FloraNext's month total is its own", h.includes('$100.00'));
  t("OneStem's is its own", h.includes('$400.00'));
  t('and the day total still adds both plus cash', h.includes('$450.00'));
  t('the hand-typed channels are still there', /Cash/.test(h) && /EPX/.test(h) && /Venmo/.test(h));
  // A collapsed group contributes one header cell and no sub-header, so the
  // second header row must carry only the channels actually shown.
  const subs = (h.match(/<th style="font-size:0\.6rem">sales<\/th>/g) || []).length;
  t('the two header rows agree', subs === 3, subs + ' sub-headers for cash/epx/venmo');
}

console.log('\nexpanding one group leaves the other collapsed');
{
  const a = app();
  vm.runInContext("dsTogglePref('osExpanded')", a.sb);
  const h = draw(a, 2026, 11);
  t('OneStem is expanded into its channels', />Card</.test(h) && />House acct</.test(h));
  t('its own toggle is gone', !/▸ OneStem/.test(h));
  t('FloraNext is still one column', /▸ FloraNext/.test(h));
  t("FloraNext's channels stay hidden", !h.includes('>Phone<'));
}

console.log('\nbefore and after the cutover, an empty group does not appear');
{
  const a = app();
  const aug = draw(a, 2026, 7);
  t('August 2026 has FloraNext', groupHeader(aug, 'FloraNext'));
  // Nothing OneStem anywhere -- not the column, not the toggle button, not the
  // checklist line.
  t('no OneStem column', !groupHeader(aug, 'OneStem'));
  t('no OneStem channel columns either', !subColumn(aug, 'Card') && !subColumn(aug, 'House acct'));
  t('and the checklist does not ask for it', !checklistLine(aug, 'OneStem sales'));
  const jan = draw(a, 2027, 0);
  t('January 2027 has OneStem', groupHeader(jan, 'OneStem'));
  t('no FloraNext column', !groupHeader(jan, 'FloraNext'));
  t('no FloraNext channel columns either', !subColumn(jan, 'Phone'));
  t('and the checklist does not ask for it', !checklistLine(jan, 'FloraNext report'));
}

console.log('\nbut a figure outside the window is never hidden');
{
  // The real end date is "when the last pre-cutover invoice is raised", which
  // nobody knows in advance. A January straggler must show in January.
  const a = app();
  vm.runInContext("appData.dailySales['2027-0'] = { 9: { phone: { s: 275, t: 0, x: 0 } } };", a.sb);
  const jan = draw(a, 2027, 0);
  t('the straggler brings its column back', /▸ FloraNext/.test(jan));
  t('and the money is on it', jan.includes('$275.00'));
}

console.log('\na hidden group takes its channels with it');
{
  // Dropping the group must not let its channels fall through and reappear as
  // loose columns -- six blank cells a row is exactly what was being avoided.
  const a = app();
  const aug = draw(a, 2026, 7);
  t('no stray OneStem channel column', !subColumn(aug, 'Card') && !subColumn(aug, 'House acct'));
  const subs = (aug.match(/<th style="font-size:0\.6rem">sales<\/th>/g) || []).length;
  t('only the hand-typed channels have sub-headers', subs === 3, subs);
}

console.log('\nevery row has as many cells as the header claims');
{
  // The one invariant that cannot be eyeballed. Two header rows, thirty-one day
  // rows and a footer are all built from the same `cols` list, and a group
  // contributes one cell while a channel contributes one or two depending on
  // whether tax is shown. Get that wrong and nothing errors -- every column just
  // shifts one to the left, so a day's tax lands under its total and the figures
  // stay plausible. Counting is the only thing that catches it.
  const span = h => {
    const head = h.split('<thead>')[1].split('</thead>')[0].split('<tr>')[1];
    // A colspan of 2 is one tag covering two columns.
    return (head.match(/<th/g) || []).length + (head.match(/colspan="2"/g) || []).length;
  };
  const cells = (h, part) => {
    const row = part === 'day' ? h.split('<tbody>')[1].split('</tr>')[0]
                               : h.split('<tfoot>')[1].split('</tr>')[0];
    return (row.match(/<td/g) || []).length;
  };
  const check = (label, h) => {
    const w = span(h);
    t(label + ': the day rows fit the header', cells(h, 'day') === w,
      cells(h, 'day') + ' cells, header spans ' + w);
    t(label + ': and so does the footer', cells(h, 'foot') === w,
      cells(h, 'foot') + ' cells, header spans ' + w);
  };

  const a = app();
  check('both collapsed', draw(a, 2026, 11));
  vm.runInContext("dsTogglePref('showTax')", a.sb);
  check('with tax shown', draw(a, 2026, 11));
  vm.runInContext("dsTogglePref('osExpanded')", a.sb);
  check('one group expanded', draw(a, 2026, 11));
  vm.runInContext("dsTogglePref('fnExpanded')", a.sb);
  check('both expanded', draw(a, 2026, 11));
  vm.runInContext("dsTogglePref('showTax')", a.sb);
  check('both expanded, no tax', draw(a, 2026, 11));
  check('a month with only one group', draw(a, 2026, 7));
}

console.log('\nthe month-close checklist follows the same cutover');
{
  const a = app();
  const ids = m => get(a, `dsCloseSteps(${m[0]}, ${m[1]}).map(s => s.id).join(',')`);
  const nov = ids([2026, 10]), dec = ids([2026, 11]), jan = ids([2027, 0]);
  t('November asks for FloraNext, not OneStem', /fn/.test(nov) && !/\bos\b/.test(nov), nov);
  t('December asks for both', /fn/.test(dec) && /os/.test(dec), dec);
  t('January asks for OneStem only', /os/.test(jan) && !/\bfn\b/.test(jan), jan);
  // A checklist that counts steps it is not showing reads as permanently unfinished.
  const h = get(a, 'dsMonthStatusHtml(2027, 0)');
  const n = get(a, 'dsCloseSteps(2027, 0).length');
  t('the count matches what is listed', new RegExp(n + ' still to do').test(h),
    (h.match(/\d+ of \d+ still to do/) || [])[0]);
  t('and OneStem is named in it', /OneStem sales/.test(h));
}

console.log('\nan imported OneStem month reports itself on the checklist');
{
  const a = app();
  vm.runInContext("dsMarkDone('2026-11', 'os', { days: 3, mode: 'spreadsheet' })", a.sb);
  const h = get(a, 'dsMonthStatusHtml(2026, 11)');
  t('it says how many days, and from where', /3 days from the spreadsheet/.test(h),
    (h.match(/\d+ days? from the \w+/) || [])[0]);
}

console.log(fail.length ? '\n' + fail.length + ' FAILED' : '\nall good');
process.exit(fail.length ? 1 : 0);
