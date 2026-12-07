import { CHAIN, VVV } from './config.js';
import { DAY, date, utcMidnight } from './format.js';
import { readFinalizedBurns } from './intraday-burns.js';

export const POLL_INTERVAL = 5 * 60_000;

// Each date is the last fully covered UTC day. The earlier close bounds the shared ledger.
export function buybackCloseTime(snapshot) {
  const days = [snapshot?.lastDay, snapshot?.buybacks?.asOf];
  if (!days.every(day => /^\d{4}-\d{2}-\d{2}$/.test(day))) return 0;
  const close = Math.min(...days.map(utcMidnight)) + DAY;
  return Number.isFinite(close) ? close : 0;
}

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
  if (!events.length) return '';
  const rows = events.map(event => {
    const iso = new Date(event.timestamp * 1000).toISOString();
    return '<li><strong>' + tokenAmount(event.amount) + ' VVV burned</strong> · <time datetime="' + iso + '">' +
      date(iso.slice(0, 10)) + ' at ' + iso.slice(11, 19) + ' UTC</time> · <a href="' +
      CHAIN.explorerTx + event.tx + '">View transaction ↗</a></li>';
  });
  const error = unavailable ? '<p class="fine">The latest intraday check is unavailable. The burn shown here is finalized.</p>' : '';
  return '<h3>Finalized on Base</h3><ul>' + rows.join('') +
    '</ul><p class="fine">Cycle spending and valuation follow in the daily buyback ledger.</p>' + error;
}

// Keep intraday evidence until the daily cycle actually carries its transaction.
export function createBurnWatch({afterBlock, closeTime, show, refreshLedger, read = readFinalizedBurns, now = Date.now}) {
  let cursor = afterBlock, dailyBlock = afterBlock, busy = false, unavailable = false, lastRefresh = 0;
  const pending = new Map(), recorded = new Set();
  function display() {
    show([...pending.values()].sort((a, b) => b.block - a.block || a.tx.localeCompare(b.tx)), unavailable);
  }
  function acceptLedger(snapshot) {
    const ledger = snapshot?.buybacks;
    const cutoff = buybackCutoff(snapshot);
    if (!cutoff || cutoff < dailyBlock || !Array.isArray(ledger?.cycles)) return false;
    const close = buybackCloseTime(snapshot);
    const changed = cutoff !== dailyBlock || close !== closeTime;
    closeTime = close;
    dailyBlock = cutoff;
    cursor = Math.max(cursor, dailyBlock);
    for (const cycle of ledger.cycles) {
      if (typeof cycle.tx !== 'string') continue;
      const tx = cycle.tx.toLowerCase();
      recorded.add(tx);
      pending.delete(tx);
    }
    display();
    return changed;
  }
  function canScan() {
    const age = now() - closeTime;
    return Number.isSafeInteger(cursor) && cursor > 0 && closeTime > 0 && age >= 0 && age <= 3 * DAY;
  }
  async function check({refresh = true} = {}) {
    if (busy) return;
    busy = true;
    try {
      const midnight = Math.floor(now() / DAY) * DAY / 1000;
      const needsDaily = !canScan() || [...pending.values()].some(e => e.timestamp < midnight);
      if (refresh && needsDaily && now() - lastRefresh >= POLL_INTERVAL) {
        lastRefresh = now();
        try {
          const snapshot = await refreshLedger(dailyBlock);
          if (snapshot) acceptLedger(snapshot);
        } catch { /* Retry the same-origin daily ledger on a later check. */ }
      }
      if (!canScan()) {
        unavailable = true;
        display();
        return;
      }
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
    } finally { busy = false; }
  }
  return {acceptLedger, check};
}
