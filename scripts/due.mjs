import { appendFile } from 'node:fs/promises';
import { refreshDue } from '../lib/schedule.js';
import { dataFile, readJSON } from './files.mjs';

// The first job of the workflow. It tells the later jobs whether this start refreshes the data.
const snapshot = await readJSON(dataFile('latest.json'), null).catch(() => null);
const due = refreshDue(snapshot, Date.now(), process.env.GITHUB_EVENT_NAME || 'schedule');
console.log(due.reason);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, 'run=' + due.run + '\n');
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, due.reason + '\n');
