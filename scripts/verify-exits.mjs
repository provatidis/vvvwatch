import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { IMPL_SLOT, VVV } from '../lib/config.js';
import { DAY, utcMidnight } from '../lib/format.js';
import { dataFile, readJSON } from './files.mjs';
import { readLogRanges, stakingEvents } from './protocol.mjs';
import { addressWord, createRpc, hex } from './rpc.mjs';

const fields = ['stakedIn', 'exitsStarted', 'exitsFinalized'];
const topics = Object.keys(stakingEvents).filter(t => fields.includes(stakingEvents[t]));
const tokens = wei => Number(wei) / 1e18;
const close = (wei, n, label) => assert(Number.isFinite(n) && Math.abs(tokens(wei) - n) < 1e-7, label);

// StakingV2 permits one pending amount per address and withdraws it in full.
// Discard addresses at the end of the replay. Ignore withdrawals predating
// the first observed start for that address.
export function matchExits(events, splitBlock) {
  const pending = new Map(), current = new Map();
  let matched = 0n, prior = 0n, matchedCount = 0;
  let largestAddress = 0n, largestPrior = null;
  for (const {block, account, field, amount, date} of events) {
    if (field === 'exitsStarted') {
      assert(!pending.has(account), 'Overlapping cooldowns');
      const start = {block, amount, date, withdrawnOn: null};
      pending.set(account, start);
      if (block < splitBlock) {
        prior += amount;
        if (!largestPrior || amount > largestPrior.amount) largestPrior = start;
      } else {
        const sum = (current.get(account) ?? 0n) + amount;
        current.set(account, sum);
        if (sum > largestAddress) largestAddress = sum;
      }
    } else if (field === 'exitsFinalized' && pending.has(account)) {
      const start = pending.get(account);
      assert.equal(amount, start.amount, 'Withdrawal does not match pending principal');
      start.withdrawnOn = date;
      if (start.block < splitBlock) {
        matched += amount;
        matchedCount++;
      }
      pending.delete(account);
    }
  }
  return {addresses: current.size, largestAddress: tokens(largestAddress),
    priorStarted: tokens(prior), priorWithdrawn: tokens(matched), matchedCount,
    largestPriorRequest: largestPrior && {date:largestPrior.date, vvv:tokens(largestPrior.amount),
      withdrawnOn:largestPrior.withdrawnOn}};
}

export async function verifyExits(rpc, rows) {
  assert.equal(rows.length, 15, 'Need two complete weeks and an opening balance');
  assert.equal(BigInt(await rpc.call('eth_chainId', [])), 8453n);
  const events = [], days = [];
  for (const [i, row] of rows.entries()) {
    const tag = hex(row.toBlock);
    const [block, next, supply, slot] = await rpc.batch([
      {method:'eth_getBlockByNumber', params:[tag, false]},
      {method:'eth_getBlockByNumber', params:[hex(row.toBlock + 1), false]},
      {method:'eth_call', params:[{to:VVV.staking, data:'0x18160ddd'}, tag]},
      {method:'eth_getStorageAt', params:[VVV.staking, IMPL_SLOT, tag]}
    ]);
    const cutoff = (utcMidnight(row.date) + DAY) / 1000;
    assert.equal(block.hash, row.blockHash);
    assert.equal(block.hash, next.parentHash);
    assert(Number(BigInt(block.timestamp)) < cutoff && Number(BigInt(next.timestamp)) >= cutoff);
    assert.equal(slot.toLowerCase(), '0x' + addressWord(VVV.stakingImpl), 'Review staking implementation');
    assert.equal(BigInt(supply), BigInt(row.raw.staked));
    close(BigInt(supply), row.staked, 'Active stake differs from Base');
    if (!i) continue;
    const prev = rows[i - 1];
    assert.equal(utcMidnight(row.date) - utcMidnight(prev.date), DAY);
    assert.equal(row.fromBlock, prev.toBlock + 1);
    assert.equal(row.flowsVerified, true, 'Unverified day ' + row.date);
    const sums = {stakedIn:0n, exitsStarted:0n, exitsFinalized:0n};
    const logs = await readLogRanges(rpc, row, [{address:VVV.staking, topics:[topics]}]);
    const seen = new Set();
    let largest = 0n;
    for (const log of logs) {
      const block = Number(BigInt(log.blockNumber)), index = Number(BigInt(log.logIndex));
      const key = block + '/' + index;
      assert(!log.removed && block >= row.fromBlock && block <= row.toBlock && !seen.has(key), 'Invalid or duplicate log');
      seen.add(key);
      assert.equal(log.address.toLowerCase(), VVV.staking.toLowerCase());
      const [topic, account] = log.topics;
      assert(log.topics.length === 2 && topics.includes(topic) && /^0x0{24}[a-f0-9]{40}$/i.test(account));
      assert(/^0x[a-f0-9]{64}$/i.test(log.data));
      const field = stakingEvents[topic], amount = BigInt(log.data);
      sums[field] += amount;
      if (field === 'exitsStarted' && amount > largest) largest = amount;
      if (field !== 'stakedIn') events.push({block, index, field, amount, date:row.date, account:account.toLowerCase()});
    }
    assert.equal(sums.stakedIn - sums.exitsStarted, BigInt(supply) - BigInt(prev.raw.staked));
    for (const field of fields) close(sums[field], row[field], row.date + ' ' + field);
    if (row.largestExit != null) close(largest, row.largestExit, row.date + ' largest request');
    days.push({date:row.date, largestExit:tokens(largest), ...sums});
  }
  events.sort((a,b) => a.block - b.block || a.index - b.index);
  const total = field => tokens(days.slice(-7).reduce((sum, d) => sum + d[field], 0n));
  return {through:rows.at(-1).date, fromBlock:rows[1].fromBlock, toBlock:rows.at(-1).toBlock,
    stakedIn:total('stakedIn'), exitsStarted:total('exitsStarted'), exitsFinalized:total('exitsFinalized'),
    net:tokens(BigInt(rows.at(-1).raw.staked) - BigInt(rows[7].raw.staked)),
    exitShare:total('exitsStarted') / rows.at(-1).staked,
    ...matchExits(events, rows[8].fromBlock),
    largestRequests:days.slice(-7).map(({date, largestExit}) => ({date, largestExit}))};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const protocol = await readJSON(dataFile('protocol.json'));
  const day = process.argv[2] ?? protocol.lastDay;
  const end = protocol.days.findIndex(r => r.date === day);
  assert(end >= 14, 'Need 14 archived UTC days through ' + day + ' and an opening checkpoint');
  console.log(await verifyExits(createRpc(), protocol.days.slice(end - 14, end + 1)));
}
