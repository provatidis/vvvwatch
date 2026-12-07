import assert from 'node:assert/strict';
import test from 'node:test';
import { POLL_INTERVAL, burnNotice, buybackCloseTime, buybackCutoff, createBurnWatch } from '../lib/intraday-view.js';

const burn = {tx:'0xcfbb86bc9aaf7834c550174e4dd9dd44c83dba0df192ae37238e74c3f4d24301',
  block:67353220, timestamp:1796661019, amount:'22127000000000000000000'};
const close = Date.parse('2026-12-07T00:00:00Z');

test('intraday notice links to the actual receipt and formats integer and fractional VVV exactly', () => {
  const notice = burnNotice([burn], false);
  assert.match(notice, /22,127 VVV burned/);
  assert.ok(notice.includes('https://basescan.org/tx/' + burn.tx));
  assert.match(notice, /7 Dec 2026 at 16:30:19 UTC/);
  assert.match(burnNotice([{...burn,amount:'1'}], false), /0\.000000000000000001 VVV/);
  assert.equal(burnNotice([], false), '');
  assert.equal(burnNotice([], true), '');
  assert.match(burnNotice([burn], true), /check is unavailable/);
});

test('a degraded daily ledger cannot skip blocks covered only by one collector', () => {
  assert.equal(buybackCutoff({buybacks:{endBlock:200}, evidence:{endBlock:180}}), 180);
  assert.equal(buybackCutoff({buybacks:{endBlock:150}, evidence:{endBlock:180}}), 150);
  assert.equal(buybackCutoff({evidence:{endBlock:180}}), 0);
});

test('a finalized burn survives a failed check and disappears when its daily cycle is available', async () => {
  let failing = false, reconciled = false, t = burn.timestamp * 1000;
  const screens = [], scans = [];
  const watch = createBurnWatch({
    afterBlock:burn.block - 3, closeTime:close, now:() => t, show:(events, failed) => screens.push([events.map(e => e.tx), failed]),
    read:async ({afterBlock}) => {
      scans.push(afterBlock);
      if (failing) throw Error('provider offline');
      return {events:[burn, burn], throughBlock:burn.block + 4};
    },
    refreshLedger:async () => ({lastDay:'2026-12-07', buybacks:{asOf:'2026-12-07', endBlock:burn.block + 10, cycles:reconciled ? [burn] : []}})
  });
  await watch.check();
  assert.deepEqual(screens.at(-1), [[burn.tx], false]);
  failing = true;
  t += 86_400_000;
  await watch.check();
  assert.deepEqual(screens.at(-1), [[burn.tx], true]);
  reconciled = true;
  t += 300_000;
  await watch.check();
  assert.deepEqual(screens.at(-1), [[], true]);
  assert.deepEqual(scans, [burn.block - 3, burn.block + 10, burn.block + 10]);
});

test('overlapping polls do one scan and a late response cannot reintroduce a recorded burn', async () => {
  let scanned = 0, release;
  const screens = [];
  const watch = createBurnWatch({afterBlock:100, closeTime:close, now:() => close, show:events => screens.push(events),
    read:() => { scanned++; return new Promise(resolve => { release = resolve; }); }});
  const inFlight = watch.check();
  await watch.check();
  assert.equal(scanned, 1);
  watch.acceptLedger({lastDay:'2026-12-06', buybacks:{asOf:'2026-12-06',endBlock:burn.block, cycles:[burn]}});
  release({throughBlock:burn.block, events:[burn]});
  await inFlight;
  assert.deepEqual(screens.at(-1), []);
});

test('the 72-hour limit follows the earlier completed UTC day and resumes with a fresh daily ledger', async () => {
  const ageLimit = 72 * 3_600_000;
  assert.equal(POLL_INTERVAL, 300_000);
  assert.equal(buybackCloseTime({lastDay:'2026-12-08',buybacks:{asOf:'2026-12-06'}}), close);
  assert.equal(buybackCloseTime({lastDay:'2026-12-06',buybacks:{asOf:'2026-12-08'}}), close);
  assert.equal(buybackCloseTime({lastDay:'2026-12-06'}), 0);
  let t = close + ageLimit, fresh = false;
  const scans = [], refreshes = [];
  const watch = createBurnWatch({afterBlock:100, closeTime:close, now:() => t, show:() => {},
    read:async ({afterBlock}) => {scans.push(afterBlock); return {throughBlock:afterBlock + 1, events:[]};},
    refreshLedger:async () => {
      refreshes.push(t);
      if (fresh) return {lastDay:'2026-12-09',buybacks:{asOf:'2026-12-09',endBlock:200,cycles:[]}};
    }});
  await watch.check();
  t++;
  await watch.check({refresh:false});
  await watch.check();
  await watch.check();
  assert.deepEqual(scans, [100]);
  assert.equal(refreshes.length, 1);
  fresh = true;
  t += POLL_INTERVAL;
  await watch.check();
  assert.deepEqual(scans, [100, 200]);
});
