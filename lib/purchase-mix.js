import { SALES } from './config.js';
import { completeDays } from './format.js';

// Only attribute growth when list prices reconcile every day and the full window.
function mix(rows, expected) {
  const products = Object.values(SALES.products);
  let total = 0, credits = 0;
  for (const row of rows) {
    let daily = 0;
    for (const product of products) {
      const count = row[product.id];
      if (!Number.isSafeInteger(count) || count < 0) return null;
      const value = count * product.price;
      daily += value;
      if (product.kind === 'credits') credits += value;
    }
    if (daily !== row.estimatedUsd) return null;
    total += daily;
  }
  return total === expected ? {credits, subscriptions: total - credits} : null;
}

export function creditPurchaseShare(sales) {
  const w = sales?.window30;
  if (!(w?.estimatedUsd > 0) || !Array.isArray(sales.days)) return null;
  const rows = completeDays(sales.days, w.end, 30);
  if (!rows.length || rows[0].date !== w.start) return null;
  const amounts = mix(rows, w.estimatedUsd);
  return amounts ? amounts.credits / w.estimatedUsd : null;
}

export function weeklyPurchaseChange(sales) {
  const w = sales?.window7;
  if (!w || w.end !== sales.window30?.end || !Array.isArray(sales.days)) return null;
  const days = completeDays(sales.days, w.end, 14);
  if (!days.length || days[7].date !== w.start) return null;
  const previous = mix(days.slice(0, 7), w.priorEstimatedUsd);
  const current = mix(days.slice(7), w.estimatedUsd);
  if (!current || !previous?.credits || !previous.subscriptions) return null;
  return {credits: current.credits / previous.credits - 1, subscriptions: current.subscriptions / previous.subscriptions - 1};
}
