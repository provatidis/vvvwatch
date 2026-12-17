import assert from 'node:assert/strict';
import test from 'node:test';
import { dayOffset, makeSnapshot } from '../lib/metrics.js';
import { salesPanel } from '../lib/sections.js';

const end = '2026-12-16';
const now = new Date('2026-12-17T10:31:00Z');
const rows = Array.from({length: 40}, (_, i) => ({date: dayOffset(end, i - 39), fromBlock: i * 10 + 1, toBlock: i * 10 + 10,
  dailyMinted: 100, dailyBurned: 30, effective: 2_000_000, staked: 100_000, locked: 25_000}));
const protocol = {days: rows, lastDay: end, rules: {values: {}, changes: []}, policy: []};
// 100 a day, then 150 a day in the week before last and 300 a day in the last week.
const usd = i => i >= 33 ? 300 : i >= 26 ? 150 : 100;
const purchases = (from = 0, to = 40) => rows.slice(from, to).map((row, i) => ({date: row.date, pro: 1, proplus: 0, max: 0, credits: 2,
  unknown: 0, estimatedUsd: usd(from + i), burnUsdc: 5}));
const snapshot = days => makeSnapshot(protocol, {lastDay: end, buybacks: {asOf: end, cycles: []}, sales: {days}},
  {utilization: null, prices: null}, {now});

test('the 7-day pace annualizes the last seven complete days and compares them with the seven before', () => {
  const sales = snapshot(purchases()).sales;
  assert.deepEqual(sales.window7, {days: 7, start: '2026-12-10', end, estimatedUsd: 2100, priorEstimatedUsd: 1050,
    change: 1, annualizedUsd: 109500});
  // The 30-day figures beside it are computed as before.
  assert.equal(sales.window30.estimatedUsd, 16 * 100 + 7 * 150 + 7 * 300);
  assert.equal(sales.window30.annualizedUsd, 4750 * 365 / 30);
});

test('the 7-day pace needs seven complete days and its comparison needs fourteen', () => {
  assert.equal(snapshot(purchases(34)).sales.window7, null);
  const oneWeek = snapshot(purchases(33)).sales.window7;
  assert.deepEqual([oneWeek.estimatedUsd, oneWeek.priorEstimatedUsd, oneWeek.change], [2100, null, null]);
  const gap = purchases();
  gap[37].estimatedUsd = null;
  const missing = snapshot(gap).sales.window7;
  assert.deepEqual([missing.estimatedUsd, missing.change, missing.annualizedUsd], [null, null, null]);
});

test('the purchases panel shows the 7-day pace beside the 30-day pace', () => {
  const data = snapshot(purchases());
  const cells = html => [...html.matchAll(/<div class="datum"><span class="datum-label">([^<]+)<\/span><strong>([^<]+)<\/strong>(?:<span class="datum-note">([^<]+)<\/span>)?<\/div>/g)]
    .map(([, label, value, note]) => [label, value, note]).slice(0, 4);
  assert.deepEqual(cells(salesPanel(data)), [
    ['Estimated purchases', '$4.75K', 'Matched purchases at list prices'],
    ['Versus prior 30 days', '—', 'Comparable completed windows'],
    ['Annualized pace · 30 days', '$57.79K', '30-day estimate × 365 / 30'],
    ['Annualized pace · 7 days', '$109.5K', '7-day estimate × 365 / 7 · +100% versus prior 7 days']
  ]);
  const labels = sales => cells(salesPanel({...data, sales})).map(([label]) => label);
  const withoutWeek = ['Estimated purchases', 'Versus prior 30 days', 'Annualized pace · 30 days'];
  // A snapshot saved before this figure existed, a week without a total and a week ending on another day all leave it out.
  const {window7, ...older} = data.sales;
  assert.deepEqual(labels(older).slice(0, 3), withoutWeek);
  assert.ok(!labels(older).includes('Annualized pace · 7 days'));
  assert.ok(!labels({...data.sales, window7: {...window7, annualizedUsd: null}}).includes('Annualized pace · 7 days'));
  assert.ok(!labels({...data.sales, window7: {...window7, end: '2026-12-15'}}).includes('Annualized pace · 7 days'));
  // With one week of history there is no comparison to state.
  assert.match(salesPanel({...data, sales: {...data.sales, window7: {...window7, priorEstimatedUsd: null, change: null}}}),
    /<span class="datum-note">7-day estimate × 365 \/ 7<\/span>/);
});
