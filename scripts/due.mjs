import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { checkDelivery, refreshDue } from '../lib/schedule.js';
import { dataFile, readJSON } from './files.mjs';

// The first job of the workflow. It tells the later jobs whether this start refreshes the data.
const snapshot = await readJSON(dataFile('latest.json'), null).catch(() => null);
let due = refreshDue(snapshot, Date.now(), process.env.GITHUB_EVENT_NAME || 'schedule');
if (!due.run && process.env.GITHUB_ACTIONS === 'true') {
  const message = execFileSync('git', ['log','-1','--format=%B'], {encoding:'utf8'});
  due = await checkDelivery(due, message, async id => {
    const url = 'https://api.github.com/repos/' + process.env.GITHUB_REPOSITORY + '/actions/runs/' + id;
    const response = await fetch(url, {headers:{authorization:'Bearer ' + process.env.GH_TOKEN},
      signal:AbortSignal.timeout(15_000)});
    if (response.status === 404) return null;
    // On API outages fail this lightweight check and try again at the next start.
    if (!response.ok) throw Error('Cannot verify workflow delivery (HTTP ' + response.status + ')');
    return (await response.json()).conclusion;
  });
}
console.log(due.reason);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, 'run=' + due.run + '\n');
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, due.reason + '\n');
