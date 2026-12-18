import assert from 'node:assert/strict';
import test from 'node:test';
import { planAlerts } from '../lib/alerts.js';
import { holderValue } from '../lib/holders.js';
import { dayOffset, makeSnapshot } from '../lib/metrics.js';
import { overviewFragments } from '../lib/overview.js';
import { purchaseGap } from '../lib/purchase-mix.js';
import { salesPanel } from '../lib/sections.js';

const end = '2026-12-17';
const purchase = (date, credits = 100) => ({
  date, pro:0, proplus:0, max:0, credits, estimatedUsd:credits * 100, burnUsdc:credits * 5,
  confirmedBurnEvents:credits, unpairedPoolBurns:0, unknown:0,
  raw:{recognizedUsdc:String(credits * 5070000), unknownUsdc:'0', salesVvv:String(credits), otherVvv:'0'}
});
const normal = () => Array.from({length:60}, (_,i) => purchase(dayOffset(end, i - 59)));
const rerouted = date => ({...purchase(date, 0), unknown:100, raw:{recognizedUsdc:'0', unknownUsdc:'507000000', salesVvv:'0', otherVvv:'100'}});
const outside = (date, amount) => ({...purchase(date, 0), raw:{
  recognizedUsdc:'0', unknownUsdc:'0', salesVvv:'0', otherVvv:String(amount), outsideVvv:String(amount)
}});
const check = s => s.checks.find(c => c.id === 'sales');

function snapshot(days) {
  const lastDay = days.at(-1).date;
  const now = new Date(dayOffset(lastDay, 1) + 'T08:00:00Z');
  const rows = days.map(({date}) => ({date, dailyMinted:100, dailyBurned:30, effective:2_000_000}));
  const prices = {vvv:{usd:25, asOf:now.toISOString()}};
  return makeSnapshot({days:rows, lastDay, rules:{}},
    {lastDay, sales:{days, reference:{asOf:lastDay, days}}, buybacks:{asOf:lastDay, cycles:[]}},
    {prices, circulating:{vvv:1_000_000, observedAt:now.toISOString()}}, {now});
}

test('more than 5% of spend or pool events triggers the guard, with no rounding at the boundary', () => {
  const row = {...purchase(end, 95), unpairedPoolBurns:5, raw:{recognizedUsdc:'95000000', unknownUsdc:'5000000', salesVvv:'95', otherVvv:'0'}};
  assert.equal(purchaseGap([row]), null);
  assert.match(purchaseGap([{...row, raw:{...row.raw, unknownUsdc:'5000001'}}]), /just over 5% of burn-wallet spending/);
  assert.match(purchaseGap([{...row, unpairedPoolBurns:6}]), /pool burns/);
  assert.equal(purchaseGap([{...purchase(end, 5826), unpairedPoolBurns:34}]), null);
  assert.equal(purchaseGap([purchase(end, 0)]), null);
  assert.match(purchaseGap([{...row, raw:{}}]), /incomplete/);
  assert.match(purchaseGap([{...row, unpairedPoolBurns:undefined}]), /incomplete/);
});

test('a silent wallet needs substantial burns elsewhere to distinguish a possible migration from a pause', () => {
  const days = normal();
  const baseline = planAlerts(null, snapshot(days));
  // The preceding seven days average 100 units. A tiny unrelated burn can be the entire day.
  for (const amount of [0, 1, 5]) {
    days[59] = outside(end, amount);
    assert.equal(check(snapshot(days)).state, 'alert');
  }
  days[59] = outside(end, 6);
  const s = snapshot(days);
  assert.equal(check(s).state, 'pending');
  assert.match(check(s).text, /100% of non-monthly VVV burns/);
  assert.equal(s.sales.window30.estimatedUsd, null);
  assert.equal(s.sales.window7.estimatedUsd, null);
  assert.equal(planAlerts(baseline, s).issues['check-sales-' + end], undefined);
  assert.match(salesPanel(s), /unidentified sources/);
});

test('the outside share excludes monthly burns and separates known pool transfers from unidentified sources', () => {
  const row = purchase(end, 95);
  Object.assign(row.raw, {otherVvv:'5', outsideVvv:'5', monthlyVvv:'5000'});
  const prior = normal().slice(0, 7).map(d => purchase(d.date, 40));
  assert.equal(purchaseGap([row], prior), null); // Exactly 5% of non-monthly burns.
  row.raw.otherVvv = '6';
  assert.equal(purchaseGap([row], prior), null); // One of the six units came from the pool.
  row.raw.outsideVvv = '6';
  assert.match(purchaseGap([row], prior), /unidentified/);
  delete row.raw.outsideVvv;
  assert.match(purchaseGap([row], prior), /unidentified/); // Conservative bound for older rows.
  row.raw.outsideVvv = '7';
  assert.match(purchaseGap([row], prior), /incomplete/);
});

for (const width of [7, 30]) {
  test(width + '-day unidentified burns use the preceding equal period, on both sides of the comparison', () => {
    const days = normal();
    const key = 'window' + width;
    // Keep the latest day clean. Current matched volume is low enough that
    // the share test passes, but the prior volume still sets a higher floor.
    for (let i=2; i<=4; i++) days[60-i] = outside(days[60-i].date, 0);
    const atLimit = 5 * width;
    days[58] = outside(days[58].date, atLimit);
    assert.ok(snapshot(days).sales[key].estimatedUsd > 0);
    days[58] = outside(days[58].date, atLimit + 1);
    const current = snapshot(days).sales[key];
    assert.match(current.coverageNote, new RegExp(width + ' days through'));
    assert.equal(current.estimatedUsd, null);
    assert.ok(current.priorEstimatedUsd > 0);
    for (let i=1; i<=width; i++) days.push(purchase(dayOffset(end, i)));
    const later = snapshot(days).sales[key];
    assert.equal(later.estimatedUsd, width * 10000);
    assert.equal(later.priorEstimatedUsd, null);
    assert.equal(later.change, null);
  });
}

test('one missed day stays disclosed when it is below the aggregate threshold and outside both weeks', () => {
  const days = normal();
  days[40] = rerouted(days[40].date);
  const s = snapshot(days);
  assert.equal(s.sales.window7.coverageNote, undefined);
  assert.equal(s.sales.window30.partialDays, 1);
  assert.equal(s.sales.window30.estimatedUsd, 290000);
  assert.match(check(s).text, /incomplete matching/);
  assert.match(overviewFragments(s).overview, /Partial coverage/);
  assert.match(salesPanel(s), /1 of the last 30 days/);
  assert.match(salesPanel(s), /Approximate comparison/);
  assert.doesNotMatch(salesPanel(s), /Compare with VeniceStats|Comparable completed windows/);
  for (let i=1; i<=30; i++) days.push(purchase(dayOffset(end, i)));
  const later = snapshot(days);
  assert.match(salesPanel(later), /1 of the preceding 30 days/);
  assert.doesNotMatch(overviewFragments(later).overview, /Partial coverage/);
});

test('a week within tolerance still labels the pace if one day had incomplete matching', () => {
  const days = normal();
  days[58] = outside(days[58].date, 6);
  const s = snapshot(days);
  assert.equal(s.sales.window7.partialDays, 1);
  assert.match(salesPanel(s), /versus prior 7 days · Partial coverage/);
});

test('a new route pauses estimates immediately, including the holder multiples and the reference comparison', () => {
  const days = normal();
  days[59] = rerouted(end);
  const s = snapshot(days);
  assert.equal(s.sources.sales.ok, true);
  assert.equal(check(s).state, 'pending');
  assert.match(check(s).text, /17 Dec 2026, 100% of burn-wallet spending/);
  for (const w of [s.sales.window7, s.sales.window30]) {
    assert.deepEqual([w.estimatedUsd, w.change, w.annualizedUsd], [null, null, null]);
    assert.ok(w.priorEstimatedUsd > 0);
  }
  assert.equal(s.sales.window30.programmaticBurnShare, null);
  const value = holderValue(s, Date.parse(s.generatedAt));
  assert.ok(value.mvAll > 0);
  assert.deepEqual([value.psAll, value.circulatingMultiple, value.salesShare], [null, null, null]);
  assert.match(overviewFragments(s).overview, /Purchase matching incomplete/);
  assert.match(salesPanel(s), /Purchase matching incomplete/);
  assert.doesNotMatch(salesPanel(s), /Show product mix|Compare with VeniceStats|Annualized pace|Comparable completed windows/);
  assert.equal(s.supply.windows[30].ratio, 0.3);
  assert.equal(s.sales.days.at(-1).raw.unknownUsdc, '507000000');
});

test('each comparison weighs its two windows independently and clears when the problem rolls out', () => {
  const days = normal();
  days[58] = rerouted(days[58].date);
  let s = snapshot(days);
  assert.equal(s.sales.window7.estimatedUsd, null);
  assert.equal(check(s).state, 'healthy'); // 1/30 of spend, below the monthly limit.
  days[57] = rerouted(days[57].date);
  s = snapshot(days);
  assert.equal(check(s).state, 'pending');
  assert.equal(s.sales.window30.estimatedUsd, null);
  for (let i=1; i<=30; i++) days.push(purchase(dayOffset(end, i)));
  s = snapshot(days);
  assert.equal(check(s).state, 'pending');
  assert.equal(s.sales.window30.estimatedUsd, 300000);
  assert.equal(s.sales.window30.priorEstimatedUsd, null);
  assert.match(salesPanel(s), /Prior period incomplete/);
  assert.equal(s.sales.window7.change, 0);
  assert.ok(holderValue(s, Date.parse(s.generatedAt)).psAll > 0);
  for (let i=31; i<=60; i++) days.push(purchase(dayOffset(end, i)));
  assert.equal(check(snapshot(days)).state, 'healthy');
});

test('persistent matching failures open a data issue while a genuine decline still raises a sales alert', () => {
  const days = normal();
  const baseline = planAlerts(null, snapshot(days));
  let journal = baseline;
  for (let i=1; i<=11; i++) {
    days.push(rerouted(dayOffset(end, i)));
    const s = snapshot(days);
    assert.equal(check(s).state, 'pending');
    journal = planAlerts(journal, s);
    assert.equal(Object.keys(journal.issues).some(k => k.startsWith('check-sales-')), false);
    assert.equal(Boolean(journal.issues['gap-grade-sales-2026-12-18']?.open), i >= 3);
  }
  const good = snapshot(days.map(d => purchase(d.date)));
  assert.equal(planAlerts(journal, good).issues['gap-grade-sales-2026-12-18'].open, false);
  const decline = snapshot(days.map(d => purchase(d.date, d.date > end ? 20 : 100)));
  assert.equal(check(decline).state, 'alert');
  assert.equal(planAlerts(baseline, decline).issues['check-sales-' + decline.lastDay].open, true);
});
