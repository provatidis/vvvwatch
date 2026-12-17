import assert from 'node:assert/strict';
import test from 'node:test';
import { VENICE, VVV } from '../lib/config.js';
import { dayOffset } from '../lib/metrics.js';
import { decodeAggregate3Calls, encodeAggregate3Results } from '../lib/multicall.js';
import { word } from '../scripts/rpc.mjs';
import { readVestingHistory, streamChanges, streamDirectory } from '../scripts/vesting-history.mjs';

const unit = 10n ** 18n;
const balance = (unlocked, withdrawn) => ({unlocked: BigInt(unlocked) * unit, withdrawn: BigInt(withdrawn) * unit});

test('withdrawals can draw on earlier vesting and new streams enter at zero', () => {
  const before = new Map([['existing', balance(100,25)]]);
  const after = new Map([['existing', balance(110,105)], ['new', balance(15,7)]]);
  assert.deepEqual(streamChanges(before,after), {unlocked:25, withdrawn:87});
});

test('a missing or decreasing individual stream invalidates the window even if the total rises', () => {
  const before = new Map([['old',balance(10,5)]]);
  for (const closing of [new Map(), new Map([['old',balance(9,5)],['new',balance(20,10)]]),
    new Map([['old',balance(11,4)]])]) assert.throws(() => streamChanges(before,closing));
});

test('replay checks the token and uses the stream counter at each canonical boundary', async () => {
  const address = '0x4cb16d4153123a74bc724d161050959754f378d8';
  const streams = {[address]:[1,2]};
  const days = Array.from({length:91}, (_, i) => ({
    date:dayOffset('2026-01-01',i), toBlock:i+100, blockHash:'0x'+word(i+100)
  }));
  let asset = VVV.token;
  const rpc = {async call(method, [{data}, block]) {
    assert.equal(method, 'eth_call');
    assert.equal(block.requireCanonical, true);
    const offset = [0,60,90].find(i => days[i].blockHash === block.blockHash);
    assert.notEqual(offset, undefined);
    const results = decodeAggregate3Calls(data).map(call => {
      assert.equal(call.to, address);
      const selector = call.data.slice(0,10);
      if (selector === '0x1e99d569') return offset === 90 ? 3n : 2n;
      const stream = Number(BigInt('0x'+call.data.slice(10)));
      assert(stream === 1 || (offset === 90 && stream === 2));
      if (selector === '0xb971302a') return 1n; // Other sender.
      if (selector === '0xeac8f5b8') return BigInt(asset);
      if (selector === '0x4869e12d') return BigInt(offset+10) * unit;
      assert.equal(selector, '0xd511609f');
      return BigInt(offset) * unit;
    });
    return encodeAggregate3Results(results.map(n => ({success:true,data:'0x'+word(n)})));
  }};
  const history = await readVestingHistory(rpc,{days},streams);
  assert.equal(history.streamCount, 2);
  assert.equal(history.controlStreamCount, 0);
  assert.deepEqual(history.controlExpiries, []);
  assert.deepEqual(history.windows[30], {start:days[61].date,end:days[90].date,startBlock:160,endBlock:190,unlocked:130,withdrawn:120});
  assert.equal(history.windows[90].unlocked, 190);
  asset = '0x0000000000000000000000000000000000000001';
  await assert.rejects(readVestingHistory(rpc,{days},streams), /Invalid VVV/);
});

const linear = '0x4cb16d4153123a74bc724d161050959754f378d8', tranched = '0xb5d78dd3276325f5faf3106cc4acc56e28e0fe3b';
test('only active, uncanceled control Safe streams contribute to end dates at the canonical close', async t => {
  const close = {date:'2026-12-16', blockHash:'0x'+word(123), toBlock:123};
  const cutoff = Date.parse('2026-12-17T00:00:00Z') / 1000;
  const end = Date.parse('2027-01-27T19:33:00Z') / 1000;
  const schedule = [
    [cutoff-1, end+86400, 0], [cutoff-1, end, 0], [cutoff-1, end-60, 0],
    [cutoff-1, end, 1], [cutoff, end, 0], [cutoff-2, cutoff-1, 0], [cutoff-1, end, 0]
  ];
  const streams = {[linear]:schedule.map((_,i) => i+1)};
  const seen = new Set();
  const rpc = {async call(method, [{data}, block]) {
    assert.equal(method, 'eth_call');
    assert.deepEqual(block, {blockHash:close.blockHash,requireCanonical:true});
    const results = decodeAggregate3Calls(data).map(call => {
      const selector = call.data.slice(0,10);
      if (selector === '0x1e99d569') return schedule.length+1;
      const id = Number(BigInt('0x'+call.data.slice(10)));
      if (selector === '0xeac8f5b8') return VVV.token;
      if (selector === '0x4869e12d' || selector === '0xd511609f') return 0;
      if (selector === '0xb971302a') return id === 7 ? 1 : VENICE.controlSafe;
      seen.add(id);
      return schedule[id-1][['0xbc2be1be','0x9067b677','0xf590c176'].indexOf(selector)];
    });
    return encodeAggregate3Results(results.map(n => ({success:true,data:'0x'+word(n)})));
  }};
  const read = () => readVestingHistory(rpc, {days:[close]}, streams);
  const h = await read();
  assert.equal(h.controlStreamCount, 6); // Includes ended, pending and canceled streams.
  assert.deepEqual(h.controlExpiries, [
    {date:'2027-01-27', streamCount:2, lastEndUtc:'2027-01-27T19:33:00.000Z'},
    {date:'2027-01-28', streamCount:1, lastEndUtc:'2027-01-28T19:33:00.000Z'}
  ]);
  assert.equal(seen.has(7),false);
  // A malformed optional response cannot partially certify dates or discard balances.
  const warning = t.mock.method(console,'warn',() => {});
  for (const bad of [[end,end,0], [cutoff-1,end,2], [cutoff-1,2**40,0]]) {
    schedule[1] = bad;
    const fallback = await read();
    assert.equal(fallback.controlExpiries,null);
    assert.equal(fallback.controlStreamCount,undefined);
    assert.equal(fallback.streamCount,7);
    assert.deepEqual(fallback.windows,h.windows);
  }
  assert.equal(warning.mock.callCount(),3);
});

const entry = (address, id) => ({streamId: address + '-8453-' + id, contractAddress: address});
// 206 streams over two pages, as VeniceStats served them on 17 December 2026.
const listed = [...Array.from({length: 37}, (_, i) => entry(linear, 90568 + i)), ...Array.from({length: 169}, (_, i) => entry(tranched, 385 + i))];
function directory(streams = listed, change = (page, body) => body) {
  const asked = [];
  const fetcher = async url => {
    const page = Number(new URL(url).searchParams.get('page'));
    asked.push(page);
    const body = {pagination: {page, limit: 200, total: streams.length, pages: Math.ceil(streams.length / 200)},
      streams: streams.slice((page - 1) * 200, page * 200)};
    return new Response(JSON.stringify(change(page, body)));
  };
  return {fetcher, asked};
}

test('the stream directory is read to the end using its own count, whatever the summary counts', async () => {
  const {fetcher, asked} = directory();
  const streams = await streamDirectory(fetcher);
  assert.deepEqual(asked, [1, 2]);
  assert.deepEqual(Object.keys(streams), [linear, tranched]);
  assert.deepEqual([streams[linear].length, streams[linear][0], streams[linear].at(-1)], [37, 90568, 90604]);
  assert.deepEqual([streams[tranched].length, streams[tranched][0], streams[tranched].at(-1)], [169, 385, 553]);
  const one = directory(listed.slice(0, 32));
  assert.equal(Object.values(await streamDirectory(one.fetcher)).flat().length, 32);
  assert.deepEqual(one.asked, [1]);
});

test('a directory that disagrees with itself, comes up short or repeats a stream is rejected', async () => {
  const broken = change => streamDirectory(directory(listed, change).fetcher);
  const onPage = (n, edit) => (page, body) => page === n ? edit(body) : body;
  await assert.rejects(broken(onPage(2, body => ({...body, pagination: {...body.pagination, total: 205}}))), /Incomplete vesting stream directory/);
  await assert.rejects(broken(onPage(2, body => ({...body, streams: body.streams.slice(1)}))), /Incomplete vesting stream directory/);
  await assert.rejects(broken(onPage(1, body => ({...body, streams: body.streams.slice(0, 199)}))), /Incomplete vesting stream directory/);
  await assert.rejects(broken(onPage(1, body => ({...body, pagination: {...body.pagination, limit: 100}}))), /Incomplete vesting stream directory/);
  await assert.rejects(broken(onPage(2, body => ({...body, streams: [...body.streams.slice(1), listed[0]]}))), /Duplicate vesting stream/);
  await assert.rejects(broken(onPage(1, body => ({...body, streams: [entry('0x' + '1'.repeat(40), 7), ...body.streams.slice(1)]}))), /Unrecognized Base vesting stream/);
  for (const total of [undefined, 0, 2.5, 5001]) {
    await assert.rejects(broken(onPage(1, body => ({...body, pagination: {...body.pagination, total}}))), /Missing vesting stream count/);
  }
  await assert.rejects(streamDirectory(async () => new Response(null, {status: 503})), /Vesting directory HTTP 503/);
});
