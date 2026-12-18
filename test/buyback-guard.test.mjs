import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { planAlerts } from '../lib/alerts.js';
import { buybackCloseTime, buybackCutoff } from '../lib/intraday-view.js';
import { makeSnapshot } from '../lib/metrics.js';
import { refreshDue } from '../lib/schedule.js';
import { collectBuybacks, reconcileMonthlyBurns } from '../scripts/buybacks.mjs';

const prior = {asOf:'2026-12-06', endBlock:100, cycles:[]};
const burn = {date:'2026-12-07', block:105, tx:'0x'+'ab'.repeat(32), burnVerified:true,
  raw:{burnedVvv:'22127000000000000000000'}, burnedVvv:22127, verified:false, valuation:null};
const days = [
  {date:burn.date, fromBlock:101, toBlock:110, raw:{monthlyVvv:burn.raw.burnedVvv}},
  {date:'2026-12-08', fromBlock:111, toBlock:120, raw:{monthlyVvv:'0'}}
];
const lastDay = days.at(-1).date;

test('a valid empty Safe response cannot advance past the archived 7 Dec burn', async t => {
  // Keep the mock response out of any local transfer cache.
  const cache = process.env.BUYBACK_CACHE;
  delete process.env.BUYBACK_CACHE;
  if (cache !== undefined) t.after(() => { process.env.BUYBACK_CACHE = cache; });
  const {sales, buybacks} = JSON.parse(await readFile(new URL('../data/burns.json', import.meta.url)));
  const row = date => sales.days.find(d => d.date === date);
  const existing = {asOf:prior.asOf, endBlock:row(prior.asOf).toBlock,
    cycles:buybacks.cycles.filter(c => c.date <= prior.asOf)};
  const before = structuredClone(existing);
  const service = t.mock.method(globalThis, 'fetch', async () => Response.json({count:0, results:[]}));
  await assert.rejects(collectBuybacks({}, lastDay, row(lastDay).toBlock, existing, sales.days),
    /Buyback receipts disagree with Base burns on 2026-12-07/);
  assert.equal(service.mock.calls[0].arguments[0].searchParams.get('execution_date__gte'), '2026-12-07T00:00:00Z');
  assert.deepEqual(existing, before);
});

test('every day since the buyback cutoff requires the exact total of verified receipts', () => {
  const check = (cycles, rows = days) => reconcileMonthlyBurns(rows, cycles, prior.asOf, lastDay);
  assert.throws(() => check([]), /disagree.*2026-12-07/);
  assert.throws(() => check([], days.slice(1)), /Missing daily/);
  assert.throws(() => check([{...burn, burnVerified:false}]), /Invalid buyback/);
  assert.throws(() => check([{...burn, block:111}]), /Invalid buyback/);
  assert.throws(() => check([burn, burn]), /Invalid buyback/);
  const extra = {...burn, tx:'0x'+'cd'.repeat(32), raw:{burnedVvv:'1'}};
  assert.throws(() => check([burn, extra]), /disagree.*2026-12-07/);
  assert.throws(() => check([burn, {...extra, date:lastDay, block:111}]), /disagree.*2026-12-08/);
  const remainder = {...burn, raw:{burnedVvv:String(BigInt(burn.raw.burnedVvv) - 1n)}};
  assert.doesNotThrow(() => check([remainder, extra]));
  assert.doesNotThrow(() => check([burn])); // Spend and valuation can still be pending.
});

test('a late Safe index keeps intraday and alert coverage until the next successful retry', () => {
  const now = new Date('2026-12-09T05:41:00Z');
  const protocol = {lastDay, days, rules:{changes:[]}};
  const snapshot = (buybacks, failures = []) => makeSnapshot(protocol,
    {lastDay, sales:{days}, buybacks}, {wallets:{asOf:lastDay}}, {now, failures});
  const seed = planAlerts(null, {lastDay:prior.asOf, checks:[], rules:{}, buybacks:prior,
    sources:{buybacks:{asOf:prior.asOf,ok:true}}});
  const lag = snapshot(prior, ['buybacks']);
  assert.equal(lag.sources.sales.ok, true);
  assert.equal(lag.checks.find(c => c.id === 'monthly').state, 'stale');
  assert.equal(buybackCutoff(lag), prior.endBlock);
  assert.equal(buybackCloseTime(lag), Date.parse(burn.date));
  assert.equal(refreshDue(lag, +now).run, true);
  const waiting = planAlerts(seed, lag);
  assert.equal(waiting.cursors.monthly, prior.asOf);
  assert.equal(waiting.issues['burn-' + burn.tx], undefined);

  const recovered = snapshot({asOf:lastDay, endBlock:120, cycles:[burn]});
  assert.equal(buybackCutoff(recovered), 120);
  assert.equal(refreshDue(recovered, +now).run, false);
  const posted = planAlerts(waiting, recovered);
  assert.equal(posted.cursors.monthly, lastDay);
  assert.equal(posted.issues['burn-' + burn.tx].once, true);
  assert.deepEqual(planAlerts(posted, recovered).issues, posted.issues);
});
