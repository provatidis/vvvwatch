import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { burnCounts, burnTimingNote } from '../lib/burn-cover.js';
import { holderSummary } from '../lib/holders.js';
import { dayOffset, makeSnapshot } from '../lib/metrics.js';
import { overviewFragments } from '../lib/overview.js';
import { holderPanels } from '../lib/sections.js';

const archive = async name => JSON.parse(await readFile(new URL('../data/' + name + '.json', import.meta.url)));
const [protocol, burns] = await Promise.all(['protocol', 'burns'].map(archive));

function replay(lastDay) {
  const days = protocol.days.filter(day => day.date <= lastDay).slice(-90);
  const rules = {asOf:lastDay, values:days.at(-1).parameters};
  const buybacks = {...burns.buybacks, asOf:lastDay, endBlock:days.at(-1).toBlock};
  const now = new Date(dayOffset(lastDay, 1) + 'T08:00:00Z');
  return makeSnapshot({lastDay, days, rules}, {lastDay, sales:burns.sales, buybacks}, {}, {now});
}

test('the 9 Nov burn leaves the latest 30 days two days after the 7 Dec burn enters', () => {
  for (const [end, cover, current, prior] of [
    ['2026-12-06', '33.4', 1, 0],
    ['2026-12-07', '47.0', 2, 0],
    ['2026-12-09', '35.3', 1, 1]
  ]) {
    const snapshot = replay(end);
    assert.equal((100 * snapshot.supply.windows[30].ratio).toFixed(1), cover);
    assert.deepEqual(burnCounts(snapshot), {current, prior});
  }
  const hero = overviewFragments(replay('2026-12-07'));
  assert.match(hero['cover-drivers'], /two monthly burns in the last 30 days and none in the preceding 30/);
  assert.doesNotMatch(holderPanels(replay('2026-12-07'))['holders-panel'], /2 monthly burns in 30 days/);
  assert.equal(burnTimingNote(replay('2026-12-09')), 'Each 30-day period included one monthly buyback burn.');
});

test('the 90-day holder scenario stays separate from the observed 30-day buyback swing', () => {
  for (const [end, rate30, rate90, net] of [
    ['2026-12-06', '0.82', '0.67', '1.79'],
    ['2026-12-07', '1.16', '0.70', '1.76'],
    ['2026-12-09', '0.87', '0.71', '1.75']
  ]) {
    const s = replay(end), h = holderSummary(s);
    assert.equal((s.supply.windows[30].burned * 36500 / 30 / s.supply.effective).toFixed(2), rate30);
    assert.equal((100 * h.value.burnRate).toFixed(2), rate90);
    assert.equal((100 * h.g).toFixed(2), net);
    assert.equal(h.value.salesShare, null);
    assert.notEqual(h.g, s.supply.windows[90].annualized);
  }
});

test('zero monthly burns requires verified zero totals throughout the period', () => {
  const s = structuredClone(replay('2026-12-09'));
  const recent = s.supply.windows[30];
  for (const window of [recent, recent.previous]) {
    // Keep the burn total fixed but move these tokens outside the buyback Safe.
    const day = s.sales.days.find(d => d.date >= window.start && d.date <= window.end && d.burnMonthly);
    day.raw.otherVvv = String(BigInt(day.raw.otherVvv) + BigInt(day.raw.monthlyVvv));
    day.raw.monthlyVvv = '0';
    day.burnOther += day.burnMonthly;
    day.burnMonthly = 0;
    window.burnAttribution.burnOther += window.burnAttribution.burnMonthly;
    window.burnAttribution.burnMonthly = 0;
    s.buybacks.cycles = s.buybacks.cycles.filter(c => c.date !== day.date);
    if (window === recent) assert.match(burnTimingNote(s), /no monthly burns in the last 30 days and one in the preceding 30/);
  }
  assert.equal(burnTimingNote(s), 'Neither 30-day period included a monthly buyback burn.');
});

test('count distinct receipts on one day even if their prices and spending are unavailable', () => {
  const s = structuredClone(replay('2026-12-09'));
  const burn = s.buybacks.cycles.at(-1);
  burn.valuation = null;
  burn.verified = false;
  burn.raw.burnedVvv = String(BigInt(burn.raw.burnedVvv) - 1n);
  assert.equal(burnCounts(s), null);
  const extra = {...burn, tx:'0x' + 'ab'.repeat(32), raw:{burnedVvv:'1'}};
  s.buybacks.cycles.push(extra);
  assert.deepEqual(burnCounts(s), {current:2, prior:1});
  extra.tx = burn.tx.toUpperCase();
  assert.equal(burnCounts(s), null);
});

test('omit timing when either period lacks complete matching evidence', () => {
  const healthy = replay('2026-12-09');
  for (const change of [
    s => { s.sources.buybacks.ok = false; },
    s => { s.buybacks.asOf = '2026-12-08'; },
    s => { s.sales.days.pop(); },
    s => { s.buybacks.cycles.pop(); },
    s => { s.buybacks.cycles.at(-2).burnVerified = false; },
    s => { s.buybacks.cycles.at(-1).block = 1; },
    s => { s.supply.windows[30].previous.end = '2026-11-08'; },
    s => { s.supply.windows[30].burnAttribution = null; },
    s => { s.supply.windows[30].previous.burned++; }
  ]) {
    const s = structuredClone(healthy);
    change(s);
    assert.equal(burnCounts(s), null);
    assert.equal(burnTimingNote(s), '');
  }
});
