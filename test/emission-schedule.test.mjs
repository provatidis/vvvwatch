import test from 'node:test';
import assert from 'node:assert/strict';
import { EMISSION_SCHEDULE, POLICY_LOG } from '../lib/config.js';
import { diemTradeoff, emissionOutlook, holderSummary, scheduledRateFactor } from '../lib/holders.js';
import { dayOffset, makeSnapshot, scheduledEmissions } from '../lib/metrics.js';
import { CALC_DEFAULTS, calcResult, holderPanels, rulesPanel } from '../lib/sections.js';

const end = '2026-12-16';
const curve = [{supply: 37500, rate: 467.6681153346494}, {supply: 38000, rate: 499.97578654034714}];
const near = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// 40M staked gives round staking rates. Burns are 37.5% of 30 days of issuance at 2M a year.
const page = (rate = 2_000_000, lastDay = end) => ({
  lastDay,
  rules: {asOf: lastDay, changes: [], policy: [],
    values: {emissionRatePerYear: rate, venicePct: 0, venicePctLocked: 0.2, cooldown: 604800, diemCooldown: 86400, curve},
    ...(scheduledEmissions(rate, lastDay) ? {scheduledEmissions: scheduledEmissions(rate, lastDay)} : {})},
  supply: {staked: 40_000_000, locked: 8_500_000, effective: 81_000_000,
    windows: {30: {minted: 2e6 * 30 / 365, burned: 0.375 * 2e6 * 30 / 365, ratio: 0.375, annualized: 0.0156, end: lastDay}}},
  diem: {supply: 37200, target: 40000}
});

test('the schedule in the config matches its dated policy entry', () => {
  const {steps, announced} = EMISSION_SCHEDULE;
  assert.ok(steps.every((step, i) => !i || (step.date > steps[i - 1].date && step.rate < steps[i - 1].rate)));
  assert.ok(POLICY_LOG.every((event, i) => !i || event.date >= POLICY_LOG[i - 1].date));
  const entry = POLICY_LOG.find(event => event.date === announced && event.kind === 'emissions');
  assert.match(entry.label, /1\.8M VVV on January 5, 1\.5M on February 5 and 1M on March 5, 2027/);
  assert.equal(entry.sourceUrl, EMISSION_SCHEDULE.sourceUrl);
});

test('a cut stays listed until the contract shows its rate, and is marked overdue once its day has closed', () => {
  assert.deepEqual(scheduledEmissions(2_000_000, end).steps,
    [{date: '2027-01-05', rate: 1_800_000}, {date: '2027-02-05', rate: 1_500_000}, {date: '2027-03-05', rate: 1_000_000}]);
  assert.deepEqual(scheduledEmissions(1_800_000, '2027-01-05').steps.map(step => step.rate), [1_500_000, 1_000_000]);
  assert.deepEqual(scheduledEmissions(2_000_000, '2027-01-04').steps[0], {date: '2027-01-05', rate: 1_800_000});
  assert.deepEqual(scheduledEmissions(2_000_000, '2027-01-05').steps[0], {date: '2027-01-05', rate: 1_800_000, overdue: true});
  assert.deepEqual(scheduledEmissions(1_700_000, '2027-01-05').steps.map(step => step.rate), [1_500_000, 1_000_000]);
  assert.equal(scheduledEmissions(1_000_000, '2027-03-05'), null);
  assert.equal(scheduledEmissions(undefined, end), null);
  assert.equal(scheduledEmissions(2_000_000, null), null);
});

test('the snapshot carries pending cuts only when the contract rate is known', () => {
  const rows = Array.from({length: 91}, (_, i) => ({
    date: dayOffset(end, i - 90), fromBlock: i * 10 + 1, toBlock: i * 10 + 10,
    dailyMinted: 100, dailyBurned: 30, effective: 2_000_000, staked: 100_000, locked: 25_000,
    diemSupply: 10_000, diemStaked: 8_000, mintRate: 400, veniceVvv: 800, veniceSvvv: 500, veniceCooldown: 0,
    mintVenice: 0, exitsStarted: 0
  }));
  const snapshot = values => makeSnapshot({days: rows, lastDay: end, rules: {values, changes: []}, policy: []},
    {lastDay: end, buybacks: {asOf: end, cycles: []}, sales: {days: []}}, {utilization: null, prices: null},
    {now: new Date('2026-12-17T10:30:00Z')});
  const known = snapshot({emissionRatePerYear: 2_000_000}).rules.scheduledEmissions;
  assert.equal(known.announced, '2026-12-09');
  assert.equal(known.steps.length, 3);
  assert.ok(!('scheduledEmissions' in snapshot({}).rules));
});

test('the average rate over a holding period follows the announced dates', () => {
  const steps = scheduledEmissions(2_000_000, end).steps;
  const from = Date.parse('2026-12-17T00:00:00Z');
  // 19 days at 2M, 31 at 1.8M, 28 at 1.5M and the remaining 287 at 1M.
  near(scheduledRateFactor(steps, 2_000_000, from, 1), (19 * 2 + 31 * 1.8 + 28 * 1.5 + 287) / (365 * 2));
  near(scheduledRateFactor(steps, 2_000_000, from, 2), (19 * 2 + 31 * 1.8 + 28 * 1.5 + 652) / (730 * 2));
  assert.equal(scheduledRateFactor(steps, 2_000_000, from, 19 / 365), 1);
  assert.equal(scheduledRateFactor([], 2_000_000, from, 1), 1);
  assert.equal(scheduledRateFactor(undefined, 2_000_000, from, 1), 1);
  // A cut that is overdue counts from the start. A step at or above the current rate is ignored.
  near(scheduledRateFactor([{date: '2026-12-01', rate: 1_800_000}], 2_000_000, from, 1), 0.9);
  assert.equal(scheduledRateFactor([{date: '2027-01-05', rate: 2_000_000}], 2_000_000, from, 1), 1);
  for (const bad of [[steps, 0, from, 1], [steps, 2_000_000, NaN, 1], [steps, 2_000_000, from, 0]]) assert.equal(scheduledRateFactor(...bad), 1);
});

test('each cut is shown with the staking rate and burn cover it would give today', () => {
  const s = page();
  const outlook = emissionOutlook(s);
  assert.deepEqual(outlook.map(cut => cut.date), ['2027-01-05', '2027-02-05', '2027-03-05']);
  [0.045, 0.0375, 0.025].forEach((rate, i) => near(outlook[i].aprU, rate));
  [0.375 * 2 / 1.8, 0.5, 0.75].forEach((cover, i) => near(outlook[i].cover, cover));
  const panel = text(holderPanels(s)['holders-panel']);
  assert.match(panel, /Announced emission cuts When VVV issued a year Staking rate Burn cover Now 2M 5% 37\.5% From 5 Jan 2027 1\.8M 4\.5% 41\.7% From 5 Feb 2027 1\.5M 3\.75% 50% From 5 Mar 2027 1M 2\.5% 75%/);
  assert.match(panel, /Venice announced these cuts on 9 Dec 2026\. Each takes effect when its control Safe changes the rate onchain\./);
  assert.match(holderPanels(s)['holders-panel'], /<a [^>]*href="https:\/\/x\.com\/VeniceAI\/status\/2130709373551038904"/);
});

test('the unlock outlook also counts the announced cuts', () => {
  // The readings of 17 December 2026: 13,252 VVV unlock a day and 12 streams end in January.
  const vesting = {asOf: '2026-12-17T06:00:00.000Z', dailyDripRate: 13252, totalWithdrawn: 7385455, totalStreams: 40,
    dripCliff: {date: '2027-01-01', dropPct: 96, streamCount: 12}, history: null};
  const outlook = s => text(holderPanels(s)['holders-panel']).match(/12 streams are scheduled.*?(?= Historical| VeniceStats vesting)/)[0];
  // Now 2,000,000 / 365 + 13,252 a day. Then 1,000,000 / 365 + 4% of 13,252.
  near(1 - (1e6 / 365 + 0.04 * 13252) / (2e6 / 365 + 13252), 0.8254, 0.0001);
  assert.equal(outlook({...page(), vesting}), '12 streams are scheduled to end in January 2027. VeniceStats estimates the daily unlock rate ' +
    'will fall by about 96%. If issuance holds steady, the combined flow from minting and unlocks would fall about 68%. ' +
    'Counting the emission cuts announced through 5 Mar 2027, it would fall about 83%.');
  // With no cut pending the sentence about cuts goes.
  const none = {...page(), vesting};
  delete none.rules.scheduledEmissions;
  assert.equal(outlook(none), '12 streams are scheduled to end in January 2027. VeniceStats estimates the daily unlock rate ' +
    'will fall by about 96%. If issuance holds steady, the combined flow from minting and unlocks would fall about 68%.');
  // Without a comparable issuance reading neither projection is stated.
  const stale = {...page(), vesting, sources: {protocol: {ok: false}}};
  assert.equal(outlook(stale), '12 streams are scheduled to end in January 2027. VeniceStats estimates the daily unlock rate will fall by about 96%.');
});

test('a missed date is labelled and a finished schedule disappears', () => {
  const late = text(holderPanels(page(2_000_000, '2027-01-06'))['holders-panel']);
  assert.match(late, /Announced for 5 Jan 2027, not yet onchain 1\.8M/);
  assert.match(late, /From 5 Feb 2027 1\.5M/);
  assert.match(text(rulesPanel(page(2_000_000, '2027-01-06'))), /VVV per year · 1\.8M announced for 5 Jan 2027/);
  assert.match(text(rulesPanel(page())), /Annual issuance rate 2M VVV per year · 1\.8M announced from 5 Jan 2027/);
  const done = page(1_000_000, '2027-03-06');
  assert.deepEqual(holderSummary(done).outlook, []);
  assert.doesNotMatch(holderPanels(done)['holders-panel'], /Announced emission cuts/);
  assert.match(text(rulesPanel(done)), /Annual issuance rate 1M VVV per year Locked-stake/);
  const older = page();
  delete older.rules.scheduledEmissions;
  assert.doesNotMatch(holderPanels(older)['holders-panel'], /Announced emission cuts/);
});

test('the DIEM calculator counts pending cuts in forgone rewards and says so', () => {
  const s = page(), h = holderSummary(s);
  const factor = (19 * 2 + 31 * 1.8 + 28 * 1.5 + 287) / (365 * 2);
  // 467.668 sVVV locked, and locked stake earns 1 percentage point less a year at today's rate.
  assert.match(text(calcResult(s, h, CALC_DEFAULTS)), /forgoes an estimated 2\.71 VVV in staking rewards over 1 year, counting the announced emission cuts\./);
  near(467.6681153346494 * 0.01 * factor, 2.7087, 0.0001);
  const plain = page();
  delete plain.rules.scheduledEmissions;
  assert.match(text(calcResult(plain, holderSummary(plain), CALC_DEFAULTS)), /forgoes an estimated 4\.68 VVV in staking rewards over 1 year\. /);
  const scenario = {n: 1, usePerDay: 1, years: 1, supply: 37200, curve, aprU: 0.05, aprL: 0.04, pVVV: 25, pDIEM: 2000};
  const today = diemTradeoff(scenario), cut = diemTradeoff({...scenario, rateFactor: factor});
  near(cut.forgoneVVV, today.forgoneVVV * factor);
  near(cut.forgoneUsd, today.forgoneUsd * factor);
  near(cut.breakEvenUse, today.breakEvenUse * factor);
  near(cut.buybackTotal, 2000 - today.forgoneUsd * factor);
  assert.equal(cut.gap, today.gap);
  assert.equal(today.rateFactor, 1);
  for (const bad of [0, -1, NaN, undefined]) assert.equal(diemTradeoff({...scenario, rateFactor: bad}).forgoneVVV, today.forgoneVVV);
});
