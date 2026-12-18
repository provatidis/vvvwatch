import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { checkDelivery, expectedDay, refreshDue } from '../lib/schedule.js';
import { validateSnapshot } from '../scripts/files.mjs';

const at = iso => Date.parse(iso);
const names = ['protocol', 'burns', 'sales', 'buybacks', 'wallets'];
const through = (lastDay, late = {}) => ({lastDay,
  sources: Object.fromEntries(names.map(name => [name, {asOf: name in late ? late[name] : lastDay, ok: !(name in late)}]))});

test('a push or a manual start always refreshes', () => {
  const current = through('2026-12-16');
  for (const event of ['push', 'workflow_dispatch']) {
    assert.equal(refreshDue(current, at('2026-12-17T12:00:00Z'), event).run, true);
  }
  assert.equal(refreshDue(current, at('2026-12-17T12:00:00Z'), 'schedule').run, false);
});

test('a closed day is expected three and a half hours after midnight UTC', () => {
  assert.equal(expectedDay(at('2026-12-18T03:29:59Z')), '2026-12-16');
  assert.equal(expectedDay(at('2026-12-18T03:30:00Z')), '2026-12-17');
  assert.equal(expectedDay(at('2026-12-18T23:59:59Z')), '2026-12-17');
});

test('the first scheduled start after 03:30 UTC refreshes and the later ones do nothing', () => {
  const before = through('2026-12-16');
  const early = refreshDue(before, at('2026-12-18T01:47:00Z'));
  assert.equal(early.run, false);
  assert.match(early.reason, /2026-12-17 closed less than 3\.5 hours ago/);
  const first = refreshDue(before, at('2026-12-18T03:41:20Z'));
  assert.equal(first.run, true);
  assert.equal(first.expected, '2026-12-17');
  assert.match(first.reason, /2026-12-17 has closed and is missing from: snapshot, protocol, burns, sales, buybacks, wallets/);
  const after = through('2026-12-17');
  for (const time of ['2026-12-18T05:52:00Z', '2026-12-18T23:58:00Z', '2026-12-19T01:44:00Z']) {
    assert.equal(refreshDue(after, at(time)).run, false, time);
  }
  assert.match(refreshDue(after, at('2026-12-18T05:52:00Z')).reason, /Data is through 2026-12-17\. Nothing to refresh\./);
});

test('a push before finalization cannot trigger a premature scheduled retry', async () => {
  const early = at('2026-12-18T01:41:00Z'), ready = at('2026-12-18T03:30:00Z');
  const snapshot = through('2026-12-16', {protocol:'2026-12-16'});
  assert.equal(refreshDue(snapshot, early, 'push').run, true);
  assert.equal(refreshDue(snapshot, early, 'workflow_dispatch').run, true);
  for (const data of [snapshot, through('2026-12-17', {burns:'2026-12-16'}), through('2026-12-17', {wallets:'2026-12-17'})]) {
    const due = refreshDue(data, early);
    assert.equal(due.run, false);
    assert.equal(due.deferred, true);
    for (const message of ['', 'VVV-Watch-Run: 987']) {
      const result = await checkDelivery(due, message, () => assert.fail('Unexpected GitHub request'));
      assert.equal(result.run, false);
    }
    assert.equal(refreshDue(data, ready).run, true);
  }
  assert.equal(refreshDue(through('2026-12-16',{sales:'2026-12-15'}), early).run, true);
});

test('a newly added source participates in both date and failure checks', () => {
  const snapshot = through('2026-12-17');
  const now = at('2026-12-18T05:41:00Z');
  snapshot.sources.extra = {asOf:'2026-12-17', ok:false};
  assert.match(refreshDue(snapshot, now).reason, /Retrying unverified sources: extra/);
  snapshot.sources.extra.ok = true;
  assert.equal(refreshDue(snapshot, now).run, false);
  snapshot.sources.extra.asOf = '2026-12-16';
  assert.match(refreshDue(snapshot, now).reason, /missing from: extra/);
});

test('a source left behind by a failed collector is retried at the next start', () => {
  const now = at('2026-12-18T05:52:00Z');
  const burnsFailed = refreshDue(through('2026-12-17', {burns: '2026-12-16', sales: '2026-12-16', buybacks: '2026-12-16'}), now);
  assert.equal(burnsFailed.run, true);
  assert.match(burnsFailed.reason, /missing from: burns, sales, buybacks\./);
  assert.equal(refreshDue(through('2026-12-17', {wallets: null}), now).run, true);
  // A protocol failure keeps the whole snapshot on the earlier day.
  assert.equal(refreshDue(through('2026-12-16'), now).run, true);
});

test('a current date cannot hide an unsuccessful or missing collector', () => {
  const now = at('2026-12-18T05:52:00Z');
  for (const name of names) {
    const current = through('2026-12-17', {[name]:'2026-12-17'});
    const due = refreshDue(current, now);
    assert.equal(due.run, true);
    assert.match(due.reason, new RegExp(name));
    delete current.sources[name];
    assert.equal(refreshDue(current, now).run, true);
  }
});

test('only the successful run that saved the current evidence confirms delivery', async () => {
  const due = {run:false, reason:'current'};
  const message = 'Update evidence through 2026-12-17\n\nVVV-Watch-Run: 12345\n';
  const skip = () => assert.fail('Unexpected GitHub request');
  for (const result of ['failure','cancelled','timed_out',null,'success']) {
    const decision = await checkDelivery(due, message, async id => {
      assert.equal(id, '12345');
      return result;
    });
    assert.equal(decision.run, result !== 'success');
  }
  for (const invalid of ['', 'VVV-Watch-Run: ../other', 'VVV-Watch-Run: 01']) {
    assert.equal((await checkDelivery(due, invalid, skip)).run, true);
  }
  assert.equal((await checkDelivery({run:true}, message, skip)).run, true);
  await assert.rejects(checkDelivery(due, message, async () => {throw Error('offline');}), /offline/);
});

test('a day that was missed altogether is collected without waiting for 03:30', () => {
  const missed = refreshDue(through('2026-12-15'), at('2026-12-18T01:47:00Z'));
  assert.equal(missed.run, true);
  assert.equal(missed.expected, '2026-12-16');
});

test('a missing or unreadable snapshot refreshes', () => {
  const now = at('2026-12-18T12:00:00Z');
  for (const snapshot of [null, {}, {lastDay: '2026-12-17'}, {lastDay: 'yesterday', sources: {protocol: {asOf: '2026-12-17'}}}]) {
    assert.equal(refreshDue(snapshot, now).run, true);
  }
});

test('evidence needs a supported snapshot with supply history through its stated day', () => {
  const valid = {schemaVersion:1, lastDay:'2026-12-17', supply:{history:[{date:'2026-12-17'}]}};
  assert.doesNotThrow(() => validateSnapshot(valid));
  for (const invalid of [{schemaVersion:2}, {supply:{history:[]}}, {lastDay:'2026-12-18'}]) {
    assert.throws(() => validateSnapshot({...valid, ...invalid}), /Missing validated daily snapshot/);
  }
});

test('a render failure leaves committed evidence available to alerts and blocks publication', async () => {
  const workflow = await readFile(new URL('../.github/workflows/watch.yml', import.meta.url), 'utf8');
  const build = workflow.split('\n  alerts:\n')[0];
  const snapshot = build.indexOf('npm run snapshot');
  const push = build.indexOf('git push');
  const evidence = build.indexOf('echo "sha=$(git rev-parse HEAD)"');
  const render = build.indexOf('run: npm run build');
  assert.ok(snapshot >= 0 && push > snapshot);
  assert.ok(push < evidence && evidence < render, 'push and expose the evidence SHA before rendering');
  assert.ok(build.indexOf('uses: actions/upload-pages-artifact') > render);
  assert.ok(build.indexOf('push origin HEAD:gh-pages') > render);
  assert.match(workflow, /  alerts:\n    needs: build\n    if: .* !cancelled\(\) && needs\.build\.outputs\.evidence_sha != ''/);
});

test('the workflow asks for a start at least every two hours and refreshes only when the check says so', async () => {
  const workflow = await readFile(new URL('../.github/workflows/watch.yml', import.meta.url), 'utf8');
  const cron = workflow.match(/- cron: '(\d+) ([\d,]+) \* \* \*'/);
  assert.ok(cron, 'one cron line with listed hours');
  const hours = cron[2].split(',').map(Number);
  hours.forEach((hour, i) => assert.ok((hours[(i + 1) % hours.length] - hour + 24) % 24 <= 2, 'gap after ' + hour + ':00'));
  assert.notEqual(Number(cron[1]), 0, 'the top of the hour is the busiest time on GitHub');
  assert.match(workflow, /\n  build:\n    needs: due\n    if: needs\.due\.outputs\.run == 'true'\n/);
  assert.match(workflow, /run: node scripts\/due\.mjs/);
  assert.match(workflow, /actions: read/);
  assert.match(workflow, /VVV-Watch-Run: \$GITHUB_RUN_ID/);
  assert.match(workflow, /git commit --allow-empty/);
});
