import test from 'node:test';
import assert from 'node:assert/strict';
import { dayOffset, makeSnapshot } from '../lib/metrics.js';
import { planAlerts } from '../lib/alerts.js';
import { overviewFragments } from '../lib/overview.js';
import { stakingExits } from '../lib/staking-exits.js';
import { VVV } from '../lib/config.js';
import { decodeFlows, stakingEvents } from '../scripts/protocol.mjs';
import { matchExits, verifyExits } from '../scripts/verify-exits.mjs';
import { addressWord, hex, word } from '../scripts/rpc.mjs';

const end = '2026-12-10';
const unit = 10n ** 18n;
function series() {
  const rows = Array.from({length:50}, (_,i) => ({
    date:dayOffset(end, i - 49), flowsVerified:true, staked:100000,
    stakedIn:0, exitsStarted:0, exitsFinalized:0, largestExit:0
  }));
  for (const [i, amount] of [[1,2700],[15,4000],[42,500],[43,2000]]) {
    Object.assign(rows[i], {stakedIn:amount, exitsStarted:amount, largestExit:amount * 0.6});
  }
  return rows;
}
function snapshot(days, failures = []) {
  return makeSnapshot({days, lastDay:end, rules:{}},
    {lastDay:end, sales:{days:[]}, buybacks:{cycles:[],asOf:end}}, {},
    {now:new Date('2026-12-11T12:00Z'), failures});
}
const exits = data => data.checks.find(c => c.id === 'exits');

test('gross starts set the grade even with flat or rising stake and older withdrawals', () => {
  const rows = series();
  rows.at(-1).exitsFinalized = 17000;
  const check = exits(snapshot(rows));
  assert.equal(check.state, 'watch');
  assert.equal(check.value, 0.02);
  assert.match(check.text, /active stake was unchanged/);
  assert.match(check.text, /4 Dec.*60%/);
  assert.match(check.text, /500 VVV the week before/);
  assert.match(check.details.join(' '), /2 of the previous six weeks.*17,000 VVV/);
  Object.assign(rows.at(-1), {stakedIn:1000, staked:101000});
  const positive = exits(snapshot(rows));
  assert.equal(positive.value, 2000 / 101000);
  assert.match(positive.text, /rose 1,000 VVV \(1%\)/);
  assert.equal(positive.state, 'watch');
});

test('the first day counts, the day before does not, and net uses opening stake', () => {
  const rows = series();
  Object.assign(rows.at(-1), {exitsStarted:1000, staked:99000, largestExit:250});
  const check = exits(snapshot(rows));
  assert.equal(check.state, 'alert');
  assert.equal(check.value, 3000 / 99000);
  assert.match(check.text, /3,000 VVV.*3.03%.*2,000 VVV.*fell 1,000 VVV \(1%\).*40%/);
  for (const [n, expected] of [[0,'healthy'],[1500,'healthy'],[1501,'watch'],[3000,'watch'],[3001,'alert']]) {
    const days = series();
    Object.assign(days.at(-7), {exitsStarted:n, stakedIn:n, largestExit:n});
    const c = exits(snapshot(days));
    assert.equal(c.state, expected);
    if (n === 1501 || n === 3001) assert.match(c.text, /just above (1\.5|3)%/);
    else assert.doesNotMatch(c.text, /just above/);
    if (!n) assert.doesNotMatch(c.text, /largest request|NaN|Infinity/);
  }
});

test('missing history or optional event detail does not invalidate a verified week', () => {
  const rows = series();
  rows[2].flowsVerified = false;
  delete rows.at(-7).largestExit;
  rows.at(-1).exitsFinalized = null;
  let c = exits(snapshot(rows));
  assert.equal(c.state, 'watch');
  assert.doesNotMatch(c.text, /largest request/);
  assert.match(c.text, /500 VVV the week before/);
  assert.doesNotMatch(c.details.join(' '), /six weeks|withdrew/);
  rows.at(-8).flowsVerified = false;
  c = exits(snapshot(rows));
  assert.equal(c.state, 'watch');
  assert.doesNotMatch(c.text, /week before/);
  assert.equal(stakingExits(rows.slice(-7)).value, null);
});

test('a missing daily maximum can only be ignored if the entire day is smaller', () => {
  const rows = series();
  Object.assign(rows.at(-1), {exitsStarted:1000, stakedIn:1000, largestExit:null});
  assert.match(stakingExits(rows).text, /largest request.*40%/);
  Object.assign(rows.at(-1), {exitsStarted:1300, stakedIn:1300});
  assert.doesNotMatch(stakingExits(rows).text, /largest request/);
});

test('bad current data cannot close a Watch or silently reuse an old reading', () => {
  const data = snapshot(series());
  const prior = planAlerts(null, data);
  prior.states.exits = {state:'healthy', incident:null};
  const journal = planAlerts(prior, data);
  const id = journal.states.exits.incident;
  assert.match(journal.issues[id].body, /60%.*[\s\S]*six weeks[\s\S]*sale/);
  for (const bad of [{flowsVerified:false},{stakedIn:null},{exitsStarted:-1},{staked:99000},{staked:0}]) {
    const rows = series();
    Object.assign(rows.at(-1), bad);
    const missing = snapshot(rows);
    assert.equal(exits(missing).state, 'pending');
    assert.equal(exits(missing).value, null);
    assert.deepEqual(planAlerts(journal, missing).issues[id], journal.issues[id]);
  }
  const stale = snapshot(series(), ['protocol']);
  assert.equal(exits(stale).state, 'stale');
  assert.deepEqual(planAlerts(journal, stale).issues[id], journal.issues[id]);
  const healthy = snapshot(series().map(row => ({...row, exitsStarted:0, stakedIn:0, largestExit:0})));
  const recovered = planAlerts(journal, healthy);
  assert.equal(recovered.issues[id].open, false);
  assert.match(recovered.issues[id].body, /even if nobody restakes/);
  assert.match(recovered.issues[id].body, /\[How to verify\]\(/);
  assert.equal(recovered.issues[id].title, 'Staking exits · Below Watch line');
});

test('only the exits check closes with a neutral label', () => {
  const reading = state => ({lastDay:end, checks:[{id:'sales', title:'Signup and credit purchases', state, text:'x'}],
    sources:{}, buybacks:{cycles:[]}, rules:{}});
  const opened = planAlerts(planAlerts(null, reading('healthy')), reading('watch'));
  const id = opened.states.sales.incident;
  assert.equal(opened.issues[id].title, 'Signup and credit purchases · Watch');
  assert.equal(planAlerts(opened, reading('healthy')).issues[id].title, 'Signup and credit purchases · Recovered');
});

test('the unlock note needs a recorded cooldown of seven days or less', () => {
  const rows = series();
  const note = () => stakingExits(rows).details.at(-1);
  assert.match(note(), /even if nobody restakes\.$/);
  for (const row of rows.slice(-7)) row.parameters = {cooldown:604800};
  assert.match(note(), /even if nobody restakes\. By then its cooldown is over and that VVV can be withdrawn\.$/);
  rows.at(-3).parameters.cooldown = 1209600;
  assert.doesNotMatch(note(), /can be withdrawn/);
  assert.doesNotMatch(stakingExits(rows).details.join(' '), /We grade|Watch above/);
});

test('archived values at full size reconcile and reproduce the 10 Dec reading', () => {
  const real = [
    ['2026-12-03', 32527133.894733008, 7441.327918067954, 38667.97379328395, 26403.763793748763],
    ['2026-12-04', 32479552.03357884, 4200.86584277489, 51782.72699694647, 44023.48496632848, 15000],
    ['2026-12-05', 32518910.56735513, 55458.15768486683, 16099.623908572814, 10856.941903119025, 3957.086351421507],
    ['2026-12-06', 32674601.473782904, 171388.95469918422, 15698.048271412994, 10475.452009912831, 3333.330000384712],
    ['2026-12-07', 32654534.83930313, 2397.0884632479847, 22463.722943021625, 6424.644010180385, 10000],
    ['2026-12-08', 32661766.25466375, 10382.918032994985, 3151.5026723743636, 2342.7392600182075, 682.72],
    ['2026-12-09', 32673481.131853472, 16228.592747643408, 4513.715557919566, 15776.467835607596, 1212],
    ['2026-12-10', 32311029.539824266, 26698.470783445595, 389150.0628126523, 44727.927856346214, 303309.92654306564]
  ].map(([date, staked, stakedIn, exitsStarted, exitsFinalized, largestExit]) =>
    ({date, flowsVerified:true, staked, stakedIn, exitsStarted, exitsFinalized, largestExit, parameters:{cooldown:604800}}));
  const reading = stakingExits(real);
  assert.equal(reading.value, 0.015563088218625518);
  assert.equal(reading.text, '502,859 VVV entered cooldown in 7 days (1.56% of ending stake). With 286,755 VVV added, ' +
    'active stake fell 216,104 VVV (0.66%). The largest request (10 Dec) made up 60.3% of exits.');
  assert.match(reading.details.join(' '), /withdrew 134,628 VVV.*can be withdrawn\.$/);
  real.at(-1).staked += 0.001;
  assert.equal(stakingExits(real).value, null);
});

test('the card escapes the disclosure and older snapshots still render', () => {
  const data = snapshot(series());
  const check = exits(data);
  check.details.push('<script>unsafe</script>');
  const html = overviewFragments(data)['check-list'];
  assert.match(html, /<details><summary>History and withdrawals<\/summary>/);
  assert.match(html, /&lt;script&gt;unsafe/);
  assert.match(html, />How to verify<\/a>/);
  assert.doesNotMatch(html, /<script>/);
  delete check.details;
  assert.doesNotMatch(overviewFragments(data)['check-list'], /History and withdrawals/);
});

const topic = name => Object.keys(stakingEvents).find(t => stakingEvents[t] === name);
function log(field, n, block, index, account = 1) {
  return {blockNumber:hex(block), logIndex:hex(index), transactionHash:'0x' + word(block),
    address:VVV.staking, topics:[topic(field), '0x' + word(account)], data:'0x' + word(n * unit)};
}

test('the daily collector saves the largest request, without identifying its sender', () => {
  const row = {fromBlock:1, toBlock:10, raw:{staked:String(unit), dailyMinted:'0', diemSupply:'0'}};
  const prev = {raw:{staked:String(8n * unit), diemSupply:'0'}};
  const result = decodeFlows([log('exitsStarted', 3n, 2, 0), log('exitsStarted', 4n, 4, 0, 2),
    log('exitsFinalized', 9n, 5, 0, 3)], row, prev);
  assert.equal(result.exitsStarted, 7);
  assert.equal(result.largestExit, 4);
  assert.doesNotMatch(JSON.stringify(result), /0x/);
});

test('two weeks replay against closing stake in wei and match only prior requests by address', async () => {
  const rows = series().slice(-15);
  for (const [i, row] of rows.entries()) {
    Object.assign(row, {fromBlock:i*10+1, toBlock:i*10+10, blockHash:hex(i*10+10),
      raw:{staked:String(100000n * unit)}});
    if (row.exitsStarted) row.largestExit = row.exitsStarted;
  }
  rows[8].exitsFinalized = 1200;
  let duplicate = false;
  const rpc = {
    batch:async calls => {
      const row = rows.find(r => hex(r.toBlock) === calls[0].params[0]);
      const midnight = Date.parse(row.date)/1000 + 86400;
      return [{hash:row.blockHash, timestamp:hex(midnight-1)}, {parentHash:row.blockHash, timestamp:hex(midnight)},
        hex(row.raw.staked), '0x' + addressWord(VVV.stakingImpl)];
    },
    call:async (method, params) => {
      if (method === 'eth_chainId') return '0x2105';
      assert.equal(method, 'eth_getLogs');
      const block = Number(BigInt(params[0].fromBlock));
      if (block === rows[7].fromBlock) return [log('exitsStarted',500n,block,0), log('stakedIn',500n,block,1)];
      if (block !== rows[8].fromBlock) return [];
      // Deliberately out of order. An unrelated older withdrawal must not count.
      const logs = [log('exitsStarted',2000n,block,3), log('exitsFinalized',700n,block,2,2),
        log('exitsFinalized',500n,block,1), log('stakedIn',2000n,block,0)];
      return duplicate ? [...logs,logs[1]] : logs;
    }
  };
  const report = await verifyExits(rpc, rows);
  assert.equal(report.priorWithdrawn, 500);
  assert.deepEqual(report.largestPriorRequest, {date:rows[7].date, vvv:500, withdrawnOn:rows[8].date});
  assert.equal(report.exitsFinalized, 1200);
  assert.equal(report.largestAddress, 2000);
  assert.equal(report.exitShare, 0.02);
  assert.doesNotMatch(JSON.stringify(report), /0x/);
  duplicate = true;
  await assert.rejects(verifyExits(rpc, rows), /duplicate/);
  duplicate = false;
  rows[8].exitsStarted++;
  await assert.rejects(verifyExits(rpc, rows), /exitsStarted/);
});

test('matching rejects partial or overlapping requests and separates repeat activity', () => {
  const start = {block:1, account:'a', field:'exitsStarted', amount:unit};
  const done = {...start, block:2, field:'exitsFinalized'};
  assert.throws(() => matchExits([start, start], 2), /Overlapping/);
  assert.throws(() => matchExits([start, {...done, amount:unit-1n}], 2), /principal/);
  const report = matchExits([start, done, {...start, block:3}], 1);
  assert.equal(report.addresses, 1);
  assert.equal(report.largestAddress, 2);
  assert.equal(report.priorWithdrawn, 0);
  const outstanding = matchExits([{...start, date:end}], 2);
  assert.deepEqual(outstanding.largestPriorRequest, {date:end, vvv:1, withdrawnOn:null});
});
