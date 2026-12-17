import { CHAIN, THRESHOLDS, VENICE } from './config.js';
import { burnValueUsd } from './burn-value.js';

const rank = {healthy: 0, watch: 1, alert: 2};
const amount = n => n.toLocaleString('en-US', {maximumFractionDigits: 6});
const wallet = address => '[' + address + '](' + CHAIN.explorer + address + ')';
const transaction = tx => '[transaction](' + CHAIN.explorerTx + tx + ')';
// A record reports something that happened. Its issue is posted and closed in the same run,
// so the open issues are the conditions that hold now.
const record = (title, body) => ({title, body, open: false, once: true});

function planEvidenceAlerts(journal, snapshot) {
  const days = snapshot.alertEvidence;
  if (!Array.isArray(days)) return;
  // Keep the launch date fixed. A verified day repaired after a newer one can still raise an issue.
  const baseline = journal.cursors.evidenceFrom ??= snapshot.lastDay;
  const tracker = journal.states.burnWalletRunway ??= {baselineLow: null, observations: {}};
  const {protocol, sales} = snapshot.sources;
  if (!protocol?.ok) return;
  for (const day of days) {
    if (day.date < baseline || day.date > protocol.asOf) continue;
    const fundingFresh = sales?.ok && day.date <= sales.asOf && day.runway !== null && day.runway !== undefined;
    if (day.date === baseline) {
      if (fundingFresh && tracker.baselineLow === null) tracker.baselineLow = day.runway.low;
      continue;
    }
    const mints = Map.groupBy(day.unexpectedMints ?? [], mint => mint.tx.toLowerCase());
    for (const [tx, records] of mints) {
      const lines = records.map(mint => '- ' + amount(mint.amount) + ' VVV to ' + wallet(mint.to));
      journal.issues['mint-' + tx] ??= record('Unexpected VVV mint · ' + day.date,
        'VVV was minted to a destination outside the staking contract and control Safe.\n\n' +
          lines.join('\n') + '\n\n[Mint transaction](' + CHAIN.explorerTx + tx + ')');
    }
    if (day.largeOutflows?.length && Number.isFinite(day.externalOutflow)) {
      const lines = day.largeOutflows.map(move =>
        '- ' + amount(move.amount) + ' VVV from ' + wallet(move.from) + ' to ' + wallet(move.to) + ' · ' + transaction(move.tx));
      journal.issues['safe-outflow-' + day.date] ??= record('Large control Safe outflow · ' + day.date,
        'The control Safe sent ' + amount(day.externalOutflow) + ' VVV externally during this UTC day.\n\n' +
          lines.join('\n'));
    }
    if (fundingFresh) {
      tracker.observations[day.date] ??= day.runway.low ? {block: day.block, ...day.runway} : false;
    }
  }
  if (!sales?.ok) return;
  // Reconstruct verified low periods so outage recovery and late interior days keep their original issue keys.
  // A period's issue stays open until a later verified day closes with at least one day of funding.
  let onset = null, key = null, quiet = tracker.baselineLow === true;
  function settle(over) {
    if (!onset) return;
    if (key) journal.issues[key].open = !over;
    else if (!quiet) {
      const r = tracker.observations[onset];
      journal.issues['runway-' + onset] = {title: 'Burn wallet below one day of funding · ' + onset,
        body: 'The ' + wallet(VENICE.burnWallet) + ' burn wallet closed at ' + amount(r.balanceUsdc) +
          ' USDC, or ' + amount(r.days) + ' days at its average spend of ' + amount(r.dailySpendUsdc) +
          ' USDC per day from ' + r.start + ' through ' + onset + ' UTC.\n\nThe bot closes this issue once the wallet ' +
          'closes a UTC day with at least one day of funding.\n\n[Closing Base block](https://basescan.org/block/' +
          r.block + ')', open: !over, once: true};
    }
  }
  for (const [date, reading] of Object.entries(tracker.observations).sort(([a], [b]) => a.localeCompare(b))) {
    if (reading) {
      onset ??= date;
      if (journal.issues['runway-' + date]) key ??= 'runway-' + date;
    } else {
      settle(true);
      onset = key = null;
      quiet = false;
    }
  }
  settle(false);
}

// A part of the page that falls back to a note when its source fails, without failing the run.
// `read` gives true when the snapshot has the part, false when it is missing and undefined when
// this snapshot does not carry the part at all. `log` starts the line in the refresh log that
// states the reason.
export const GAP_DAYS = 3;
const RUNS = 'https://github.com/provatidis/vvvwatch/actions/workflows/watch.yml';
const DAY = 86_400_000;
const has = value => value === undefined ? undefined : value !== null;
const PAGE_PARTS = [
  {id: 'vesting', name: 'Vesting schedule', log: 'Vesting schedule:',
    shows: 'The vesting card says “Vesting data is unavailable for this snapshot.”', read: s => has(s.vesting)},
  {id: 'vestingHistory', name: 'Vesting history', log: 'Vesting history:',
    shows: 'The vesting card says “Historical stream balances are unavailable for these supply windows.”',
    read: s => s.vesting && s.vesting.history !== undefined ? Number.isFinite(s.vesting.history?.windows?.[30]?.unlocked) : undefined},
  {id: 'vestingExpiries', name: 'Vesting end dates', log: 'Vesting expiry dates unavailable:',
    shows: 'Exact end dates could not be verified on Base. The schedule can only show the month reported by VeniceStats.',
    read: s => has(s.vesting?.history?.controlExpiries)},
  {id: 'usage', name: 'DIEM credit use', log: 'usage:',
    shows: 'The DIEM section says “Inference usage is unavailable in this snapshot.”', read: s => has(s.diem?.utilization)},
  {id: 'prices', name: 'VVV and DIEM prices', log: 'price:',
    shows: 'The price figures say “Quote unavailable” and the dollar values that need a price are left out.',
    read: s => s.prices === undefined ? undefined : Boolean(s.prices?.vvv && s.prices?.diem)},
  {id: 'circulating', name: 'Reported circulating supply', log: 'circulating supply:',
    shows: 'The holder valuation says “Current Venice reading unavailable”.', read: s => has(s.supply?.circulating)},
  // A reference that stops updating still renders, on an older and older date.
  {id: 'reference', name: 'VeniceStats purchase comparison', log: 'Purchase reference:',
    shows: 'The purchases panel compares with VeniceStats on an older date or leaves the comparison out.',
    read: s => s.sales?.reference === undefined ? undefined
      : Date.parse(s.lastDay) - Date.parse(s.sales.reference?.asOf) <= 2 * DAY}
];

// Three daily snapshots without a part open an issue. It closes when the part is back.
function planGaps(journal, snapshot) {
  const {lastDay, checks} = snapshot;
  const gaps = journal.states.pageGaps ??= {};
  // A check without a grade is a gap too. A stale check already fails the run, so only a pending one counts.
  const parts = [...PAGE_PARTS.map(part => ({...part, present: part.read(snapshot)})),
    ...checks.map(check => ({id: 'grade-' + check.id, name: check.title + ' grade', log: null,
      shows: 'The check shows “Pending” in place of a grade. ' + check.text,
      present: check.state === 'pending' ? false : Object.hasOwn(rank, check.state) ? true : undefined}))];
  for (const part of parts) {
    const old = gaps[part.id];
    if (part.present === undefined || (old && lastDay < old.last)) continue;
    // A skipped or unobserved day breaks a pending streak. It cannot resolve an open issue.
    const consecutive = old && Date.parse(lastDay) - Date.parse(old.last) <= DAY;
    const since = old?.incident || consecutive ? old.since : lastDay;
    const title = 'Missing from the page: ' + part.name + ' · ' + since;
    if (part.present) {
      if (old?.incident) journal.issues[old.incident] = {title, open: false,
        body: 'Back in the snapshot for ' + lastDay + '. First seen missing on ' + old.since + ' and last seen missing on ' + old.last + '.'};
      delete gaps[part.id];
      continue;
    }
    const streak = (Date.parse(lastDay) - Date.parse(since)) / DAY + 1;
    const incident = old?.incident ?? (streak >= GAP_DAYS ? 'gap-' + part.id + '-' + since : null);
    if (incident) journal.issues[incident] = {title, open: true,
      body: 'This part was missing from ' + GAP_DAYS + ' consecutive daily snapshots starting on ' + since + '. ' + part.shows +
        '\n\nCompleted UTC day: ' + lastDay + '.\n\n' +
        (part.log ? 'The refresh log gives the reason on a line starting “' + part.log + '”. ' : '') + '[Refresh runs](' + RUNS + ')' +
        '\n\nThe bot closes this issue when the part is back in a snapshot.'};
    gaps[part.id] = {since, last: lastDay, incident};
  }
}

// Store desired issue state in Git before contacting GitHub. Replaying an identical
// snapshot or retrying after a partial issue update yields the same identifiers.
export function planAlerts(prior, snapshot) {
  const journal = structuredClone(prior ?? {schemaVersion: 1, states: {}, cursors: {}, issues: {}});
  const {lastDay, checks, sources} = snapshot;
  for (const check of checks) {
    if (!Object.hasOwn(rank, check.state)) continue;
    const old = journal.states[check.id];
    let incident = old?.incident ?? null;
    if (old && rank[check.state] > rank[old.state] && !incident) incident = 'check-' + check.id + '-' + lastDay;
    if (incident) {
      // A lower seven-day total does not show where the exited VVV went.
      const cleared = check.id === 'exits' ? 'Below Watch line' : 'Recovered';
      const title = check.title + ' · ' + (check.state === 'healthy' ? cleared : check.state === 'alert' ? 'Alert' : 'Watch');
      let body = check.text + '\n\nCompleted UTC day: ' + lastDay + '.';
      if (check.id === 'exits') {
        if (check.details?.length) body += '\n\n' + check.details.join('\n\n');
        body += '\n\nNeither a cooldown request nor a withdrawal proves a sale.';
        const cutoff = amount(100 * THRESHOLDS.exits7d.good) + '%';
        body += '\n\nThe bot closes this issue when a fresh reading shows VVV entering cooldown over seven days at ' +
          cutoff + ' or less of ending staked supply.\n\n[How to verify](https://github.com/provatidis/vvvwatch#staking-exits)';
      }
      journal.issues[incident] = {title, body, open: check.state !== 'healthy'};
      if (check.state === 'healthy') incident = null;
    }
    journal.states[check.id] = {state: check.state, incident};
  }

  // On initial load, seed the cursor without posting the backfill as new activity.
  function events(group, source, items, record) {
    if (!source?.ok) return;
    const cursor = journal.cursors[group];
    if (cursor) for (const item of items) {
      if (item.date > cursor && item.date <= source.asOf) record(item);
    }
    journal.cursors[group] = source.asOf;
  }
  events('monthly', sources.buybacks ?? sources.burns, snapshot.buybacks.cycles, cycle => {
    const index = snapshot.buybacks.cycles.indexOf(cycle);
    const previous = snapshot.buybacks.cycles[index - 1];
    const usd = burnValueUsd(cycle), previousUsd = burnValueUsd(previous);
    const ratio = usd != null && previousUsd != null ? usd / previousUsd : null;
    const up = ratio >= THRESHOLDS.monthlyBurn.raised;
    journal.issues['burn-' + cycle.tx] = record(
      (up ? 'Monthly burn value rose ' + Math.round((ratio - 1) * 100) + '%' : 'Monthly VVV burn') + ' · ' + cycle.date,
      cycle.burnedVvv.toLocaleString('en-US') + ' VVV retired.' +
        (usd == null ? ' Burn-block valuation is pending.' : ' Estimated value at the burn block was $' + Math.round(usd).toLocaleString('en-US') + '.') +
        (cycle.verified ? ' The Safe spent ' + cycle.spentUsdc.toLocaleString('en-US') + ' USDC during the cycle.' : '') +
        '\n\n[Base transaction](https://basescan.org/tx/' + cycle.tx + ')');
  });
  const groups = new Map();
  events('rules', sources.protocol, snapshot.rules.changes ?? [], event => {
    if (!groups.has(event.date)) groups.set(event.date, []);
    groups.get(event.date).push(event);
  });
  for (const [date, changes] of groups) {
    const lines = changes.map(change => {
      const tx = change.tx ? ' ([transaction](https://basescan.org/tx/' + change.tx + '))' : '';
      return '- ' + change.id + ': ' + JSON.stringify(change.from) + ' → ' + JSON.stringify(change.to) + tx;
    });
    journal.issues['rules-' + date] = record('Venice rule changes · ' + date, lines.join('\n'));
  }
  planEvidenceAlerts(journal, snapshot);
  planGaps(journal, snapshot);
  return journal;
}
