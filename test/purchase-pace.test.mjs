import assert from 'node:assert/strict';
import test from 'node:test';
import { dayOffset, makeSnapshot } from '../lib/metrics.js';
import { creditOfferNote, creditOffers } from '../lib/purchase-mix.js';
import { salesPanel } from '../lib/sections.js';

const end = '2026-12-16';
const now = new Date('2026-12-17T10:31:00Z');
const rows = Array.from({length: 40}, (_, i) => ({date: dayOffset(end, i - 39), fromBlock: i * 10 + 1, toBlock: i * 10 + 10,
  dailyMinted: 100, dailyBurned: 30, effective: 2_000_000, staked: 100_000, locked: 25_000}));
const protocol = {days: rows, lastDay: end, rules: {values: {}, changes: []}, policy: []};
// 100 a day, then 150 a day in the week before last and 300 a day in the last week.
const usd = i => i >= 33 ? 300 : i >= 26 ? 150 : 100;
const purchases = (from = 0, to = 40) => rows.slice(from, to).map((row, i) => ({date: row.date, pro: 1, proplus: 0, max: 0, credits: 2,
  confirmedBurnEvents: 3, unpairedPoolBurns: 0, raw: {recognizedUsdc: '12155000', unknownUsdc: '0', salesVvv: '100', otherVvv: '0'},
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

test('promotion notes show each credit offer and its maximum throughout both compared periods', () => {
  const panel = snapshot(purchases());
  const html = salesPanel(panel);
  assert.match(html, /2131136919186870561">up to 50% on 10 Dec 2026<\/a> and .*2133211720693019053">up to 25% on 16 Dec 2026<\/a>/);
  assert.doesNotMatch(html, /2131476636151517640/);
  assert.match(html, /burns do not reveal what buyers paid/);
  assert.match(html, /\$109\.5K/); // no speculative discount applied
  const on = day => {
    const days = panel.sales.days.map((row,i) => ({...row, date:dayOffset(day,i-39)}));
    return salesPanel({sales:{days, window30:{start:dayOffset(day,-29),end:day,estimatedUsd:4750}}});
  };
  assert.doesNotMatch(on('2026-12-09'), /credit discounts/);
  for (const day of ['2026-12-10', '2026-12-11', '2026-12-15']) {
    assert.match(on(day), /up to 50% on 10 Dec 2026/);
    assert.doesNotMatch(on(day), /up to 25%|2131476636151517640/);
  }
  // The offers enter the earlier period on 9 and 15 January and leave it 30 days later.
  for (const day of ['2027-01-08', '2027-01-09', '2027-01-14', '2027-01-15', '2027-02-07']) {
    assert.match(on(day), /up to 50% on 10 Dec 2026<\/a> and .*up to 25% on 16 Dec 2026/);
  }
  assert.doesNotMatch(on('2027-02-08'), /up to 50%/);
  assert.match(on('2027-02-13'), /up to 25% on 16 Dec 2026/);
  assert.doesNotMatch(on('2027-02-14'), /credit discounts/);
  // Whenever the check mentions a discount, the panel links the announcement.
  for (let day = '2026-12-01'; day <= '2027-02-20'; day = dayOffset(day, 1)) {
    const w = {start:dayOffset(day,-29), end:day}, {recent, prior} = creditOffers(w);
    assert.equal(Boolean(creditOfferNote(w)), /credit discounts/.test(on(day)), day);
    for (const offer of [...prior, ...recent]) assert.ok(on(day).includes(offer.url), day);
  }
});

test('the weekly split needs two aligned weeks of reconciled product values', () => {
  const days = purchases().map((row, i) => {
    const pro = i < 33 ? 4 : 3, credits = i < 33 ? 2 : 3;
    return {...row, pro, credits, estimatedUsd:18 * pro + 100 * credits};
  });
  const result = () => salesPanel(snapshot(days));
  assert.match(result(), /Credits \+50% · Subscriptions −25%/);
  days.at(-14).credits = 1;
  assert.doesNotMatch(result(), /Credits \+50%|Subscriptions −25%/);
  days.at(-14).credits = 2;
  days.at(-1).pro = null;
  assert.doesNotMatch(result(), /Credits \+50%|Subscriptions −25%/);
  assert.doesNotMatch(salesPanel(snapshot(days.slice(-7))), /Subscriptions −25%/);
});

test('the purchase check separates 30-day changes in credits and subscriptions without changing its grade', () => {
  // Credits go from 2 to 3 packs a day and Pro from 4 to 3 subscriptions a day.
  const build = (last, edit = () => {}) => {
    const days = Array.from({length: 60}, (_, i) => {
      const pro = i < 30 ? 4 : 3, credits = i < 30 ? 2 : 3;
      return {...purchases()[0], date: dayOffset(last, i - 59), pro, credits, estimatedUsd: 18 * pro + 100 * credits};
    });
    edit(days);
    const series = days.map((day, i) => ({...rows[0], date: day.date, fromBlock: i * 10 + 1, toBlock: i * 10 + 10}));
    return makeSnapshot({...protocol, days: series, lastDay: last}, {lastDay: last, buybacks: {asOf: last, cycles: []}, sales: {days}},
      {utilization: null, prices: null}, {now: new Date(dayOffset(last, 1) + 'T10:31:00Z')}).checks.find(check => check.id === 'sales');
  };
  const total = 'Estimated purchase value rose 30.1% versus the preceding 30 days.';
  const split = ' Credit value rose 50.0% and subscription value fell 25.0%.';
  assert.deepEqual([build('2026-12-09').text, build('2026-12-09').state], [total + split, 'healthy']);
  assert.equal(build('2026-12-21').text, total + split +
    ' Venice advertised credit discounts in the last 30 days. The estimate uses list prices, so it does not reflect them.');
  assert.equal(build('2026-12-21').state, 'healthy');
  // One day whose total disagrees with its product counts removes the split and keeps the comparison.
  const mismatch = build('2026-12-09', days => { days[0].estimatedUsd += 1; });
  assert.match(mismatch.text, /^Estimated purchase value rose 30\.\d% versus the preceding 30 days\.$/);
  assert.equal(mismatch.state, 'healthy');
});

test('the discount note names the compared period in which an offer was advertised', () => {
  const on = end => creditOfferNote({start: dayOffset(end, -29), end});
  assert.equal(on('2026-12-09'), '');
  for (const day of ['2026-12-10', '2027-01-08']) assert.match(on(day), /discounts in the last 30 days\./);
  // The first offer moves into the earlier period on 9 January. The second follows on 15 January.
  for (const day of ['2027-01-09', '2027-01-14']) assert.match(on(day), /discounts in both periods\./);
  for (const day of ['2027-01-15', '2027-02-13']) assert.match(on(day), /discounts in the preceding 30 days\./);
  assert.equal(on('2027-02-14'), '');
  assert.equal(creditOfferNote(null), '');
});
