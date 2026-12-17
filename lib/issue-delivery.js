// Turns the journal's desired issues into the GitHub requests that are still needed.
const BOT = 'github-actions[bot]';
const mark = id => '<!-- vvvwatch:' + id + ' -->';

// The journal key of an issue this workflow posted, or null for anyone else's issue.
export function ownKey(issue) {
  const key = issue.body?.match(/^<!-- vvvwatch:([\w-]+) -->/);
  return key && !issue.pull_request && issue.user?.login === BOT ? key[1] : null;
}

// `existing` maps journal keys to the issues already on GitHub.
export function issueRequests(issues, existing, repo) {
  const requests = [];
  for (const [id, wanted] of Object.entries(issues)) {
    const issue = existing.get(id);
    const state = wanted.open ? 'open' : 'closed';
    const body = mark(id) + '\n' + wanted.body + '\n\n[Daily evidence](https://github.com/' + repo + '/tree/main/data)';
    if (!issue) {
      // A check that recovered before its issue was posted has nothing to report. A one-time notice
      // is always posted, and closed at once when it is a record or its condition has already ended.
      if (wanted.open || wanted.once) {
        requests.push({create: {title: wanted.title, body}, ...(wanted.open ? {} : {update: {state}})});
      }
    } else if (wanted.once) {
      // Posted once and closed once. GitHub leaves `state_reason` empty until an issue is first
      // closed, so a notice that a person closes early or reopens later is left as they set it.
      if (!wanted.open && issue.state === 'open' && !issue.state_reason) requests.push({number: issue.number, update: {state}});
    } else if (issue.state !== state || issue.body !== body || issue.title !== wanted.title) {
      requests.push({number: issue.number, update: {title: wanted.title, body, state}});
    }
  }
  return requests;
}
