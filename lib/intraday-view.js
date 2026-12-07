import { CHAIN, VVV } from './config.js';
import { date } from './format.js';
import { readFinalizedBurns } from './intraday-burns.js';

export function buybackCutoff(snapshot) {
  const end = snapshot?.buybacks?.endBlock, daily = snapshot?.evidence?.endBlock;
  if (!Number.isSafeInteger(end) || end <= 0) return 0;
  return Number.isSafeInteger(daily) && daily > 0 ? Math.min(end, daily) : end;
}

function tokenAmount(raw) {
  const digits = BigInt(raw).toString().padStart(VVV.decimals + 1, '0');
  const whole = BigInt(digits.slice(0, -VVV.decimals)).toLocaleString('en-US');
  const fraction = digits.slice(-VVV.decimals).replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole;
}

export function burnNotice(events, unavailable) {
  const rows = events.map(event => {
    const iso = new Date(event.timestamp * 1000).toISOString();
    return '<li><strong>' + tokenAmount(event.amount) + ' VVV burned</strong> · <time datetime="' + iso + '">' +
      date(iso.slice(0, 10)) + ' at ' + iso.slice(11, 19) + ' UTC</time> · <a href="' +
      CHAIN.explorerTx + event.tx + '">View transaction ↗</a></li>';
  });
  const error = unavailable ? '<p class="fine">The latest Base check is unavailable. Retrying while this page is open.</p>' : '';
  return (rows.length ? '<h3>Finalized on Base</h3><ul>' + rows.join('') +
    '</ul><p class="fine">Cycle spending and valuation follow in the daily buyback ledger.</p>' : '') + error;
}

// Keep intraday evidence until the daily cycle actually carries its transaction.
export function createBurnWatch({afterBlock, show, refreshLedger, read = readFinalizedBurns, now = Date.now}) {
  let cursor = afterBlock, dailyBlock = afterBlock, busy = false, unavailable = false, lastRefresh = 0;
  const pending = new Map(), recorded = new Set();
  function display() {
    show([...pending.values()].sort((a, b) => b.block - a.block || a.tx.localeCompare(b.tx)), unavailable);
  }
  function acceptLedger(snapshot) {
    const ledger = snapshot?.buybacks;
    const cutoff = buybackCutoff(snapshot);
    if (!cutoff || cutoff < dailyBlock || !Array.isArray(ledger?.cycles)) return;
    dailyBlock = cutoff;
    cursor = Math.max(cursor, dailyBlock);
    for (const cycle of ledger.cycles) {
      if (typeof cycle.tx !== 'string') continue;
      const tx = cycle.tx.toLowerCase();
      recorded.add(tx);
      pending.delete(tx);
    }
    display();
  }
  async function check() {
    if (busy || !Number.isSafeInteger(cursor) || cursor <= 0) return;
    busy = true;
    try {
      try {
        const result = await read({afterBlock:cursor});
        for (const event of result.events) {
          const tx = event.tx.toLowerCase();
          if (!recorded.has(tx)) pending.set(tx, {...event, tx});
        }
        cursor = Math.max(cursor, result.throughBlock);
        unavailable = false;
      } catch {
        unavailable = true;
      }
      display();
      const midnight = Math.floor(now() / 86_400_000) * 86_400;
      if (now() - lastRefresh >= 300_000 && [...pending.values()].some(e => e.timestamp < midnight)) {
        lastRefresh = now();
        try {
          const snapshot = await refreshLedger(dailyBlock);
          if (snapshot) acceptLedger(snapshot);
        } catch { /* The next check retries the daily handoff. */ }
      }
    } finally { busy = false; }
  }
  return {acceptLedger, check};
}
