import { issueRequests, ownKey } from '../lib/issue-delivery.js';
import { dataFile, readJSON } from './files.mjs';

const journal = await readJSON(dataFile('alerts.json'));
const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
if (!token || !repo) throw new Error('Issue delivery requires GITHUB_REPOSITORY and GITHUB_TOKEN.');
const endpoint = 'https://api.github.com/repos/' + repo + '/issues';
const headers = {authorization: 'Bearer ' + token, accept: 'application/vnd.github+json',
  'content-type': 'application/json', 'user-agent': 'vvvwatch'};
async function request(suffix, method = 'GET', params) {
  const res = await fetch(endpoint + suffix, {method, headers, signal: AbortSignal.timeout(25_000),
    body: params ? JSON.stringify(params) : undefined});
  if (!res.ok) throw new Error('GitHub Issues returned ' + res.status + ' for ' + method + ' ' + suffix);
  return res.json();
}
if (Object.keys(journal.issues).length) {
  const existing = new Map();
  for (let page = 1; ; page++) {
    const result = await request('?state=all&per_page=100&page=' + page);
    for (const issue of result) {
      const key = ownKey(issue);
      if (key) existing.set(key, issue);
    }
    if (result.length < 100) break;
  }
  for (const {create, number, update} of issueRequests(journal.issues, existing, repo)) {
    const target = create ? (await request('', 'POST', create)).number : number;
    if (update) await request('/' + target, 'PATCH', update);
  }
}
