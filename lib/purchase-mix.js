import { CREDIT_OFFERS, SALES } from './config.js';
import { DAY, completeDays, date, pct, utcMidnight } from './format.js';

const uint = v => typeof v === 'string' && /^\d+$/.test(v);

// Weigh a period by actual spend and event counts. A few unrelated pool transfers
// are common. A changed price or route can leave most activity unclassified.
export function purchaseGap(rows, prior = []) {
  if (!rows.length) return null;
  let recognized = 0n, unknown = 0n, matched = 0n, unpaired = 0n;
  let outside = 0n, nonMonthly = 0n;
  for (const row of rows) {
    const raw = row.raw;
    // Older evidence includes unpaired pool transfers in "other". That total
    // is an upper bound until every day has the separate outside-pool amount.
    const external = raw?.outsideVvv === undefined ? raw?.otherVvv : raw.outsideVvv;
    if (![raw?.recognizedUsdc, raw?.unknownUsdc, raw?.salesVvv, raw?.otherVvv, external].every(uint) ||
        BigInt(external) > BigInt(raw.otherVvv) ||
        ![row.confirmedBurnEvents, row.unpairedPoolBurns].every(v => Number.isSafeInteger(v) && v >= 0)) {
      return 'Purchase matching data is incomplete for ' + date(row.date) + '.';
    }
    outside += BigInt(external);
    nonMonthly += BigInt(raw.salesVvv) + BigInt(raw.otherVvv);
    recognized += BigInt(raw.recognizedUsdc);
    unknown += BigInt(raw.unknownUsdc);
    matched += BigInt(row.confirmedBurnEvents);
    unpaired += BigInt(row.unpairedPoolBurns);
  }
  const limit = BigInt(SALES.maxUnmatchedPct);
  function problem(missing, total, description) {
    if (100n * missing <= limit * total) return null;
    const end = date(rows.at(-1).date);
    const when = rows.length === 1 ? 'On ' + end : 'In the ' + rows.length + ' days through ' + end;
    const share = pct(Number(missing) / Number(total));
    const amount = share === limit + '%' ? 'just over ' + share : share;
    return when + ', ' + amount + ' of ' + description;
  }
  const gap = problem(unknown, recognized + unknown, 'burn-wallet spending could not be matched to known purchases.') ||
    problem(unpaired, matched + unpaired, 'pool burns had no matching purchase.');
  if (gap || outside * 100n <= limit * nonMonthly) return gap;

  // A tiny unrelated burn can be 100% of a quiet day. Compare daily volume
  // with the preceding week's mean, and longer windows with the same duration.
  const width = rows.length === 1 ? 7 : rows.length;
  if (prior.length === width && prior.every(day => uint(day?.raw?.salesVvv))) {
    const baseline = prior.reduce((total, day) => total + BigInt(day.raw.salesVvv), 0n);
    if (outside * 100n * BigInt(width) <= limit * baseline * BigInt(rows.length)) return null;
  }
  return problem(outside, nonMonthly, 'non-monthly VVV burns came from unidentified sources.');
}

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

function splitChange(sales, w, width) {
  if (!w || !Array.isArray(sales.days)) return null;
  const days = completeDays(sales.days, w.end, 2 * width);
  if (!days.length || days[width].date !== w.start) return null;
  const previous = mix(days.slice(0, width), w.priorEstimatedUsd);
  const current = mix(days.slice(width), w.estimatedUsd);
  if (!current || !previous?.credits || !previous.subscriptions) return null;
  return {credits: current.credits / previous.credits - 1, subscriptions: current.subscriptions / previous.subscriptions - 1};
}

export function weeklyPurchaseChange(sales) {
  const w = sales?.window7;
  return w && w.end === sales.window30?.end ? splitChange(sales, w, 7) : null;
}

export const monthlyPurchaseChange = sales => splitChange(sales, sales?.window30, 30);

// Credit discounts advertised in a purchase window and in the period of equal length before it.
export function creditOffers(w) {
  const start = utcMidnight(w?.start), end = utcMidnight(w?.end), length = end - start + DAY;
  const during = (from, to) => CREDIT_OFFERS.filter(offer => utcMidnight(offer.date) >= from && utcMidnight(offer.date) <= to);
  return {recent: during(start, end), prior: during(start - length, start - DAY)};
}

// List prices leave out promotions. Say which of the two compared 30-day periods had an advertised one.
export function creditOfferNote(w) {
  const {recent, prior} = creditOffers(w);
  if (!recent.length && !prior.length) return '';
  const when = !prior.length ? 'the last 30 days' : !recent.length ? 'the preceding 30 days' : 'both periods';
  return 'Venice advertised credit discounts in ' + when + '. The estimate uses list prices, so it does not reflect them.';
}
