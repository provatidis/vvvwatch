import assert from 'node:assert/strict';
import test from 'node:test';
import { GAP_DAYS, planAlerts } from '../lib/alerts.js';

const day = n => '2026-11-' + String(n).padStart(2, '0');
const history = {windows: {30: {unlocked: 402139, withdrawn: 413424}}};
// A snapshot with every optional part in place. `change` edits a copy.
function page(n, change = s => s) {
  const lastDay = day(n);
  return change({lastDay, checks: [], rules: {}, buybacks: {cycles: []},
    sources: {protocol: {ok: true, asOf: lastDay}, sales: {ok: true, asOf: lastDay}},
    vesting: {asOf: lastDay + 'T06:00:00.000Z', history}, diem: {utilization: {date: lastDay, ratio: 0.58}},
    prices: {vvv: {usd: 26}, diem: {usd: 2000}}, supply: {circulating: {vvv: 49_870_000}},
    sales: {reference: {asOf: lastDay, days: []}}});
}
const noHistory = s => ({...s, vesting: {...s.vesting, history: null}});
const through = (journal, snapshots) => snapshots.reduce((j, s) => planAlerts(j, s), journal);

test('three daily snapshots without a part open one issue, and its return closes it', () => {
  assert.equal(GAP_DAYS, 3);
  let journal = through(null, [page(25), page(26, noHistory), page(27, noHistory)]);
  assert.deepEqual(journal.issues, {});
  assert.deepEqual(journal.states.pageGaps, {vestingHistory: {since: day(26), last: day(27), incident: null}});
  journal = planAlerts(journal, page(28, noHistory));
  const id = 'gap-vestingHistory-' + day(26);
  assert.deepEqual(Object.keys(journal.issues), [id]);
  assert.equal(journal.issues[id].title, 'Missing from the page: Vesting history · 2026-11-26');
  assert.equal(journal.issues[id].open, true);
  assert.equal(journal.issues[id].once, undefined);
  assert.equal(journal.issues[id].body, 'This part was missing from 3 consecutive daily snapshots starting on 2026-11-26. ' +
    'The vesting card says “Historical stream balances are unavailable for these supply windows.”\n\nCompleted UTC day: 2026-11-28.\n\n' +
    'The refresh log gives the reason on a line starting “Vesting history:”. ' +
    '[Refresh runs](https://github.com/provatidis/vvvwatch/actions/workflows/watch.yml)\n\n' +
    'The bot closes this issue when the part is back in a snapshot.');
  // The same issue is kept up to date. Nothing else opens.
  journal = through(journal, [page(29, noHistory), page(30, noHistory)]);
  assert.deepEqual(Object.keys(journal.issues), [id]);
  assert.match(journal.issues[id].body, /Completed UTC day: 2026-11-30\./);
  assert.deepEqual(planAlerts(journal, page(30, noHistory)), journal);
  // A refresh later the same day brings it back.
  journal = planAlerts(journal, page(30));
  assert.deepEqual(journal.issues[id], {title: 'Missing from the page: Vesting history · 2026-11-26', open: false,
    body: 'Back in the snapshot for 2026-11-30. First seen missing on 2026-11-26 and last seen missing on 2026-11-30.'});
  assert.deepEqual(journal.states.pageGaps, {});
  assert.deepEqual(planAlerts(journal, page(30)), journal);
});

test('skipped dates, retries and unknown readings cannot complete a three-day streak', () => {
  const unknown = s => ({...s, vesting:null});
  const missing = n => page(n, noHistory);
  let journal = through(null, [missing(5), missing(7), missing(7), missing(8), page(9, unknown), missing(10), missing(11)]);
  assert.deepEqual(journal.issues, {});
  assert.equal(journal.states.pageGaps.vestingHistory.since, day(10));
  journal = planAlerts(journal, missing(12));
  const id = 'gap-vestingHistory-' + day(10);
  assert.deepEqual(Object.keys(journal.issues), [id]);
  journal = through(journal, [page(13, unknown), missing(16), missing(16)]);
  assert.deepEqual(Object.keys(journal.issues), [id]);
  assert.equal(journal.issues[id].open, true);
  assert.match(journal.issues[id].body, /3 consecutive daily snapshots starting on 2026-11-10/);
  assert.doesNotMatch(journal.issues[id].body, /7 days/);
  assert.equal(planAlerts(journal, page(17)).issues[id].open, false);
});

test('a stale grade interrupts a pending streak without confirming a recovery', () => {
  const grade = (n, state) => page(n, s => ({...s, checks:[{id:'exits', title:'Staking exits', text:'Test', state}]}));
  const journal = through(null, [grade(1,'pending'), grade(2,'stale'), grade(3,'pending'), grade(4,'pending')]);
  assert.deepEqual(journal.issues, {});
  const next = planAlerts(journal, grade(5,'pending'));
  assert.deepEqual(Object.keys(next.issues), ['gap-grade-exits-' + day(3)]);
});

test('a gap shorter than three days leaves no issue and the count starts again', () => {
  const noPrices = s => ({...s, prices: null});
  let journal = through(null, [page(10), page(11, noPrices), page(12, noPrices), page(13)]);
  assert.deepEqual([journal.issues, journal.states.pageGaps], [{}, {}]);
  journal = through(journal, [page(14, noPrices), page(15, noPrices)]);
  assert.deepEqual(journal.issues, {});
  // A snapshot for an earlier day does not move the count.
  assert.deepEqual(planAlerts(journal, page(13, noPrices)).states.pageGaps, journal.states.pageGaps);
  journal = planAlerts(journal, page(16, noPrices));
  assert.deepEqual(Object.keys(journal.issues), ['gap-prices-' + day(14)]);
  assert.match(journal.issues['gap-prices-' + day(14)].body, /“Quote unavailable”[\s\S]+line starting “price:”/);
});

test('each missing part gets its own issue, and the history is not judged while the schedule is missing', () => {
  const outage = s => ({...s, vesting: null, diem: {utilization: null}, sales: {reference: null}, supply: {circulating: null}});
  const journal = through(null, [page(10), page(11, outage), page(12, outage), page(13, outage)]);
  assert.deepEqual(Object.keys(journal.issues).sort(), ['circulating', 'reference', 'usage', 'vesting'].map(part => 'gap-' + part + '-' + day(11)));
  assert.equal(journal.issues['gap-vesting-' + day(11)].title, 'Missing from the page: Vesting schedule · 2026-11-11');
  assert.equal(journal.states.pageGaps.vestingHistory, undefined);
  const back = planAlerts(journal, page(14));
  assert.ok(Object.values(back.issues).every(issue => issue.open === false));
});

test('three failed expiry reads open one issue even when verified stream balances remain available', () => {
  const reading = (n, controlExpiries) => page(n, s => ({...s,
    vesting:{...s.vesting, history:{...history, controlExpiries}}}));
  const missing = n => reading(n, null);
  const id = 'gap-vestingExpiries-' + day(14);
  let journal = through(null, [missing(10), missing(11), page(12), page(13, noHistory), missing(14), missing(14), missing(15)]);
  assert.deepEqual(journal.issues, {});
  journal = planAlerts(journal, missing(16));
  assert.deepEqual(Object.keys(journal.issues), [id]);
  assert.match(journal.issues[id].body, /Vesting expiry dates unavailable/);
  assert.equal(journal.issues[id].open,true);
  // A missing history gives no evidence of recovery. A verified empty schedule does.
  journal = planAlerts(journal, page(17, noHistory));
  assert.equal(journal.issues[id].open,true);
  journal = planAlerts(journal, reading(18, []));
  assert.equal(journal.issues[id].open,false);
});

test('a purchase reference that stops updating counts as missing once it is more than two days behind', () => {
  const behind = days => s => ({...s, sales: {reference: {asOf: day(Number(s.lastDay.slice(-2)) - days), days: []}}});
  const fine = through(null, [page(10, behind(2)), page(11, behind(2)), page(12, behind(2)), page(13, behind(2))]);
  assert.deepEqual([fine.issues, fine.states.pageGaps], [{}, {}]);
  const stuck = through(null, [page(10, behind(3)), page(11, behind(4)), page(12, behind(5))]);
  assert.deepEqual(Object.keys(stuck.issues), ['gap-reference-' + day(10)]);
});

test('a check that stays pending opens an issue, and a stale one is left to the failing run', () => {
  const check = state => ({id: 'exits', title: 'Staking exits', state, value: null,
    text: state === 'pending' ? 'Needs seven complete UTC days of verified staking flows.' : '1.2% of ending stake.'});
  const withCheck = state => s => ({...s, checks: [check(state)]});
  let journal = through(null, [page(10, withCheck('healthy')), page(11, withCheck('pending')), page(12, withCheck('pending')), page(13, withCheck('pending'))]);
  const id = 'gap-grade-exits-' + day(11);
  assert.deepEqual(Object.keys(journal.issues), [id]);
  assert.equal(journal.issues[id].title, 'Missing from the page: Staking exits grade · 2026-11-11');
  assert.match(journal.issues[id].body, /The check shows “Pending” in place of a grade\. Needs seven complete UTC days of verified staking flows\.\n\nCompleted UTC day: 2026-11-13\.\n\n\[Refresh runs\]/);
  // A stale reading neither restores nor extends the gap.
  const stale = planAlerts(journal, page(14, withCheck('stale')));
  assert.deepEqual(stale.states.pageGaps, journal.states.pageGaps);
  journal = planAlerts(stale, page(15, withCheck('watch')));
  assert.equal(journal.issues[id].open, false);
  const onlyStale = through(null, [page(10, withCheck('healthy')), ...[11, 12, 13, 14].map(n => page(n, withCheck('stale')))]);
  assert.deepEqual(onlyStale.issues, {});
});

test('a snapshot that does not carry the optional parts is not judged', () => {
  const bare = n => ({lastDay: day(n), checks: [], rules: {}, buybacks: {cycles: []}, sources: {protocol: {ok: true, asOf: day(n)}}});
  const journal = through(null, [10, 11, 12, 13, 14].map(bare));
  assert.deepEqual([journal.issues, journal.states.pageGaps], [{}, {}]);
});
