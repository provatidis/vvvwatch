// GitHub starts this repository's scheduled runs hours late and has dropped one, so the workflow
// asks for a start every two hours. This decides which of those starts refreshes the data.
const DAY = 86_400_000;

// VeniceStats closes its day some time after midnight UTC. The earliest refresh on record, at
// 03:07 UTC, already found the closed day there.
export const SETTLE_MS = 3.5 * 3_600_000;

const day = ms => new Date(ms).toISOString().slice(0, 10);
const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

// The last UTC day that closed at least SETTLE_MS ago.
export const expectedDay = now => day(now - SETTLE_MS - DAY);

export function refreshDue(snapshot, now = Date.now(), event = 'schedule') {
  if (event !== 'schedule') return {run: true, reason: 'Started by ' + event + ', which always refreshes the data.'};
  const expected = expectedDay(now);
  const sources = Object.entries(snapshot?.sources ?? {});
  if (!isDay(snapshot?.lastDay) || !sources.length) {
    return {run: true, expected, reason: 'No readable snapshot. Refreshing through ' + expected + '.'};
  }
  // A retry can fail after we have already recorded that day's date.
  const behind = [['snapshot', snapshot.lastDay], ...sources.map(([name, source]) => [name, source?.asOf])]
    .filter(([, date]) => !isDay(date) || date < expected).map(([name]) => name);
  if (behind.length) {
    return {run: true, expected, reason: expected + ' has closed and is missing from: ' + behind.join(', ') + '. Refreshing.'};
  }
  const failed = ['protocol', 'burns', 'sales', 'buybacks', 'wallets'].filter(name => snapshot.sources[name]?.ok !== true);
  if (failed.length) return {run: true, expected, reason: 'Retrying unverified sources: ' + failed.join(', ') + '.'};
  const closed = day(now - DAY);
  const waiting = snapshot.lastDay < closed;
  return {run: false, expected, reason: 'Data is through ' + snapshot.lastDay + '. ' + (waiting
    ? closed + ' closed less than ' + SETTLE_MS / 3_600_000 + ' hours ago, so a later start refreshes it.'
    : 'Nothing to refresh.')};
}

// A snapshot can reach main before publication or issue delivery fails. Follow
// its exact workflow run, since later scheduled runs may have skipped the build.
export async function checkDelivery(due, message, readConclusion) {
  if (due.run) return due;
  const id = message.match(/^VVV-Watch-Run: ([1-9]\d*)$/m)?.[1];
  if (!id) return {...due, run:true, reason:'No delivery record for the current snapshot. Refreshing.'};
  const conclusion = await readConclusion(id);
  if (conclusion === 'success') return due;
  return {...due, run:true, reason:'Run ' + id + ' did not confirm delivery. Retrying.'};
}
