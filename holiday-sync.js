// ============================================================
// HOLIDAY REVENUE — REFRESH FROM THE SALES SHEETS
// ============================================================
// Reads the "Sales <year>" workbooks and totals the daily figures into the
// holiday windows the Holiday Revenue page displays. Uses the Sheets access
// token this app already holds; no extra OAuth scope.
//
// Every guard below exists because the real sheets tripped it when these
// figures were first extracted by hand on 2026-08-03. None is hypothetical:
//
//   * Sales 2026's Sep-Dec tabs held byte-identical copies of Sales 2025's,
//     left over from duplicating the workbook. Read naively, this writes last
//     year's Christmas into this year, every single refresh, silently.
//   * Sales 2023 starts in JULY, so tab order does not imply January.
//   * Dec 9 2023 was blank in the Total row while the payment rows below it
//     held $775 of sales — a formula never filled down.
//   * The Total row sits at a different row number in different years.
//
// So: every tab is validated against the calendar before it is believed, and
// nothing is written without being shown first.

const HOLIDAY_TAB_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DOW_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// ---- date maths -------------------------------------------
// Easter moves; Mother's Day and Thanksgiving are nth-weekday rules. Computed,
// never tabulated, so this keeps working in years nobody thought about.
function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mo = Math.floor((h + l - 7 * m + 114) / 31);
  const da = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, mo - 1, da));
}
function nthWeekdayOf(y, month, weekday, n) {
  const first = new Date(Date.UTC(y, month, 1));
  const shift = (weekday - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(y, month, 1 + shift + (n - 1) * 7));
}
const hsAddDays = (d, n) => new Date(d.getTime() + n * 86400000);
const hsIso = d => d.toISOString().slice(0, 10);

// The windows, per the owner's rules: a week up to and including each holiday,
// except Thanksgiving (Mon-Thu of that week) and Christmas (all of December).
//
// Those are DEFAULTS. The buying side has always been adjustable -- when the
// flowers land differs every year and the owner is the one who knows -- and
// the selling side is no different: a late Easter, a snowed-off weekend or a
// Christmas that really started in November all move the days that earned the
// money. A date set here beats the rule, and is stored per holiday per year,
// keyed the way the figures already are.
const HS_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function holidayRevOverride(key) {
  const set = (typeof appData !== 'undefined' && appData && appData.holidayRev) || {};
  const v = set[key];
  if (!v || typeof v !== 'object') return null;
  const from = HS_DATE_RE.test(v.from || '') ? v.from : null;
  const to = HS_DATE_RE.test(v.to || '') ? v.to : null;
  // A half-set override is not a window. Ignoring it keeps the default rather
  // than inventing an end date the owner never chose.
  return from && to && from <= to ? { from, to } : null;
}

function holidayWindowsFor(y) {
  const valentine = new Date(Date.UTC(y, 1, 14));
  const easter = easterSunday(y);
  const mother = nthWeekdayOf(y, 4, 0, 2);
  const thanks = nthWeekdayOf(y, 10, 4, 4);
  const base = [
    { key: `${y}-1`,  label: "Valentine's Day", from: hsAddDays(valentine, -6), to: valentine },
    { key: `${y}-3`,  label: 'Easter',          from: hsAddDays(easter, -6),    to: easter },
    { key: `${y}-4`,  label: "Mother's Day",    from: hsAddDays(mother, -6),    to: mother },
    { key: `${y}-10`, label: 'Thanksgiving',    from: hsAddDays(thanks, -3),    to: thanks },
    { key: `${y}-11`, label: 'Christmas',       from: new Date(Date.UTC(y, 11, 1)), to: new Date(Date.UTC(y, 11, 31)) },
  ];
  return base.map(w => {
    const o = holidayRevOverride(w.key);
    return o ? { ...w, from: new Date(o.from + 'T00:00:00Z'), to: new Date(o.to + 'T00:00:00Z'), set: true }
             : { ...w, set: false };
  });
}

// Setting one half at a time has to be possible -- the owner types into one
// date box and then the other -- so a half-finished pair is stored and simply
// ignored by holidayRevOverride until both ends are valid.
function setHolidayWindow(year, month, which, value) {
  if (typeof appData === 'undefined') return;
  if (!appData.holidayRev) appData.holidayRev = {};
  const key = `${year}-${month}`;
  const cur = appData.holidayRev[key] && typeof appData.holidayRev[key] === 'object'
    ? appData.holidayRev[key] : {};
  const v = String(value || '').trim();
  const def = holidayDefaultWindow(year, month);
  const next = Object.assign({}, cur);
  if (HS_DATE_RE.test(v)) next[which] = v;
  else delete next[which];
  // Typing only one end is the common case, so seed the other from the rule
  // instead of leaving the override inert and the owner wondering why nothing
  // moved.
  if (next.from && !next.to && def) next.to = def.to;
  if (next.to && !next.from && def) next.from = def.from;
  if (!next.from && !next.to) delete appData.holidayRev[key];
  else appData.holidayRev[key] = next;
  saveData();
  if (typeof renderHolidayPanel === 'function') renderHolidayPanel();
}

function resetHolidayWindow(year, month) {
  if (typeof appData === 'undefined' || !appData.holidayRev) return;
  delete appData.holidayRev[`${year}-${month}`];
  saveData();
  if (typeof renderHolidayPanel === 'function') renderHolidayPanel();
}

// The rule's answer, ignoring any override -- what "reset" goes back to, and
// what a half-set override is completed from.
function holidayDefaultWindow(year, month) {
  const saved = (typeof appData !== 'undefined' && appData && appData.holidayRev) || {};
  const key = `${year}-${month}`;
  const had = saved[key];
  if (had) delete saved[key];
  const w = holidayWindowsFor(year).find(x => x.key === key);
  if (had) saved[key] = had;
  return w ? { from: hsIso(w.from), to: hsIso(w.to) } : null;
}

const HS_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// The days a figure covers, in words, for the table that shows the figure.
// This was only ever visible while a refresh was pending, which is the wrong
// moment: by then you are deciding whether to accept a number rather than
// reading one. The cost side has shown "buying from X to Y" on its row all
// along, so the revenue side looked like it had no window at all.
//
// The window moves with the year -- Easter, Mother's Day and Thanksgiving are
// all computed -- so it belongs against each year's cell, not the holiday's
// label.
function holidayWindowLabel(year, month) {
  const w = holidayWindowsFor(year).find(x => x.key === `${year}-${month}`);
  if (!w) return '';
  const fm = w.from.getUTCMonth(), fd = w.from.getUTCDate();
  const tm = w.to.getUTCMonth(), td = w.to.getUTCDate();
  // Christmas is the whole month. "Dec 1-31" invites the reader to check the
  // arithmetic; "all of Dec" is the fact they were after.
  const lastOfMonth = new Date(Date.UTC(year, tm + 1, 0)).getUTCDate();
  if (fm === tm && fd === 1 && td === lastOfMonth) return 'all of ' + HS_MON[tm];
  return fm === tm ? `${HS_MON[fm]} ${fd}–${td}`
                   : `${HS_MON[fm]} ${fd} – ${HS_MON[tm]} ${td}`;
}

// Which cell is being edited. The revenue table is holidays by years, so
// giving every cell two permanent date boxes would put forty of them on the
// page; one cell opens at a time instead.
let hsEditWin = null;

function hsToggleWindowEdit(key) {
  hsEditWin = (hsEditWin === key ? null : key);
  if (typeof renderHolidayPanel === 'function') renderHolidayPanel();
}

// Under a figure: the days it covers, and a way to change them.
function holidayWindowCellHtml(year, month) {
  if (month === -1) return '';                       // "Other" has no window
  const key = `${year}-${month}`;
  const w = holidayWindowsFor(year).find(x => x.key === key);
  if (!w) return '';
  const set = !!w.set;

  if (hsEditWin !== key) {
    // A figure taken from different days than the caption now shows is worse
    // than no caption: it reads as a fact about the number. Say it instead.
    const stale = holidayFigureStale(year, month);
    const was = (appData.holidayTakenFrom || {})[key];
    const partial = !!(was && was.partial);
    return `<div style="font-size:0.66rem;margin-top:3px">
      <a href="#" onclick="hsToggleWindowEdit('${key}');return false"
         style="color:${set ? 'var(--link)' : 'var(--mist)'};text-decoration:none;border-bottom:1px dotted currentColor"
         title="Change the days this figure covers">${escHtml(holidayWindowLabel(year, month))}</a>${
      set ? ' <span style="color:var(--link)" title="Not the usual window">*</span>' : ''}${
      partial && !stale ? ` <span style="color:var(--amber)" title="The window is still running">so far</span>` : ''}${
      stale ? `<div style="color:var(--red);margin-top:1px">figure is from other days — refresh</div>` : ''}</div>`;
  }
  const box = (which, val, extra) => `<input type="date" value="${escHtml(val)}" ${extra}
    onchange="setHolidayWindow(${year}, ${month}, '${which}', this.value)"
    style="font-size:0.62rem;padding:0 2px;width:108px">`;
  return `<div style="font-size:0.66rem;margin-top:3px;display:flex;flex-direction:column;gap:2px">
    ${box('from', hsIso(w.from), `max="${hsIso(w.to)}"`)}
    ${box('to', hsIso(w.to), `min="${hsIso(w.from)}"`)}
    <span>
      ${set ? `<a href="#" onclick="resetHolidayWindow(${year}, ${month});return false"
                 style="color:var(--mist)">reset</a> · ` : ''}
      <a href="#" onclick="hsToggleWindowEdit('${key}');return false" style="color:var(--mist)">done</a>
    </span>
  </div>`;
}

// ---- config -----------------------------------------------
// Accepts a full Google Sheets URL or a bare id, so the browser address bar
// can just be pasted in.
function extractSheetId(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : s;
}
function getSalesSheetId(year) {
  return (appData.salesSheets || {})[year] || '';
}
function setSalesSheetId(year, value) {
  if (!appData.salesSheets) appData.salesSheets = {};
  const id = extractSheetId(value);
  if (id) appData.salesSheets[year] = id; else delete appData.salesSheets[year];
  saveData();
  renderHolidayPanel();
}

// ---- reading a workbook -----------------------------------
const hsNum = v => {
  const raw = String(v == null ? '' : v).replace(/[$,\s]/g, '');
  if (raw === '' ) return null;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : null;
};

// Pulls { 'YYYY-MM-DD': dailyTotal } out of one Sales workbook, plus a list of
// anything that looked wrong. Tabs that fail validation contribute nothing.
async function readSalesWorkbook(sheetId, year, problems) {
  const auth = { headers: { 'Authorization': `Bearer ${accessToken}` } };

  const metaRes = await fetchRetry(`${SHEETS_BASE}/${sheetId}?fields=sheets.properties.title`, auth);
  if (!metaRes.ok) throw new Error(metaRes.status + ' ' + (await metaRes.text()).slice(0, 200));
  const titles = ((await metaRes.json()).sheets || []).map(s => s.properties.title);

  // One tab per month; anything else in the workbook is ignored.
  const monthTabs = [];
  titles.forEach(t => {
    const m = HOLIDAY_TAB_MONTHS.indexOf(String(t).trim().slice(0, 3).toLowerCase());
    if (m >= 0) monthTabs.push({ title: t, month: m });
  });
  if (!monthTabs.length) { problems.push(`${year}: no month tabs found in that workbook`); return {}; }

  const ranges = monthTabs
    .map(t => `ranges=${encodeURIComponent(`'${t.title.replace(/'/g, "''")}'!A1:AK40`)}`)
    .join('&');
  const valRes = await fetchRetry(`${SHEETS_BASE}/${sheetId}/values:batchGet?${ranges}`, auth);
  if (!valRes.ok) throw new Error(valRes.status + ' ' + (await valRes.text()).slice(0, 200));
  const valueRanges = (await valRes.json()).valueRanges || [];

  // daily     : { 'YYYY-MM-DD': totalForTheDay }
  // byChannel : { 'YYYY-MM-DD': { '<row label>': amount } } — the payment rows
  //             above the Total, keyed by their label exactly as written. The
  //             labels drift (December 2025 says "fsn" where every other month
  //             says "FN") and the row ORDER drifts too, so callers must map by
  //             label and report anything they don't recognise rather than
  //             quietly dropping a channel's takings.
  const daily = {};
  const byChannel = {};
  monthTabs.forEach((tab, idx) => {
    const rows = (valueRanges[idx] || {}).values || [];
    const monthLen = new Date(Date.UTC(year, tab.month + 1, 0)).getUTCDate();

    // The dates run across a row as 1,2,3... Find it rather than assuming a row
    // number: these sheets have shifted over the years.
    let dateRow = -1;
    for (let r = 0; r < Math.min(rows.length, 6); r++) {
      const cells = rows[r] || [];
      let run = 0;
      for (let c = 1; c <= 28 && c < cells.length; c++) {
        if (String(cells[c]).trim() === String(c)) run++; else break;
      }
      if (run >= 28) { dateRow = r; break; }
    }
    if (dateRow < 0) { problems.push(`${year} ${tab.title}: no row of day numbers found — tab skipped`); return; }

    // How many day columns this tab actually has.
    let nDays = 0;
    const hdr = rows[dateRow];
    for (let c = 1; c < hdr.length; c++) {
      if (String(hdr[c]).trim() === String(c)) nDays = c; else break;
    }

    // Weekday row, then the Total row, located by its label in column A.
    const dowRow = rows[dateRow + 1] || [];
    let totalRow = null;
    const componentRows = [];
    for (let r = dateRow + 2; r < rows.length; r++) {
      const label = String((rows[r] || [])[0] || '').trim();
      if (/^total$/i.test(label)) { totalRow = rows[r]; break; }
      if (label) componentRows.push(rows[r]);
    }
    if (!totalRow) { problems.push(`${year} ${tab.title}: no "Total" row found — tab skipped`); return; }

    // THE GUARD THAT MATTERS. A tab named "Nov" holding last year's November
    // still says "Nov". The weekday of day 1 does not lie.
    const expectedDow = DOW_NAMES[new Date(Date.UTC(year, tab.month, 1)).getUTCDay()];
    const gotDow = String(dowRow[1] || '').trim().slice(0, 3).toLowerCase();
    if (gotDow && gotDow !== expectedDow) {
      problems.push(
        `${year} ${tab.title}: day 1 is labelled ${gotDow} but ${year} says ${expectedDow}. ` +
        `That usually means the tab still holds a previous year's figures — tab skipped.`);
      return;
    }
    if (nDays !== monthLen) {
      problems.push(`${year} ${tab.title}: ${nDays} day columns, ${year} says ${monthLen} — using the first ${Math.min(nDays, monthLen)}`);
    }

    let daySum = 0;
    for (let d = 1; d <= Math.min(nDays, monthLen); d++) {
      let v = hsNum(totalRow[d]);
      if (v === null) {
        // Total formula missing for that day; the payment rows still have it.
        const parts = componentRows.map(r => hsNum((r || [])[d])).filter(x => x !== null);
        if (parts.length) {
          const recovered = parts.reduce((a, c) => a + c, 0);
          if (recovered !== 0) {
            v = recovered;
            problems.push(`${year}-${String(tab.month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}: Total cell blank, recovered ${fmt(recovered)} from the payment rows`);
          }
        }
      }
      const iso = `${year}-${String(tab.month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

      // Per-channel figures, recorded whether or not the day has a Total.
      componentRows.forEach(r => {
        const label = String((r || [])[0] || '').trim();
        const cv = hsNum((r || [])[d]);
        if (!label || cv === null || cv === 0) return;
        if (!byChannel[iso]) byChannel[iso] = {};
        byChannel[iso][label] = (byChannel[iso][label] || 0) + cv;
      });

      if (v === null) continue;
      daily[iso] = v;
      daySum += v;
    }

    // The sheet totals its own month; disagreeing with it means we misread it.
    const sheetTotal = hsNum(totalRow[Math.min(nDays, monthLen) + 1]);
    if (sheetTotal !== null && sheetTotal !== 0 && Math.abs(sheetTotal - daySum) > 0.02) {
      problems.push(`${year} ${tab.title}: days add to ${fmt(daySum)} but the tab's own total says ${fmt(sheetTotal)}`);
    }
  });

  return { daily, byChannel };
}

// ---- the refresh ------------------------------------------
// ---- the day book as a source -----------------------------
// From 2025 the shop keeps its own day book, and for this page it is a better
// source than the Sales workbooks in every way that matters: it is what the
// rest of the app already treats as revenue, it is tax-exclusive and gross of
// processor fees, and it has none of the defects listed at the top of this
// file. The worst of those bites exactly here -- Sales 2026's Sep-Dec tabs
// were copies of 2025's, so refreshing Christmas from the workbook wrote last
// year's figure into this year without saying so.
//
// NOTE THE TWO ARE NOT THE SAME MEASURE. The workbooks are bank deposits --
// net of the processor's cut and including the sales tax the customer paid --
// while the day book is neither. Reading one year from each would put a seam
// through the only comparison this page exists to make, so the source is
// decided per YEAR and shown on screen, never mixed inside one.
//
// Which source a year uses is derived, not hardcoded, so it keeps working as
// years pass. The floor is high enough that a stray entry in an old year
// cannot flip it to the day book and leave the workbook unreachable.
const HS_DAYBOOK_MIN_DAYS = 60;

function hsDayBookDays(year) {
  if (typeof appData === 'undefined' || !appData || !appData.dailySales) return 0;
  let n = 0;
  for (let m = 0; m < 12; m++) n += Object.keys(appData.dailySales[year + '-' + m] || {}).length;
  return n;
}

function holidayYearSource(year) {
  return hsDayBookDays(year) >= HS_DAYBOOK_MIN_DAYS ? 'daybook' : 'sheets';
}

// The same { 'YYYY-MM-DD': total } shape readSalesWorkbook returns, so the
// windowing, the skip rules and the confirmation step all work unchanged
// whichever source produced it.
//
// A day the shop was closed is simply absent, exactly as it is in a workbook,
// so the "days 5/7" column keeps meaning what it meant. A day recorded as zero
// is present and counts as zero -- that is data, not a gap.
function hsDailyFromDayBook(year) {
  const daily = {};
  const pad = n => String(n).padStart(2, '0');
  for (let m = 0; m < 12; m++) {
    const month = (appData.dailySales || {})[year + '-' + m] || {};
    Object.keys(month).forEach(d => {
      const rec = month[d] || {};
      let sales = 0;
      Object.keys(rec).forEach(ch => {
        if (ch.charAt(0) === '_') return;          // _tips is not a sale
        const v = rec[ch];
        if (v && typeof v === 'object') sales += (Number(v.s) || 0);
      });
      daily[year + '-' + pad(m + 1) + '-' + pad(d)] = Math.round(sales * 100) / 100;
    });
  }
  return daily;
}

let holidayRefresh = null;   // { year, source, rows:[], problems:[] } awaiting confirmation

async function refreshHolidaysFromSheets(year) {
  year = parseInt(year, 10);
  const source = holidayYearSource(year);

  // Only the workbook path needs Google. A day-book year is read from data
  // already in hand, so it works signed out and offline.
  let sheetId = null;
  if (source === 'sheets') {
    if (!accessToken) { notify('Sign in to sync first', true); return; }
    sheetId = getSalesSheetId(year);
    if (!sheetId) { notify(`No Sales workbook set for ${year}`, true); return; }
  }

  holidayRefresh = { year, source, rows: [], problems: [], loading: true };
  renderHolidayPanel();

  const problems = [];
  let daily;
  if (source === 'daybook') {
    daily = hsDailyFromDayBook(year);
  } else {
    try {
      ({ daily } = await readSalesWorkbook(sheetId, year, problems));
    } catch (e) {
      holidayRefresh = null;
      renderHolidayPanel();
      notify('Could not read that workbook: ' + describeSheetError(e), true);
      return;
    }
  }

  // Only whole, finished windows. Christmas read on the 10th of December would
  // otherwise be written as though it were the final figure.
  const today = new Date();
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());

  const rows = [];
  for (const w of holidayWindowsFor(year)) {
    const days = [];
    for (let d = new Date(w.from); d <= w.to; d = hsAddDays(d, 1)) days.push(hsIso(d));
    const present = days.filter(k => daily[k] !== undefined);
    const total = present.reduce((s, k) => s + daily[k], 0);
    const current = (appData.holidays || {})[w.key] || 0;

    // A window still running is no longer withheld. What that refusal
    // protected against -- Christmas read on the 10th of December being taken
    // for the final figure -- is now handled by marking the figure PARTIAL
    // instead, which keeps the warning and gives back the running total while
    // it is still useful to see.
    const running = w.to.getTime() >= todayUtc;
    let skip = null;
    if (!present.length) skip = source === 'daybook' ? 'no days recorded' : 'no data in the workbook';

    rows.push({
      key: w.key, label: w.label, total: Math.round(total * 100) / 100, current,
      days: present.length, of: days.length,
      from: hsIso(w.from), to: hsIso(w.to), running,
      window: `${hsIso(w.from).slice(5)} to ${hsIso(w.to).slice(5)}`,
      skip
    });
  }

  // `source` has to be carried through to here, not just set while loading:
  // the confirmation panel names it, and a figure nobody can trace back to a
  // source is the thing this page has always been bad at.
  holidayRefresh = { year, source, rows, problems, loading: false };
  renderHolidayPanel();
}

// Which window a stored figure was actually taken from. Changing the window
// does NOT retrospectively change a figure -- nothing is written until Apply --
// so once the window is displayed under the number, the caption can quietly
// start describing days the number never covered. Recording it is what lets
// the cell say so instead.
function holidayFigureStale(year, month) {
  const key = `${year}-${month}`;
  const was = (appData.holidayTakenFrom || {})[key];
  if (!was || !was.from || !was.to) return false;          // typed by hand: no claim made
  const w = holidayWindowsFor(year).find(x => x.key === key);
  if (!w) return false;
  return hsIso(w.from) !== was.from || hsIso(w.to) !== was.to;
}

// There is something to apply when the FIGURE would move, and also when only
// the WINDOW has -- a figure that covers different days than it used to is a
// change worth recording even when the arithmetic lands on the same number.
//
// Without the second case the stale warning was a trap with no way out: moving
// a window raised "figure is from other days -- refresh", a refresh that
// produced the same total offered "Nothing to apply", and the warning stayed
// up for ever. A row only counts on window alone when there IS a recorded
// window to differ from; a figure typed by hand makes no such claim and must
// not be nagged into a refresh it never asked for.
function hsRowNeedsApply(r) {
  if (r.skip) return false;
  if (r.total !== r.current) return true;
  // A partial figure whose window is now closed is worth applying again even
  // at the same total: it stops being provisional.
  const prev = (appData.holidayTakenFrom || {})[r.key];
  if (prev && prev.partial && !r.running) return true;
  const was = (appData.holidayTakenFrom || {})[r.key];
  return !!(was && (was.from !== r.from || was.to !== r.to));
}

function applyHolidayRefresh() {
  if (!holidayRefresh) return;
  if (!appData.holidays) appData.holidays = {};
  if (!appData.holidayTakenFrom) appData.holidayTakenFrom = {};
  let n = 0;
  holidayRefresh.rows.forEach(r => {
    if (!hsRowNeedsApply(r)) return;
    appData.holidays[r.key] = r.total;
    appData.holidayTakenFrom[r.key] = { from: r.from, to: r.to, partial: !!r.running };
    n++;
  });
  holidayRefresh = null;
  saveData();
  renderHolidayPanel();
  notify(n ? `Updated ${n} holiday figure${n === 1 ? '' : 's'}` : 'Nothing to change');
}

function dismissHolidayRefresh() {
  holidayRefresh = null;
  renderHolidayPanel();
}

// ---- UI fragments used by renderHolidayPanel() -------------
function holidaySetupHtml() {
  const years = (appData.years || []).slice().sort((a, b) => b - a);
  return `
    <div class="staging-area" style="margin-bottom:16px">
      <h3>Refresh the holiday figures</h3>
      <p style="color:var(--mist);font-size:0.78rem;margin-bottom:12px">
        Totals each holiday window from your day book. Years before the day book are read from
        that year’s “Sales &lt;year&gt;” workbook instead — paste its link once.
        Nothing is written until you approve it.
      </p>
      <div style="display:flex;flex-direction:column;gap:8px">
        ${years.map(y => {
          // Which source a year uses is stated here rather than inferred, so a
          // figure can always be traced back to where it came from.
          if (holidayYearSource(y) === 'daybook') {
            return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <strong style="width:52px">${y}</strong>
              <span style="flex:1;min-width:200px;font-size:0.78rem;color:var(--mist)">
                from your day book — ${hsDayBookDays(y)} days recorded</span>
              <button class="btn btn-primary btn-sm"
                onclick="refreshHolidaysFromSheets(${y})">Refresh ${y}</button>
            </div>`;
          }
          const id = getSalesSheetId(y);
          return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <strong style="width:52px">${y}</strong>
            <input type="text" value="${escHtml(id)}" placeholder="paste the Sales ${y} link or id"
              onchange="setSalesSheetId(${y}, this.value)"
              style="flex:1;min-width:200px;border:1px solid var(--border);border-radius:6px;padding:6px 8px;font-family:Inter,sans-serif;font-size:0.78rem">
            <button class="btn btn-primary btn-sm" ${id ? '' : 'disabled'}
              onclick="refreshHolidaysFromSheets(${y})">Refresh ${y}</button>
          </div>`;
        }).join('')}
      </div>
    </div>`;
}

function holidayRefreshHtml() {
  if (!holidayRefresh) return '';
  if (holidayRefresh.loading) {
    return `<div class="staging-area" style="margin-bottom:16px"><h3>Reading ${
      holidayRefresh.source === 'daybook' ? 'the day book for ' + holidayRefresh.year
                                          : 'Sales ' + holidayRefresh.year}…</h3></div>`;
  }
  const { year, rows, problems, source } = holidayRefresh;
  // Named in the heading because the two sources are different measures: the
  // day book is tax-exclusive and gross of fees, a workbook is bank deposits.
  const from = source === 'daybook' ? `Day book ${year}` : `Sales ${year}`;
  const changes = rows.filter(hsRowNeedsApply).length;

  return `
    <div class="staging-area" style="margin-bottom:16px;border:2px solid var(--accent2)">
      <h3>${from} — what this would write</h3>
      <div style="margin:-4px 0 12px;padding:8px 10px;border-radius:6px;background:var(--blue-light);
                  font-size:0.78rem;color:var(--ink)">
        <strong>Nothing has been saved yet.</strong> Press <em>Apply</em> at the bottom to write these figures.
      </div>
      <div class="staging-table-wrap">
      <table>
        <thead><tr><th>Holiday</th><th>Window</th><th>Days</th><th>Now</th><th>Would become</th></tr></thead>
        <tbody>
          ${rows.map(r => `
            <tr${r.skip ? ' style="opacity:0.55"' : ''}>
              <td><strong>${r.label}</strong></td>
              <td style="font-size:0.75rem;color:var(--mist)">${r.window}</td>
              <td style="font-size:0.75rem;color:var(--mist)">${r.skip ? '—' : r.days + '/' + r.of}</td>
              <td>${fmt(r.current)}</td>
              <td>${r.skip
                    ? `<span style="color:var(--mist);font-size:0.75rem">skipped — ${r.skip}</span>`
                    : r.total !== r.current
                      ? `<span class="amount-in">${fmt(r.total)}</span>${
                          r.running ? ` <span style="color:var(--amber);font-size:0.72rem">so far</span>` : ''}`
                      : hsRowNeedsApply(r)
                        ? `<span style="color:var(--mist);font-size:0.75rem">same figure, new window</span>`
                        : `<span style="color:var(--mist)">unchanged</span>`}</td>
            </tr>`).join('')}
        </tbody>
      </table>
      </div>
      ${problems.length ? `
        <div style="margin-top:12px;padding:10px;border-radius:6px;background:var(--red-light);border:1px solid var(--red)">
          <strong style="font-size:0.8rem;color:var(--red)">Worth a look (${problems.length})</strong>
          <ul style="margin:6px 0 0 18px;font-size:0.75rem;color:var(--ink-soft)">
            ${problems.map(p => `<li>${escHtml(p)}</li>`).join('')}
          </ul>
        </div>` : ''}
      <div style="margin-top:12px;display:flex;gap:8px">
        <button class="btn btn-primary" onclick="applyHolidayRefresh()" ${changes ? '' : 'disabled'}>
          ${changes ? `Apply ${changes} change${changes === 1 ? '' : 's'}` : 'Nothing to apply'}
        </button>
        <button class="btn btn-outline" onclick="dismissHolidayRefresh()">Cancel</button>
      </div>
    </div>`;
}
