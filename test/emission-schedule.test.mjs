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

// 40M staked gives round staking rates. The last 30 days have a different burn pace.
const page = (rate = 2_000_000, lastDay = end) => ({
  lastDay,
  rules: {asOf: lastDay, changes: [], policy: [],
    values: {emissionRatePerYear: rate, venicePct: 0, venicePctLocked: 0.2, cooldown: 604800, diemCooldown: 86400, curve},
    ...(scheduledEmissions(rate, lastDay) ? {scheduledEmissions: scheduledEmissions(rate, lastDay)} : {})},
  supply: {staked: 40_000_000, locked: 8_500_000, effective: 81_000_000,
    windows: {30: {minted: 2e6 * 30 / 365, burned: 0.5 * 2e6 * 30 / 365, ratio: 0.5, end: lastDay},
      90: {start:dayOffset(lastDay,-89), end:lastDay, burned:0.375 * 2e6 * 90 / 365}}},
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
  // A per-second rate can annualize to slightly more or less than the announced figure.
  for (const rate of [1_800_000.0009216, 1_799_999.99997552]) {
    assert.deepEqual(scheduledEmissions(rate, '2027-01-05').steps, [{date: '2027-02-05', rate: 1_500_000}, {date: '2027-03-05', rate: 1_000_000}]);
  }
  assert.equal(scheduledEmissions(1_000_000.0009, '2027-03-05'), null);
  assert.equal(scheduledEmissions(1_800_001, '2027-01-05').steps[0].overdue, true);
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
  // Missed dates must never acquire a new assumed effective date.
  assert.equal(scheduledRateFactor([{date: '2026-12-01', rate: 1_800_000}], 2_000_000, from, 1), 1);
  assert.equal(scheduledRateFactor([{...steps[0], overdue:true}], 2_000_000, from, 1), 1);
  assert.equal(scheduledRateFactor([{date:'2026-12-17', rate:1_800_000}], 2_000_000, from, 1), 0.9);
  assert.equal(scheduledEmissions(2_000_000, '2026-12-08'), null);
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
  assert.match(panel, /Announced emission cuts When VVV issued a year Staking rate Cover at this rate Now 2M 5% 37\.5% From 5 Jan 2027 1\.8M 4\.5% 41\.7% From 5 Feb 2027 1\.5M 3\.75% 50% From 5 Mar 2027 1M 2\.5% 75%/);
  assert.match(panel, /90-day burn pace fixed/);
  assert.match(panel, /Venice announced these cuts on 9 Dec 2026\. Each takes effect when its control Safe changes the rate onchain\./);
  assert.match(holderPanels(s)['holders-panel'], /<a [^>]*href="https:\/\/x\.com\/VeniceAI\/status\/2130709373551038904"/);
});

const vesting = (lastDay = end, history = null) => ({
  asOf: dayOffset(lastDay,1) + 'T06:00:00.000Z', dailyDripRate:13252, totalWithdrawn:7385455, totalStreams:32,
  dripCliff: {date:'2027-01-01', dropPct:96, streamCount:12}, history
});
const unlockText = s => text(holderPanels(s)['holders-panel']).split('Vesting and unlocks').at(-1).split('VeniceStats vesting schedule')[0];
const group = {date:'2027-01-27', streamCount:12, lastEndUtc:'2027-01-27T19:33:00.000Z'};
const confirmed = (asOf = end, controlExpiries = [group]) => ({asOf, controlExpiries});

test('the outlook separates the post-expiry daily rate from later issuance cuts', () => {
  const panel = unlockText({...page(), vesting:vesting(end, confirmed())});
  assert.match(panel, /VeniceStats reports 32 streams in its vesting summary/);
  assert.doesNotMatch(panel, /32 streams created by/);
  assert.match(panel, /12 streams are scheduled to end on 27 Jan 2027/);
  // 13,252 per day at present, falling to 4% of that rate, plus 2M, 1.8M or 1M per year.
  const drop = annual => Math.round(100 * (1 - (annual/365 + 13252*0.04) / (2e6/365 + 13252)));
  assert.deepEqual([2e6,1.8e6,1e6].map(drop), [68,71,83]);
  assert.match(panel, /daily unlocks will fall about 96%.*combined would fall about 68%/);
  assert.match(panel, /71% lower after 27 Jan 2027 and 83% lower from 5 Mar 2027 than today/);
  const none = {...page(), vesting:vesting(end, confirmed())};
  delete none.rules.scheduledEmissions;
  assert.match(unlockText(none), /68%/);
  assert.doesNotMatch(unlockText(none), /71%|83%/);
  const stale = {...page(), vesting:vesting(), sources:{protocol:{ok:false}}};
  assert.match(unlockText(stale), /96%/);
  assert.doesNotMatch(unlockText(stale), /68%|71%|83%/);
});

test('a month bucket alone cannot establish an exact date or the rate on that date', () => {
  for (const history of [null, confirmed('2026-12-15'), confirmed(end, [{...group,streamCount:11}]),
      confirmed(end, [group,{date:'2027-01-30',streamCount:1}]), confirmed(end,[{...group,date:'2027-01-45'}])]) {
    const panel = unlockText({...page(), vesting:vesting(end, history)});
    assert.match(panel, /scheduled to end in January 2027/);
    assert.match(panel, /83% lower from 5 Mar 2027/);
    assert.doesNotMatch(panel, /1 Jan 2027|27 Jan 2027|71%/);
  }
  const dated = lastDay => unlockText({...page(2e6,lastDay),vesting:vesting(lastDay,confirmed(lastDay))});
  assert.match(dated('2027-01-05'), /27 Jan 2027.*68%.*83%/);
  assert.doesNotMatch(dated('2027-01-05'), /71%/);
  assert.match(dated('2027-01-26'), /scheduled to end on 27 Jan 2027/);
  const after = {...page(2e6,'2027-01-26'), vesting:vesting('2027-01-26', confirmed('2027-01-26')),
    generatedAt:group.lastEndUtc};
  assert.doesNotMatch(unlockText(after), /scheduled to end|lower from/);
  assert.doesNotMatch(dated('2027-01-27'), /scheduled to end|lower from/);
  assert.doesNotMatch(unlockText({...page(2e6,'2027-01-05'),vesting:vesting('2027-01-05')}), /scheduled to end/);
});

test('the summary and the independently verified Safe sender count have separate scopes', () => {
  const snapshot = page();
  const bounds = {start:'2026-11-17', end, startBlock:123, endBlock:456};
  Object.assign(snapshot.supply.windows[30], bounds);
  const history = {...confirmed(), streamCount:206, controlStreamCount:38,
    windows:{30:{...bounds, unlocked:1000, withdrawn:950}}};
  snapshot.vesting = vesting(end,history);
  assert.match(unlockText(snapshot), /VeniceStats reports 32 streams.*206 indexed VVV streams across all senders · 38 with Venice’s control Safe as sender/);
  delete history.controlStreamCount;
  assert.doesNotMatch(unlockText(snapshot), /with Venice’s control Safe as sender/);
  history.controlStreamCount = 207;
  assert.doesNotMatch(unlockText(snapshot), /with Venice’s control Safe as sender/);
});

test('during the expiry month, missing dates keep a neutral notice without assuming a future drop', () => {
  const day = '2027-01-05';
  for (const history of [null, confirmed(day,null), confirmed(day,[]), confirmed(end), confirmed(day,[{...group,streamCount:11}])]) {
    const panel = unlockText({...page(2e6,day), vesting:vesting(day,history)});
    assert.match(panel, /12 streams ending in January 2027.*exact date is unconfirmed/);
    assert.doesNotMatch(panel, /27 Jan|will fall|would fall|lower from|96%/);
  }
  const after = '2027-01-31';
  assert.doesNotMatch(unlockText({...page(2e6,after),vesting:vesting(after)}), /ending in January 2027|unconfirmed/);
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

test('the DIEM calculator keeps current-rate costs first and models timely cuts separately', () => {
  const s = page(), h = holderSummary(s);
  const factor = (19 * 2 + 31 * 1.8 + 28 * 1.5 + 287) / (365 * 2);
  // 467.668 sVVV locked, and locked stake earns 1 percentage point less a year at today's rate.
  const both = text(calcResult(s, h, CALC_DEFAULTS));
  assert.match(both, /Current rate If cuts take effect Rewards forgone 4\.68 VVV 2\.71 VVV/);
  assert.doesNotMatch(both, /Buyback budget|Break-even use|NaN|undefined/);
  near(467.6681153346494 * 0.01 * factor, 2.7087, 0.0001);
  const plain = page();
  delete plain.rules.scheduledEmissions;
  const only = text(calcResult(plain, holderSummary(plain), CALC_DEFAULTS));
  assert.match(only, /Current rate Rewards forgone 4\.68 VVV/);
  assert.doesNotMatch(only, /If cuts take effect/);
  const scenario = {n: 1, usePerDay: 1, years: 1, supply: 37200, curve, aprU: 0.05, aprL: 0.04, pVVV: 25, pDIEM: 2000};
  const today = diemTradeoff(scenario), cut = diemTradeoff({...scenario, rateFactor: factor});
  near(cut.forgoneVVV, today.forgoneVVV * factor);
  near(cut.forgoneUsd, today.forgoneUsd * factor);
  near(cut.breakEvenUse, today.breakEvenUse * factor);
  near(cut.buybackTotal, 2000 - today.forgoneUsd * factor);
  assert.equal(cut.gap, today.gap);
  assert.equal(today.rateFactor, 1);
  for (const bad of [0, -1, NaN, undefined]) assert.equal(diemTradeoff({...scenario, rateFactor: bad}).forgoneVVV, today.forgoneVVV);
  s.prices = {diem: {asOf:'2026-12-16T00:00:00Z'}};
  const priced = text(calcResult(s, {...h, pVVV:25, pDIEM:2000}, CALC_DEFAULTS));
  assert.match(priced, /4\.68 VVV \(\$117\) 2\.71 VVV \(\$68\)/);
  assert.match(priced, /\$0\.32\/day \$0\.19\/day/);
  assert.match(priced, /\+\$248 \+\$297/);
  assert.match(priced, /Buyback budget \$1,883 \$1,932/);
});

test('break-even compares each scenario with the daily cap before rounding', () => {
  const s = page();
  s.rules.values.curve = [{supply:40000, rate:365}];
  const h = {...holderSummary(s), yields:{aprU:0.0625, aprL:0.03125}};
  const show = pVVV => text(calcResult(s, {...h, pVVV}, CALC_DEFAULTS));
  assert.match(show(32), /Break-even use per DIEM \$1\.00\/day/);
  assert.match(show(32), /Credit value after lost rewards \$0 /);
  const above = show(32.032); // $1.001/day at the current rate, below $1 after scheduled cuts.
  assert.match(above, /Above \$1\/day cap \$0\.58\/day/);
  assert.match(show(32.04), /Credit value after lost rewards −\$0\.46/);
  assert.match(above, /offsets lost staking rewards/);
  assert.match(show(80), /Above \$1\/day cap Above \$1\/day cap/);
  assert.doesNotMatch(show(null), /Break-even|Above \$1\/day cap/);
});

test('costs depend on the inputs, with one column for identical yields and no invented prices', () => {
  const s = page();
  s.prices = {diem: {asOf:'2026-12-16T00:00:00Z'}};
  const h = {...holderSummary(s), pVVV:25, pDIEM:90};
  const inputs = {...CALC_DEFAULTS, use:0, n:2, existing:true, priorDiem:10, priorLocked:4000};
  const pair = text(calcResult(s, h, inputs));
  assert.match(pair, /Credit value after lost rewards −\$234 −\$135/);
  assert.match(pair, /Buyback budget Short by \$54 \$45 \(\$22\.28 each\)/);
  assert.match(pair, /pooled rate/);
  const free = text(calcResult(s, {...h, yields:{aprU:0.04,aprL:0.04}}, inputs));
  assert.doesNotMatch(free, /If cuts take effect/);
  assert.match(free, /Rewards forgone 0 VVV/);
  const missing = text(calcResult(s, {...h, pDIEM:null}, inputs));
  assert.match(missing, /Break-even use per DIEM/);
  assert.doesNotMatch(missing, /Buyback budget/);
  const noRates = text(calcResult(s, {...h, yields:null}, inputs));
  assert.match(noRates, /staking rates needed/);
  assert.doesNotMatch(noRates, /If cuts take effect|Break-even use|NaN|undefined/);
});

test('a missed cut stays visible but never enters projected costs', () => {
  const s = page(2e6, '2027-01-05'), h = holderSummary(s);
  near(scheduledRateFactor(h.outlook, 2e6, h.cutsFrom, 1), (30*2 + 28*1.5 + 307) / 730);
  assert.match(calcResult(s, h, CALC_DEFAULTS), /Missed cuts are excluded/);
  const allLate = page(2e6, '2027-03-06');
  const html = calcResult(allLate, holderSummary(allLate), CALC_DEFAULTS);
  assert.doesNotMatch(html, /If cuts take effect/);
  assert.match(html, /4\.68 VVV/);
});

test('the rate comparison never uses mixed-rate historical issuance for its baseline', () => {
  const s = page(1.8e6, '2027-01-05');
  const w = s.supply.windows[90];
  w.minted = (89 * 2e6 + 1.8e6) / 365;
  w.ratio = w.burned / w.minted;
  const panel = text(holderPanels(s)['holders-panel']);
  assert.match(panel, /Now 1\.8M 4\.5% 41\.7%/);
  assert.ok(w.ratio < 0.38);
  delete w.burned;
  assert.match(text(holderPanels(s)['holders-panel']), /Now 1\.8M 4\.5% —/);
});
