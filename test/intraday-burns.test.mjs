import test from 'node:test';
import assert from 'node:assert/strict';
import { CHAIN, VVV, VENICE, ZERO, DEAD } from '../lib/config.js';
import { readFinalizedBurns } from '../lib/intraday-burns.js';

const hex = n => '0x' + BigInt(n).toString(16);
const hash = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
const word = a => '0x' + a.toLowerCase().slice(2).padStart(64, '0');
const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const tip = 400001, afterBlock = 1, ts = 1796000000;
const minutesAfter = (height, minutes) => () => (ts + height + 60 * minutes) * 1000;
const read = options => readFinalizedBurns({now:minutesAfter(tip, 20), ...options});

function makeLog(height, id, index, amount, sink = ZERO) {
  return {address:VVV.token, topics:[transfer, word(VENICE.buybackSafe), word(sink)], data:hash(amount),
    blockNumber:hex(height), blockHash:hash(height), transactionHash:hash(id), logIndex:hex(index), removed:false};
}
function fixture(logs = [], intercept = () => undefined) {
  const calls = [];
  async function fetcher(url, options) {
    const {method, params, id} = JSON.parse(options.body);
    calls.push({url, method, params});
    let result = intercept(method, params, url);
    if (result === undefined) {
      if (method === 'eth_chainId') result = hex(CHAIN.id);
      else if (method === 'eth_getBlockByNumber') {
        const height = params[0] === 'finalized' ? tip : Number(params[0]);
        result = {number:hex(height), hash:hash(height), timestamp:hex(ts + height)};
      } else if (method === 'eth_getLogs') {
        const f = params[0];
        assert.deepEqual(f.topics, [transfer, word(VENICE.buybackSafe), [word(ZERO), word(DEAD)]]);
        assert.equal(f.address.toLowerCase(), VVV.token.toLowerCase());
        result = logs.filter(l => Number(l.blockNumber) >= Number(f.fromBlock) && Number(l.blockNumber) <= Number(f.toBlock));
      } else if (method === 'eth_getTransactionReceipt') {
        const selected = logs.filter(l => l.transactionHash === params[0]);
        const {blockHash, blockNumber, transactionHash} = selected[0];
        result = {status:'0x1', blockHash, blockNumber, transactionHash, logs:selected};
      } else throw Error('Unexpected method ' + method);
    }
    return {ok:true, json:async () => ({jsonrpc:'2.0', id, result})};
  }
  return {calls, fetcher};
}

test('the exclusive daily cutoff and finalized head bound a contiguous, filtered scan', async () => {
  const dec = 22127n * 10n**18n;
  const logs = [makeLog(afterBlock, 100, 0, 9), makeLog(tip+1, 101, 0, 9),
    makeLog(45000, 102, 3, dec), makeLog(45000, 102, 4, 2n, DEAD), makeLog(tip, 103, 1, 1n), makeLog(tip, 104, 0, 0n)];
  const {calls,fetcher} = fixture(logs);
  assert.deepEqual(await read({afterBlock, fetcher}), {throughBlock:tip, events:[
    {tx:hash(102), block:45000, timestamp:ts+45000, amount:String(dec+2n)},
    {tx:hash(103), block:tip, timestamp:ts+tip, amount:'1'}]});
  const ranges = calls.filter(c => c.method === 'eth_getLogs').map(c => [Number(c.params[0].fromBlock),Number(c.params[0].toBlock)]).sort((a,b)=>a[0]-b[0]);
  let previous = afterBlock;
  for (const [from,to] of ranges) { assert.equal(from,previous+1); assert.ok(to-from+1 <= CHAIN.maxLogRange); previous=to; }
  assert.equal(previous,tip);
  assert.equal(calls.filter(c=>c.method==='eth_getTransactionReceipt').length,3);
});

test('tries a second provider and avoids scanning until a new block is finalized', async () => {
  const {calls,fetcher} = fixture([], (_method,_params,url) => {if (url.includes('publicnode')) throw Error('Rate limited');});
  assert.deepEqual(await read({afterBlock:tip,fetcher}),{throughBlock:tip,events:[]});
  assert.equal(new Set(calls.map(c=>c.url)).size,2);
  assert.ok(calls.every(c => c.method === 'eth_chainId' || (c.method === 'eth_getBlockByNumber' && c.params[0] === 'finalized')));
  await assert.rejects(read({afterBlock:tip+1,fetcher}));
});

test('a first provider whose finalized block is behind the snapshot hands the whole scan to the second', async () => {
  const log = makeLog(tip,105,0,5);
  const behind = {number:hex(afterBlock-1), hash:hash(afterBlock-1), timestamp:hex(ts)};
  const {calls,fetcher} = fixture([log], (method,_params,url) =>
    url.includes('publicnode') && method === 'eth_getBlockByNumber' ? behind : undefined);
  assert.deepEqual(await read({afterBlock,fetcher}),
    {throughBlock:tip,events:[{tx:hash(105),block:tip,timestamp:ts+tip,amount:'5'}]});
  assert.ok(calls.filter(c => c.method === 'eth_getLogs').every(c => !c.url.includes('publicnode')));
});

test('an old finalized block sends the scan to the second provider, and the most recent scan wins', async () => {
  // The first provider's head is at block 200,000. The burn and the second provider's head are later.
  const old = 200000, log = makeLog(tip-10,106,0,7);
  const burn = {throughBlock:tip,events:[{tx:hash(106),block:tip-10,timestamp:ts+tip-10,amount:'7'}]};
  const fixtureAt = (first, second = tip) => fixture([log], (method,params,url) => {
    if (method !== 'eth_getBlockByNumber' || params[0] !== 'finalized') return;
    const height = url.includes('publicnode') ? first : second;
    if (!height) throw Error('Unavailable');
    return {number:hex(height), hash:hash(height), timestamp:hex(ts+height)};
  });
  const hosts = calls => new Set(calls.map(c => c.url)).size;

  let run = fixtureAt(old);
  assert.deepEqual(await read({afterBlock,fetcher:run.fetcher,now:minutesAfter(old,61)}), burn);
  assert.equal(hosts(run.calls), 2);
  // At one hour the first provider still counts as current.
  run = fixtureAt(old);
  assert.deepEqual(await read({afterBlock,fetcher:run.fetcher,now:minutesAfter(old,60)}), {throughBlock:old,events:[]});
  assert.equal(hosts(run.calls), 1);
  // With no current provider, use the later scan. A failed or older backup cannot discard the first result.
  const late = minutesAfter(tip,120);
  assert.deepEqual(await read({afterBlock,fetcher:fixtureAt(old).fetcher,now:late}), burn);
  assert.deepEqual(await read({afterBlock,fetcher:fixtureAt(tip,old).fetcher,now:late}), burn);
  assert.deepEqual(await read({afterBlock,fetcher:fixtureAt(tip,null).fetcher,now:late}), burn);
});

test('rejects a wrong chain, unavailable range, removed log, failed receipt, or mismatched evidence', async () => {
  const log = makeLog(tip,123,1,77);
  const receipt = {status:'0x1',transactionHash:log.transactionHash,blockNumber:log.blockNumber,blockHash:log.blockHash,logs:[log]};
  const changes = [
    m => m === 'eth_chainId' ? '0x1' : undefined,
    m => {if (m === 'eth_getLogs') throw Error('Unavailable');},
    m => m === 'eth_getLogs' ? [{...log,removed:true}] : undefined,
    m => m === 'eth_getLogs' ? [{...log,blockNumber:hex(tip+1)}] : undefined,
    m => m === 'eth_getTransactionReceipt' ? {...receipt,status:'0x0'} : undefined,
    m => m === 'eth_getTransactionReceipt' ? {...receipt,blockHash:hash(999)} : undefined,
    m => m === 'eth_getTransactionReceipt' ? {...receipt,logs:[]} : undefined,
    m => m === 'eth_getTransactionReceipt' ? {...receipt,logs:[{...log,data:hash(78)}]} : undefined,
  ];
  for (const change of changes) await assert.rejects(read({afterBlock:tip-1,fetcher:fixture([log],change).fetcher}));
});

test('inconsistent snapshot blocks cannot trigger an unbounded log scan', async () => {
  const {calls, fetcher} = fixture([], method => method === 'eth_getBlockByNumber'
    ? {number:hex(afterBlock + 30 * CHAIN.maxLogRange + 1), hash:hash(tip), timestamp:hex(ts)} : undefined);
  await assert.rejects(read({afterBlock, fetcher}), /catch-up range/);
  assert.ok(calls.every(call => call.method !== 'eth_getLogs'));
});
