import test from 'node:test';
import assert from 'node:assert/strict';
import { MINDS, POLICY_LOG } from '../lib/config.js';
import { dayOffset, makeSnapshot } from '../lib/metrics.js';
import { ledgerWindow, rulesPanel } from '../lib/sections.js';

const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('the reported company figure is the latest one Venice’s founder published', () => {
  const end = '2026-12-16';
  const rows = Array.from({length: 31}, (_, i) => ({
    date: dayOffset(end, i - 30), fromBlock: i * 10 + 1, toBlock: i * 10 + 10,
    dailyMinted: 100, dailyBurned: 30, effective: 2_000_000, staked: 100_000, locked: 25_000,
    diemSupply: 10_000, diemStaked: 8_000, mintRate: 400, veniceVvv: 800, veniceSvvv: 500, veniceCooldown: 0,
    mintVenice: 0, exitsStarted: 0
  }));
  const {claim} = makeSnapshot({days: rows, lastDay: end, rules: {values: {}, changes: []}, policy: []},
    {lastDay: end, buybacks: {asOf: end, cycles: []}, sales: {days: []}}, {utilization: null, prices: null},
    {now: new Date('2026-12-17T10:30:00Z')}).sales;
  assert.equal(claim.date, '2026-11-24');
  assert.match(claim.label, /crossed \$200M in annualized revenue/);
  assert.match(claim.url, /^https:\/\/x\.com\/ErikVoorhees\/status\/\d+$/);
});

test('the policy events include the Series A token terms and the Minds launch, each with a source', () => {
  const funding = POLICY_LOG.find(event => event.kind === 'funding');
  assert.equal(funding.date, '2026-07-01');
  assert.match(funding.label, /1\.5M VVV grant and the right to buy 5M VVV from Venice within eight years\. Both are locked for one year, then unlock linearly over three years\./);
  const minds = POLICY_LOG.find(event => event.kind === 'minds');
  assert.equal(minds.date, MINDS.launched);
  assert.match(minds.label, /It says its 10% fee on creator markups buys and burns VVV/);
  for (const event of POLICY_LOG) assert.match(event.sourceUrl, /^https:\/\/(venice\.ai|x\.com)\//);
  const panel = text(rulesPanel({rules: {asOf: '2026-12-16', values: {}, changes: [], policy: POLICY_LOG}}));
  assert.ok(panel.indexOf('17 Nov 2026') < panel.indexOf('1 Jul 2026'), 'newest first');
});

test('the burn breakdown names Mind burns under other burns once Minds is live', () => {
  const windowed = end => ({lastDay: end, supply: {history: [], windows: {30: {start: dayOffset(end, -29), end, minted: 164384, burned: 61548,
    net: 102836, ratio: 0.3744, annualized: 0.0154,
    issuanceAttribution: {mintStakers: 155811, mintVenice: 8573, mintOther: 0},
    burnAttribution: {burnSales: 39316, burnMonthly: 22127, burnOther: 105}}}}});
  const live = ledgerWindow(windowed('2026-12-16'), 30);
  assert.match(text(live), /Other burns 105 0\.2% Other burns include VVV burned through Venice’s Mind contracts , live since 17 Nov 2026\./);
  assert.ok(live.includes(`href="https://basescan.org/address/${MINDS.factory}"`));
  assert.doesNotMatch(ledgerWindow(windowed('2026-11-16'), 30), /Mind contracts/);
  assert.match(ledgerWindow(windowed('2026-11-17'), 30), /Mind contracts/);
  const unsplit = windowed('2026-12-16');
  delete unsplit.supply.windows[30].burnAttribution;
  assert.doesNotMatch(ledgerWindow(unsplit, 30), /Mind contracts/);
});
