import assert from 'node:assert/strict';
import test from 'node:test';
import { issueRequests, ownKey } from '../lib/issue-delivery.js';

const repo = 'provatidis/vvvwatch';
const bot = {login: 'github-actions[bot]'};
const posted = (id, wanted) => issueRequests({[id]: wanted}, new Map(), repo)[0].create;
// The issue as GitHub would return it after the given request was made.
const onGitHub = (number, id, wanted, changes = {}) =>
  ({number, user: bot, state: 'open', state_reason: null, ...posted(id, {...wanted, open: true}), ...changes});
const plan = (id, wanted, issue) => issueRequests({[id]: wanted}, new Map(issue ? [[id, issue]] : []), repo);

const check = {title: 'Staking exits · Watch', body: 'Reading.', open: true};
const record = {title: 'Monthly VVV burn · 2026-12-07', body: '22,127 VVV retired.', open: false, once: true};
const funding = {title: 'Burn wallet below one day of funding · 2026-12-15', body: 'Closed at 33,373 USDC.', open: true, once: true};

test('a posted issue carries its journal key and only the bot’s own issues are matched to it', () => {
  const body = posted('check-exits-2026-12-10', check).body;
  assert.match(body, /^<!-- vvvwatch:check-exits-2026-12-10 -->\nReading\.\n\n\[Daily evidence\]\(https:\/\/github\.com\/provatidis\/vvvwatch\/tree\/main\/data\)$/);
  assert.equal(ownKey({body, user: bot}), 'check-exits-2026-12-10');
  assert.equal(ownKey({body, user: {login: 'someone'}}), null);
  assert.equal(ownKey({body, user: bot, pull_request: {}}), null);
  assert.equal(ownKey({body: 'Quoting <!-- vvvwatch:check-exits-2026-12-10 -->', user: bot}), null);
  assert.equal(ownKey({body: null, user: bot}), null);
});

test('a check issue opens with its Watch or Alert and is kept in step with every later reading', () => {
  const id = 'check-exits-2026-12-10';
  assert.deepEqual(plan(id, check), [{create: posted(id, check)}]);
  assert.deepEqual(plan(id, {...check, open: false}), []);
  const issue = onGitHub(10, id, check);
  assert.deepEqual(plan(id, check, issue), []);
  const next = {title: 'Staking exits · Below Watch line', body: 'Lower reading.', open: false};
  assert.deepEqual(plan(id, next, issue), [{number: 10, update: {...posted(id, {...next, open: true}), state: 'closed'}}]);
  // A person closing a live check issue does not silence it.
  assert.deepEqual(plan(id, check, {...issue, state: 'closed', state_reason: 'completed'}),
    [{number: 10, update: {...posted(id, check), state: 'open'}}]);
});

test('a record is posted and closed in the same run, then left alone', () => {
  const id = 'burn-0xabc';
  assert.deepEqual(plan(id, record), [{create: posted(id, record), update: {state: 'closed'}}]);
  const issue = onGitHub(9, id, record);
  // Still open because it predates this rule, or because the closing request failed last time.
  assert.deepEqual(plan(id, record, issue), [{number: 9, update: {state: 'closed'}}]);
  assert.deepEqual(plan(id, record, {...issue, state: 'closed', state_reason: 'completed'}), []);
  assert.deepEqual(plan(id, record, {...issue, state_reason: 'reopened'}), []);
  assert.deepEqual(plan(id, record, {...issue, state: 'closed', state_reason: 'completed', title: 'Edited', body: 'Edited'}), []);
});

test('a low-funding issue is posted once, closes once when funding is back and respects a manual close', () => {
  const id = 'runway-2026-12-15';
  assert.deepEqual(plan(id, funding), [{create: posted(id, funding)}]);
  const issue = onGitHub(12, id, funding);
  assert.deepEqual(plan(id, funding, issue), []);
  assert.deepEqual(plan(id, funding, {...issue, state: 'closed', state_reason: 'completed'}), []);
  const over = {...funding, open: false};
  assert.deepEqual(plan(id, over, issue), [{number: 12, update: {state: 'closed'}}]);
  assert.deepEqual(plan(id, over, {...issue, state_reason: 'reopened'}), []);
  // A low period that began and ended between two refreshes is still reported.
  assert.deepEqual(plan(id, over), [{create: posted(id, over), update: {state: 'closed'}}]);
});
