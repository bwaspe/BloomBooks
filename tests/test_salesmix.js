// The sales-mix rollup: OneStem's flat product-type list -> groups the shop
// thinks in.
//
// sales-mix.js exports under module.exports and touches no appData and no DOM,
// which is the whole reason the reading and grouping live there rather than in
// the panel. The real-file half runs against the shop's own Sales Statistics
// export and checks the one thing that actually matters: every row lands
// somewhere, so the parts sum to the export's own product total.
const F = require('./fixtures');
const fs = require('fs');
const path = require('path');
const SM = require(path.join(F.APP, 'sales-mix.js'));
const X = require(path.join(F.APP, 'xlsx.js'));

let fails = 0;
function ok(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { console.log('  PASS  ' + name); return; }
  fails++;
  console.log('  FAIL  ' + name);
  console.log('          got  ' + JSON.stringify(got));
  console.log('          want ' + JSON.stringify(want));
}
function okTrue(name, cond, detail) {
  if (cond) { console.log('  PASS  ' + name); return; }
  fails++;
  console.log('  FAIL  ' + name + (detail ? '  ' + detail : ''));
}

console.log('\nNaming');
ok('norm collapses space and case', SM.smNorm('  Dozen   ROSE  BQ '), 'dozen rose bq');
ok('norm of nothing', SM.smNorm(null), '');

console.log('\nThe guesses that must be right');
const g = n => SM.smGuessGroup(n, {});
ok('Funeral Basket', g('Funeral Basket'), 'Sympathy');
ok('Standing Spray', g('Standing Spray'), 'Sympathy');
ok('Casket Spray', g('Casket Spray'), 'Sympathy');
ok('Altar Basket', g('Altar Basket'), 'Sympathy');
// The conflict this whole keyword list is arranged around: a sympathy wreath
// must not drift into Christmas, which is why there is no plain 'wreath' rule.
ok('Sympathy Wreath beats any Christmas reading', g('Sympathy Wreath'), 'Sympathy');
ok('Boxwood Christmas Tree', g('Boxwood Christmas Tree'), 'Christmas');
ok('boxwood tree — the duplicate shortcut, lower case', g('boxwood tree'), 'Christmas');
ok('Poinsettia', g('Poinsettia'), 'Christmas');
ok('Red Pointsettia — the shop own misspelling', g('Red Pointsettia'), 'Christmas');
ok('Christmas Sleigh', g('Christmas Sleigh'), 'Christmas');
ok('Dozen Rose BQ', g('Dozen Rose BQ'), 'Roses');
ok('24 Rose BQ', g('24 Rose BQ'), 'Roses');
ok('Plant', g('Plant'), 'Plants');
ok('Wrapped Bouquet', g('Wrapped Bouquet'), 'Everyday');
ok('Vase Arrangement', g('Vase Arrangement'), 'Everyday');
ok('Uncategorized is an answer, not a question', g('Uncategorized'), 'Uncategorized');

console.log('\nThe ones that must NOT be guessed');
['Seasonal', 'Long Low', 'Wreath', 'Vase', 'Flowers', 'Gift'].forEach(n =>
  ok(n + ' is left to be asked about', g(n), ''));

console.log('\nAn owner ruling wins outright');
ok('answer settles an ambiguous name',
   SM.smGuessGroup('Seasonal', { seasonal: 'Christmas' }), 'Christmas');
ok('answer overrides even a confident keyword',
   SM.smGuessGroup('Plant', { plant: 'Everyday' }), 'Everyday');
ok('answer is matched on the normalised name',
   SM.smGuessGroup('  LONG   low ', { 'long low': 'Sympathy' }), 'Sympathy');

console.log('\nAsking to be asked again');
// The × beside a filed name. For a name no keyword touches, forgetting the
// answer would be enough; for one a keyword DOES guess, it is not -- the
// keyword simply re-files it and the × looks broken. So it is recorded.
ok('a keyword-guessed name can be put back on the open list',
   SM.smGuessGroup('Plant', { plant: SM.SM_ASK }), '');
ok('and so can one that was only ever answered',
   SM.smGuessGroup('Seasonal', { seasonal: SM.SM_ASK }), '');
ok('asking again does not leak the marker as a group name',
   SM.smRollup({ rows: [{ name: 'Plant', sales: 10 }], products: 10 }, { plant: SM.SM_ASK })
     .groups.length, 0);

console.log('\nReading the Summary sheet');
// THE REPO IS PUBLIC. These figures are invented and the customer is not a
// real one; the real export is read from outside the repo at run time, and
// the assertions against it are structural so no sales figure is written in.
const sheet = [
  ['Sales Statistics'],
  ['2026-12-01 \u2013 2026-12-12'],          // EN DASH, as the export writes it
  [],
  ['Total sales', 1000],
  ['Orders', 10],
  [],
  ['Sales by product type'],
  ['Product type / custom item', 'Sales'],
  ['Wrapped Bouquet', 500],
  ['Seasonal', 300],
  ['24 Rose BQ', -50],
  [],
  ['Sales by customer'],                      // must never be read as products
  ['Customer', 'Sales'],
  ['A Customer', 250]
];
const read = SM.smReadProductTypes({ names: ['Summary'], sheets: { Summary: sheet } });
ok('stops before the next table', read.rows.length, 3);
ok('names read', read.rows.map(r => r.name), ['Wrapped Bouquet', 'Seasonal', '24 Rose BQ']);
ok('a refund keeps its sign', read.rows[2].sales, -50);
ok('period parsed across an en dash', [read.from, read.to], ['2026-12-01', '2026-12-12']);
ok('product total is the rows, not Total sales', read.products, 750);
ok('Total sales kept separately', read.totalSales, 1000);
ok('period key', SM.smPeriodKey(read), '2026-12-01_2026-12-12');
ok('a sheet with no such table', SM.smReadProductTypes({ names: ['Summary'], sheets: { Summary: [['Nothing']] } }), null);

console.log('\nThe rollup');
const roll = SM.smRollup(read, {});
okTrue('parts sum to the product total', roll.reconciles,
       'assigned ' + roll.assigned + ' + open ' + roll.open + ' vs ' + roll.products);
ok('an unguessable name is open, not filed', roll.unassigned.map(u => u.name), ['Seasonal']);
ok('a negative row stays inside its group',
   roll.groups.filter(x => x.group === 'Roses').map(x => x.sales), [-50]);
ok('groups come in display order, not alphabetical',
   roll.groups.map(x => x.group), ['Everyday', 'Roses']);
const answered = SM.smRollup(read, { seasonal: 'Christmas' });
ok('answering empties the open list', answered.unassigned.length, 0);
okTrue('and it still reconciles', answered.reconciles);
ok('Christmas picked it up', answered.groups.filter(x => x.group === 'Christmas')[0].sales, 300);

console.log('\nAgainst the shop own export');
const statsPath = F.findFile('sales-statistics-2026-12-01-to-2026-12-12*.xlsx');
(async () => {
  if (!statsPath) {
    console.log('  SKIP  no Sales Statistics export on this machine');
  } else {
    const wb = await X.xlsxRead(fs.readFileSync(statsPath));
    const r = SM.smReadProductTypes(wb);
    const roll = SM.smRollup(r, {});
    console.log('        ' + r.rows.length + ' product types, ' +
                r.from + ' to ' + r.to + ', products ' + r.products);
    okTrue('every row lands somewhere — parts sum to the product total', roll.reconciles,
           'assigned ' + roll.assigned + ' + open ' + roll.open + ' vs ' + r.products);
    okTrue('the product total is well below Total sales (delivery, tax, tips, wire)',
           r.products < r.totalSales, r.products + ' vs ' + r.totalSales);
    const by = {};
    roll.groups.forEach(x => by[x.group] = x.sales);
    console.log('        groups: ' + JSON.stringify(by));
    console.log('        open:   ' + JSON.stringify(roll.unassigned.map(u => u.name + ' ' + u.sales)));
    okTrue('the Seasonal mystery is surfaced, not buried in a group',
           roll.unassigned.some(u => SM.smNorm(u.name) === 'seasonal'));
    okTrue('both boxwood spellings land in Christmas',
           by['Christmas'] > 0 &&
           roll.groups.filter(x => x.group === 'Christmas')[0]
             .members.filter(m => SM.smNorm(m.name).indexOf('boxwood') >= 0).length === 2);
  }
  console.log(fails ? '\n' + fails + ' FAILED\n' : '\nAll passed\n');
  process.exit(fails ? 1 : 0);
})();
