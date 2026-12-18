import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dataFile } from './files.mjs';
import { overviewFragments } from '../lib/overview.js';
import { gradingTable } from '../lib/grading.js';
import { buybackCloseTime, buybackCutoff } from '../lib/intraday-view.js';
import { ledgerWindow, sectionFragments } from '../lib/sections.js';

const root = new URL('../', import.meta.url);
const dist = new URL('dist/', root);
const snapshotJSON = await readFile(dataFile('latest.json'), 'utf8');
const snapshot = JSON.parse(snapshotJSON);
if (snapshot.schemaVersion !== 1 || !Number.isFinite(Date.parse(snapshot.lastDay + 'T00:00:00Z')) || !snapshot.supply?.history?.length) {
  throw Error('Missing validated daily snapshot');
}

const template = await readFile(new URL('index.html', root), 'utf8');
// The browser uses the same renderers. Let any exception stop publication before we write files.
const fragments = {...overviewFragments(snapshot), 'check-grading': gradingTable(),
  ledger: ledgerWindow(snapshot, 30), 'ledger-90': ledgerWindow(snapshot, 90), ...sectionFragments(snapshot)};
const remaining = new Set(Object.keys(fragments));
const html = template.replace('__BUYBACK_END_BLOCK__', String(buybackCutoff(snapshot) || ''))
  .replace('__BUYBACK_CLOSE_TIME__', String(buybackCloseTime(snapshot) || ''))
  .replace(/<!--snapshot:([\w-]+)-->[\s\S]*?<!--\/snapshot-->/g, (_, id) => {
    if (!remaining.delete(id)) throw Error('Unexpected or repeated snapshot placeholder: ' + id);
    return fragments[id];
  });
if (remaining.size) throw Error('Missing snapshot placeholders: ' + [...remaining].join(', '));

await mkdir(new URL('data/', dist), {recursive: true});
await mkdir(new URL('lib/', dist), {recursive: true});
for (const file of ['.nojekyll', 'CNAME', '404.html', 'styles.css', 'app.js', 'assets', 'lib/config.js', 'lib/intraday-burns.js', 'lib/intraday-view.js', 'lib/holders.js', 'lib/burn-cover.js', 'lib/buyback-recap.js', 'lib/burn-value.js', 'lib/format.js', 'lib/purchase-mix.js', 'lib/overview.js', 'lib/sections.js']) {
  await cp(new URL(file, root), new URL(file, dist), {recursive: true});
}
await writeFile(new URL('data/latest.json', dist), snapshotJSON);
await writeFile(new URL('index.html', dist), html);
console.log('Built static site in dist/ with data to ' + snapshot.lastDay);
