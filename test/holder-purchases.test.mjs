import assert from 'node:assert/strict';
import test from 'node:test';
import { holderBurnCount } from '../lib/burn-cover.js';
import { holderValue, purchaseBurns } from '../lib/holders.js';
import { dayOffset, makeSnapshot } from '../lib/metrics.js';
import { holderPanels, salesPanel } from '../lib/sections.js';

const lastDay = '2026-12-20';
const now = new Date('2026-12-21T08:00:00Z');
const wei = v => String(BigInt(v) * 10n ** 18n);

// Synthetic history. The extra day lets us test a 90-day series ending one day early.
function snapshot(change = () => {}) {
  const days = Array.from({length:91}, (_, i) => ({
    date:dayOffset(lastDay, i - 90), fromBlock:i * 10 + 1, toBlock:i * 10 + 10, blockHash:'day-' + i,
    dailyMinted:20, dailyBurned:20, effective:730000, raw:{dailyBurned:wei(20)}
  }));
  const sales = days.map(({date, fromBlock, toBlock, blockHash}, i) => {
    const credits = i <= 60 ? 2 : 1, monthly = i === 1 ? 10 : 0;
    const paid = String(credits * 5070000);
    return {date, fromBlock, toBlock, blockHash, credits, pro:0, proplus:0, max:0,
      estimatedUsd:credits * 100, burnUsdc:credits * 5, confirmedBurnEvents:credits, unpairedPoolBurns:0, unknown:0,
      burnSales:20 - monthly, burnMonthly:monthly, burnOther:0,
      raw:{salesVvv:wei(20 - monthly), monthlyVvv:wei(monthly), otherVvv:'0', balanceChangeVvv:wei(20),
        openingUsdc:'0', incomingUsdc:paid, closingUsdc:'0', recognizedUsdc:paid, unknownUsdc:'0'}};
  });
  const block = days[1].fromBlock;
  const cycle = {tx:'0x' + 'ab'.repeat(32), date:days[1].date, block, blockHash:'burn', burnVerified:true,
    burnedVvv:10, raw:{burnedVvv:wei(10)}, valuation:{block, blockHash:'burn', priceUsd:15, usd:150}};
  const buybacks = {asOf:lastDay, cycles:[cycle]};
  change({sales, buybacks, cycle});
  return makeSnapshot({lastDay, days, rules:{}}, {lastDay, sales:{days:sales}, buybacks},
    {prices:{vvv:{usd:20, asOf:now.toISOString()}}}, {now});
}

test('only a complete 90-day period supports the holder burn share, including a burn on day one', () => {
  const short = snapshot(({sales}) => sales.splice(0, 2));
  assert.equal(short.sales.window90, null);
  assert.equal(holderValue(short).salesShare, null);
  const s = snapshot(({sales}) => sales.shift());
  const w = s.sales.window90;
  assert.deepEqual([w.days, w.start, w.end], [90, '2026-09-22', lastDay]);
  assert.deepEqual([w.estimatedUsd, w.burnUsdc, w.monthlyBurnUsd], [15000, 750, 150]);
  assert.deepEqual([w.programmaticBurnShare, w.totalBurnShare], [0.05, 0.06]);
  assert.equal(holderValue(s).salesShare, 0.06);
  assert.equal(s.sales.window30.totalBurnShare, 0.05);
  assert.equal(holderValue(s).psAll, 400); // $14.6M divided by the 30-day pace of $36,500.
  assert.deepEqual(snapshot().sales.window90, w); // Ignore the extra day before the period.
  delete s.sales.window90;
  assert.equal(holderValue(s).salesShare, null);
});

test('a stale buyback source leaves only the purchase-linked budget available', () => {
  const s = snapshot();
  s.sources.buybacks.ok = false;
  assert.equal(purchaseBurns(s).programmaticBurnShare, 0.05);
  assert.equal(holderValue(s).salesShare, null);
  s.sources.sales.ok = false;
  assert.equal(purchaseBurns(s), null);
});

test('the 90-day count includes both boundary dates and counts receipts even without prices', () => {
  const s = snapshot(({cycle}) => { cycle.valuation = null; });
  assert.equal(holderValue(s).salesShare, null);
  assert.equal(holderBurnCount(s), 1);
  assert.match(holderPanels(s)['holders-panel'], /90-day pace\. Includes 1 monthly burn\./);

  const first = s.buybacks.cycles[0];
  const days = s.sales.days;
  const last = days.at(-1);
  last.raw.monthlyVvv = wei(10);
  last.raw.salesVvv = wei(10);
  last.burnMonthly = last.burnSales = 10;
  const amounts = s.supply.windows[90].burnAttribution;
  amounts.burnMonthly += 10;
  amounts.burnSales -= 10;
  for (const [i, day, value] of [[1, days[0], 10], [2, last, 6], [3, last, 4]]) {
    s.buybacks.cycles.push({...first, tx:'0x' + String(i).repeat(64), date:day.date,
      block:day.fromBlock, burnedVvv:value, raw:{burnedVvv:wei(value)}});
  }
  assert.equal(holderBurnCount(s), 3); // The receipt immediately before the period is excluded.
  assert.match(holderPanels(s)['holders-panel'], /Includes 3 monthly burns\./);
});

test('show zero monthly burns only when the full 90 days reconcile', () => {
  const zero = snapshot(({sales, buybacks}) => {
    sales[1].burnSales = 20;
    sales[1].burnMonthly = 0;
    sales[1].raw.salesVvv = wei(20);
    sales[1].raw.monthlyVvv = '0';
    buybacks.cycles = [];
  });
  assert.equal(holderBurnCount(zero), 0);
  assert.match(holderPanels(zero)['holders-panel'], /Includes no monthly burns\./);
  const healthy = snapshot();
  for (const change of [
    s => { s.sales.days.splice(0, 2); },
    s => { s.sources.buybacks.ok = false; },
    s => { s.sources.sales.asOf = dayOffset(lastDay, -1); },
    s => { s.buybacks.asOf = dayOffset(lastDay, -1); },
    s => { s.buybacks.cycles = []; },
    s => { s.buybacks.cycles.push(s.buybacks.cycles[0]); },
    s => { s.buybacks.cycles[0].raw.burnedVvv = String(BigInt(wei(10)) - 1n); },
    s => { s.supply.windows[90].start = '2026-09-21'; },
    s => { s.supply.windows[90].burnAttribution = null; },
    s => { s.supply.windows[90].burned++; },
    s => { s.supply.windows[90].burnAttribution.burnMonthly++; s.supply.windows[90].burnAttribution.burnSales--; }
  ]) {
    const s = structuredClone(healthy);
    change(s);
    assert.equal(holderBurnCount(s), null, String(change));
    assert.doesNotMatch(holderPanels(s)['holders-panel'], /Includes (?:\d+|no) monthly burn/);
  }
});

test('the 90-day ratio requires aligned dates, exact burn evidence and verified burn-time prices', () => {
  for (const change of [
    ({sales}) => sales.pop(),
    ({sales}) => { sales[1].blockHash = 'wrong'; },
    ({buybacks}) => { buybacks.asOf = dayOffset(lastDay, -1); },
    ({buybacks}) => { buybacks.cycles = []; },
    ({cycle}) => { cycle.raw.burnedVvv = String(BigInt(wei(10)) - 1n); },
    ({cycle}) => { cycle.burnedVvv = 20; cycle.valuation.usd = 300; },
    ({cycle}) => { cycle.valuation = null; },
    ({cycle}) => { cycle.valuation.block++; }
  ]) {
    const s = snapshot(change);
    assert.equal(s.sales.window90?.totalBurnShare ?? null, null, String(change));
    assert.equal(holderValue(s).salesShare, null, String(change));
  }
});

test('a material matching gap early in the 90 days leaves 30-day estimates and multiples intact', () => {
  const s = snapshot(({sales}) => {
    sales[1].unknown = 10;
    sales[1].raw.unknownUsdc = '50700000';
    sales[1].raw.incomingUsdc = '60840000';
  });
  assert.equal(s.sales.window90.totalBurnShare, null);
  assert.equal(holderValue(s).salesShare, null);
  assert.equal(s.sales.window30.estimatedUsd, 3000);
  assert.equal(holderValue(s).psAll, 400);
});

test('holder and purchase panels explain the cutoff and show the same auditable 90-day share', () => {
  const panels = s => [holderPanels(s)['holders-panel'], salesPanel(s)];
  const short = snapshot(({sales}) => sales.splice(0, 3));
  for (const html of panels(short)) assert.match(html, /88 of 90 purchase days recorded/);

  const s = snapshot();
  const [worth, sales] = panels(s);
  assert.match(worth, /Burns as share of estimated purchases<\/span><strong>6%/);
  assert.match(worth, /last 30 days’ pace/);
  assert.match(sales, /\$15K in estimated purchases from 22 Sept? 2026 through 20 Dec 2026 UTC/);
  assert.match(sales, /5%.*\$750 allocated to burns.*6%.*\$150 in monthly burns/);
  s.supply.windows[90].start = '2026-09-21';
  assert.equal(holderValue(s).salesShare, null);
});

test('only the displayed 90-day dollar amounts are rounded', () => {
  const s = snapshot();
  const w = s.sales.window90;
  w.estimatedUsd = 38192832;
  w.burnUsdc = 2215184;
  w.monthlyBurnUsd = 1414499.049;
  w.programmaticBurnShare = w.burnUsdc / w.estimatedUsd;
  w.totalBurnShare = (w.burnUsdc + w.monthlyBurnUsd) / w.estimatedUsd;
  const original = structuredClone(w);
  const panel = salesPanel(s);
  assert.match(panel, /\$38\.19M in estimated purchases/);
  assert.match(panel, /\$2\.22M allocated to burns/);
  assert.match(panel, /Adds \$1\.41M in monthly burns/);
  assert.equal(holderValue(s).salesShare, original.totalBurnShare);
  assert.deepEqual(w, original);
});

test('one unmatched day outside 30 days still discloses partial 90-day coverage', () => {
  const s = snapshot(({sales}) => {
    sales[1].unknown = 1;
    sales[1].raw.unknownUsdc = '5070000';
    sales[1].raw.incomingUsdc = '15210000';
  });
  assert.equal(s.sales.window90.partialDays, 1);
  assert.equal(s.sales.window30.partialDays, undefined);
  assert.equal(holderValue(s).salesShare, 0.06);
  assert.match(holderPanels(s)['holders-panel'], /Partial purchase coverage · 90 days/);
  assert.match(salesPanel(s), /Partial coverage\. Only matched purchases count/);
});
