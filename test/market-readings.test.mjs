import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY, readingAge } from '../lib/format.js';
import { holderSummary, marketReadings } from '../lib/holders.js';
import { overviewFragments } from '../lib/overview.js';
import { sectionFragments } from '../lib/sections.js';

const captured = Date.parse('2026-12-18T07:00:00Z');
const iso = offset => new Date(captured + offset).toISOString();
const later = captured + 25 * 3600_000;
const snapshot = () => ({
  lastDay:'2026-12-17', generatedAt:iso(0),
  prices:{vvv:{usd:25, asOf:iso(-120000)}, diem:{usd:2000, asOf:iso(-60000)}},
  supply:{staked:40e6, effective:80e6, circulating:{vvv:50e6, observedAt:iso(0)},
    windows:{30:{end:'2026-12-17', annualized:0.01}}},
  sales:{window30:{end:'2026-12-17', annualizedUsd:100e6}},
  rules:{values:{emissionRatePerYear:2e6, venicePct:0, venicePctLocked:0.2,
    diemCooldown:86400, curve:[{supply:40000, rate:400}]}},
  diem:{supply:37000, target:40000, annualCreditRatio:365/2000}
});
const panels = (s, now) => {
  const {overview} = overviewFragments(s, now);
  const parts = sectionFragments(s, now);
  const text = html => html.replace(/<[^>]+>/g, '');
  return {overview:text(overview), holders:text(parts['holders-panel']), diem:text(parts['diem-panel'])};
};

test('a late refresh changes quote age labels without changing the saved valuation or DIEM results', () => {
  const s = snapshot();
  const early = panels(s, captured), late = panels(s, later);
  const h = holderSummary(s, later);
  assert.deepEqual(h, holderSummary(s, captured));
  assert.equal(h.value.psAll, 20);
  assert.equal(h.value.circulatingMultiple, 12.5);
  assert.match(late.overview, /\$25\.00.*06:58 UTC · over 24h old.*\$2,000\.00.*06:59 UTC · over 24h old/);
  assert.match(late.holders, /Venice.*07:00 UTC · over 24h old/);
  assert.match(late.holders, /Buyback budget.*\$1,900/);
  assert.match(late.diem, /18\.3%.*06:59 UTC · over 24h old/);
  for (const key of Object.keys(early)) {
    assert.doesNotMatch(early[key], /over 24h old/);
    assert.equal(late[key].replaceAll(' · over 24h old', ''), early[key]);
  }
});

test('timestamps age independently, including cached quotes, with a strict 24-hour boundary', () => {
  const s = snapshot();
  s.prices.vvv.asOf = iso(-DAY);
  assert.equal(readingAge(s.prices.vvv.asOf, captured), '');
  const partial = panels(s, captured + 1);
  assert.match(partial.overview, /17 Dec 2026 07:00 UTC · over 24h old/);
  assert.doesNotMatch(partial.overview, /06:59 UTC · over/);
  assert.doesNotMatch(partial.diem, /over 24h old/);
  assert.doesNotMatch(partial.holders, /18 Dec 2026 07:00 UTC · over/);
  // A slow reader clock does not invalidate observations at capture.
  assert.deepEqual(marketReadings(s, captured - DAY), {pVVV:25, pDIEM:2000, circulating:50e6});
});

test('missing or invalid observations leave only their own dependent figures unavailable', () => {
  const s = snapshot();
  for (const invalid of [iso(-DAY-1), iso(300001), 'not-a-date', null]) {
    s.prices.vvv.asOf = invalid;
    s.supply.circulating.observedAt = invalid;
    const view = panels(s, later);
    assert.match(view.overview, /VVV price.*Quote unavailable/);
    assert.match(view.holders, /Current Venice reading unavailable/);
    assert.doesNotMatch(view.holders, /Break-even use|Buyback budget|NaN|undefined/);
    assert.match(view.holders, /\$2,000\.00 per DIEM/);
    assert.match(view.diem, /18\.3%/);
  }
  s.prices.vvv.asOf = iso(300000);
  s.prices.diem = null;
  assert.deepEqual(marketReadings(s, later), {pVVV:25, pDIEM:null, circulating:null});
  const view = panels(s, later);
  assert.match(view.holders, /20\.0×/);
  assert.match(view.holders, /Break-even use per DIEM/);
  assert.doesNotMatch(view.holders, /Buyback budget/);
  assert.doesNotMatch(view.diem, /18\.3%|recorded DIEM price/);
  s.generatedAt = 'invalid';
  assert.equal(marketReadings(s, captured).pVVV, null);
});
