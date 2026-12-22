import { DIEM, EMISSION_SCHEDULE, REPORTED_REVENUE, THRESHOLDS, VENICE } from './config.js';
import { alertEvidence } from './alert-evidence.js';
import { burnValueUsd } from './burn-value.js';
import { burnCoverContext, matchBuybackBurns } from './burn-cover.js';
import { creditOfferNote, monthlyPurchaseChange, purchaseGap } from './purchase-mix.js';
import { stakingExits } from './staking-exits.js';

const DAY = 86_400_000;
export const dayOffset = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);
const finite = Number.isFinite;
const daysBetween = (start, end) => (Date.parse(end) - Date.parse(start)) / DAY;
const sum = (rows, key) => rows.every(row => finite(row[key])) ? rows.reduce((n, row) => n + row[key], 0) : null;
const difference = (a, b) => finite(a) && finite(b) && b > 0 ? a / b - 1 : null;
const pct = n => (100 * n).toFixed(1).replace('-', '−') + '%';
const whole = n => Math.round(n).toLocaleString('en-US');
const movement = n => n > 0 ? 'rose '+pct(n) : n < 0 ? 'fell '+pct(-n) : 'was unchanged';

// Announced cuts the contract does not show yet. A step whose date has closed without the
// change is marked overdue instead of being assumed. The contract stores a rate per second, so its
// annual value can sit a fraction of a VVV above or below the announced figure.
export function scheduledEmissions(currentRate, lastDay, schedule = EMISSION_SCHEDULE) {
  if (!finite(currentRate) || !/^\d{4}-\d{2}-\d{2}$/.test(lastDay ?? '') || lastDay < schedule.announced) return null;
  const steps = schedule.steps.filter(step => currentRate - step.rate >= 1)
    .map(step => ({date: step.date, rate: step.rate, ...(step.date <= lastDay ? {overdue: true} : {})}));
  return steps.length ? {announced: schedule.announced, sourceLabel: schedule.sourceLabel, sourceUrl: schedule.sourceUrl, steps} : null;
}

export function contiguous(rows) {
  if (!rows.length) return false;
  return rows.every((row, i) => /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
    (!i || dayOffset(rows[i - 1].date, 1) === row.date));
}

const longDate = day => new Date(day + 'T00:00:00Z').toLocaleDateString('en-GB',
  {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});

// Each day's row carries the closing parameters, so a change shows on the first day with the new rate.
export function rateSteps(rows) {
  const steps = [];
  for (let i = 1; i < rows.length; i++) {
    const from = rows[i - 1].parameters?.emissionRatePerYear, to = rows[i].parameters?.emissionRatePerYear;
    if (finite(from) && finite(to) && Math.abs(to - from) >= 1) steps.push({date: rows[i].date, from, to});
  }
  return steps;
}

export function rateStepText(steps) {
  if (!steps.length) return '';
  const verb = steps.every(s => s.to < s.from) ? 'was cut' : steps.every(s => s.to > s.from) ? 'was raised' : 'changed';
  const parts = steps.map((s, i) => (i ? '' : 'from ' + whole(s.from) + ' ') + 'to ' + whole(s.to) + ' VVV on ' + longDate(s.date));
  const joined = parts.length === 1 ? parts[0] : parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1);
  return ' During the 90-day window, the scheduled annual issuance rate ' + verb + ' ' + joined + '.';
}

export function grade(value, threshold) {
  if (!finite(value)) return 'pending';
  if (threshold.lowerIsBetter) return value <= threshold.good ? 'healthy' : value <= threshold.watch ? 'watch' : 'alert';
  return value >= threshold.good ? 'healthy' : value >= threshold.watch ? 'watch' : 'alert';
}

const mintFields = ['mintVenice', 'mintStakers', 'mintOther'];
const burnFields = ['burnSales', 'burnMonthly', 'burnOther'];

function attributionTotals(rows, keys) {
  return Object.fromEntries(keys.map(key => [key, sum(rows, key)]));
}

function hasIssuanceAttribution(day) {
  if (day.flowsVerified !== true || !mintFields.every(key => finite(day[key]) && day[key] >= 0)) return false;
  const emitted = day.mintVenice + day.mintStakers + day.mintOther;
  // The protocol collector reconciles in wei before exporting the three displayed token amounts.
  return Math.abs(emitted - day.dailyMinted) <= 4 * Number.EPSILON * Math.max(1, day.dailyMinted);
}

function hasBurnAttribution(day, matched) {
  if (!matched || !day.blockHash || day.blockHash !== matched.blockHash ||
      day.fromBlock !== matched.fromBlock || day.toBlock !== matched.toBlock ||
      !burnFields.every(key => finite(matched[key]) && matched[key] >= 0)) return false;
  const raw = matched.raw;
  if (!raw || !['salesVvv','monthlyVvv','otherVvv','balanceChangeVvv','openingUsdc','incomingUsdc',
      'closingUsdc','recognizedUsdc','unknownUsdc'].every(key => typeof raw[key] === 'string' && /^\d+$/.test(raw[key]))) return false;
  return raw.balanceChangeVvv === day.raw?.dailyBurned &&
    BigInt(raw.salesVvv) + BigInt(raw.monthlyVvv) + BigInt(raw.otherVvv) === BigInt(raw.balanceChangeVvv) &&
    BigInt(raw.openingUsdc) + BigInt(raw.incomingUsdc) - BigInt(raw.closingUsdc) === BigInt(raw.recognizedUsdc) + BigInt(raw.unknownUsdc) &&
    [raw.salesVvv,raw.monthlyVvv,raw.otherVvv].every((value, i) => Number(value)/1e18 === matched[burnFields[i]]);
}

export function supplyWindow(rows, i, width, purchasesByDate, latestGap) {
  if (i < width - 1) return null;
  const slice = rows.slice(i - width + 1, i + 1);
  if (!contiguous(slice)) return null;
  const minted = sum(slice, 'dailyMinted');
  const burned = sum(slice, 'dailyBurned');
  if (minted === null || burned === null || minted < 0 || burned < 0) return null;
  const issuanceAttribution = slice.every(hasIssuanceAttribution) ? attributionTotals(slice, mintFields) : null;
  const purchases = purchasesByDate && slice.map(day => purchasesByDate.get(day.date));
  const prior = purchasesByDate && rows.slice(Math.max(0, i + 1 - 2 * width), i + 1 - width)
    .map(day => purchasesByDate.get(day.date));
  const burnAttribution = purchases && !latestGap && slice.every((day, index) => hasBurnAttribution(day, purchases[index])) && !purchaseGap(purchases, prior)
    ? attributionTotals(purchases, burnFields) : null;
  const net = minted - burned;
  const opening = rows[i].effective - net;
  return {start: slice[0].date, end: rows[i].date, minted, burned, net, issuanceAttribution, burnAttribution,
    ratio: minted > 0 ? burned / minted : null,
    annualized: opening > 0 ? net / opening * 365 / width : null,
    startBlock: slice[0].fromBlock - 1, endBlock: rows[i].toBlock};
}

function salesWindow(days, width, buybacks, protocolByDate, latestGap) {
  const pace = salesPace(days, width, latestGap);
  if (!pace) return null;
  const recent = days.slice(-width);
  const {estimatedUsd} = pace;
  const burnUsdc = finite(estimatedUsd) && recent.every(d => d.estimatedUsd >= 0 && d.burnUsdc >= 0)
    ? sum(recent, 'burnUsdc') : null;
  // The numerator uses each purchase's burn budget and the value retired at
  // each burn block. A missing receipt or price must never count as zero.
  const reconciled = buybacks.asOf >= pace.end &&
    recent.every(d => hasBurnAttribution(protocolByDate.get(d.date) ?? {}, d));
  const monthly = reconciled ? matchBuybackBurns(recent, buybacks.cycles).burns : null;
  const priced = monthly?.every(c => c.burnedVvv === Number(c.raw.burnedVvv) / 1e18 && finite(burnValueUsd(c)));
  const monthlyBurnUsd = priced ? monthly.reduce((n, c) => n + burnValueUsd(c), 0) : null;
  const usable = estimatedUsd > 0 && finite(burnUsdc);
  return {...pace, burnUsdc, monthlyBurnUsd,
    programmaticBurnShare:usable ? burnUsdc/estimatedUsd:null,
    totalBurnShare:usable && priced ? (burnUsdc+monthlyBurnUsd)/estimatedUsd:null};
}

// The 30-day pace takes weeks to show a change. Seven days cover each weekday once and show it sooner.
function salesPace(days, width, latestGap) {
  const recent = days.slice(-width);
  if (recent.length !== width || !contiguous(recent)) return null;
  const prior = days.slice(-2 * width, -width);
  const complete = prior.length === width && contiguous([...prior, ...recent]);
  const gap = latestGap || purchaseGap(recent, prior);
  const priorGap = complete && purchaseGap(prior, days.slice(-3 * width, -2 * width));
  const estimatedUsd = gap ? null : sum(recent, 'estimatedUsd');
  const priorEstimatedUsd = complete && !priorGap ? sum(prior, 'estimatedUsd') : null;
  const coverageNote = gap || priorGap;
  const partialDays = finite(estimatedUsd) && recent.filter(d => d.coverageNote).length;
  const priorPartialDays = finite(priorEstimatedUsd) && prior.filter(d => d.coverageNote).length;
  return {days: width, start: recent[0].date, end: recent.at(-1).date, estimatedUsd, priorEstimatedUsd,
    ...(coverageNote ? {coverageNote} : {}),
    ...(partialDays ? {partialDays} : {}), ...(priorPartialDays ? {priorPartialDays} : {}),
    change: difference(estimatedUsd, priorEstimatedUsd), annualizedUsd: finite(estimatedUsd) ? estimatedUsd * 365 / width : null};
}

// Today's estimate beside an older claim compares two different dates. The estimate for the
// 30 days ending on the claim date shows how much of the reported figure it captured.
function reportedRevenue(days, claim = REPORTED_REVENUE) {
  const then = salesPace(days.filter(day => day.date <= claim.date), 30);
  const estimate = then?.end === claim.date && !then.partialDays && finite(then.annualizedUsd) && claim.usd > 0
    ? {start: then.start, end: then.end, annualizedUsd: then.annualizedUsd, share: then.annualizedUsd / claim.usd} : null;
  return {...claim, ...(estimate ? {estimate} : {})};
}

export function makeSnapshot(protocol, burns, context, {now = new Date(), failures = []} = {}) {
  const rows = protocol.days;
  if (!contiguous(rows)) throw Error('Protocol series is empty, unsorted or has a missing date');
  const last = rows.at(-1);
  const prior = rows.at(-31);
  const lastDay = last.date;
  const yesterday = dayOffset(now.toISOString().slice(0, 10), -1);
  if (lastDay > yesterday || protocol.lastDay !== lastDay) throw Error('Invalid protocol end date');
  const observed = burns.sales.days.filter(day => day.date <= lastDay);
  if (observed.length && !contiguous(observed)) throw Error('Invalid sales dates');
  // Catch a route change on day one, before longer windows show it. Older
  // anomalies count only in proportion to their weight in each period.
  const salesDays = observed.map((day, i) => {
    const coverageNote = purchaseGap([day], observed.slice(Math.max(0, i - 7), i));
    return coverageNote ? {...day, coverageNote} : day;
  });
  const latestGap = salesDays.at(-1)?.coverageNote;
  const purchasesByDate = new Map(salesDays.map(day => [day.date, day]));
  const windows = Object.fromEntries([30, 90].map(width => [width, supplyWindow(rows, rows.length - 1, width, purchasesByDate, latestGap)]));
  if (windows[30]) {
    const previous = supplyWindow(rows, rows.length - 31, 30, purchasesByDate);
    windows[30].previous = previous;
    windows[30].priorRatio = previous?.ratio ?? null;
  }
  const history = rows.map((day, i) => ({date: day.date, minted: day.dailyMinted, burned: day.dailyBurned,
    effective: day.effective, cover30: supplyWindow(rows, i, 30)?.ratio ?? null,
    cover90: supplyWindow(rows, i, 90)?.ratio ?? null}));
  const buckets = [];
  for (const day of history) {
    if (!finite(day.minted) || !finite(day.burned)) continue;
    const month = day.date.slice(0, 7);
    if (buckets.at(-1)?.month !== month) buckets.push({month, minted: 0, burned: 0, days: 0});
    const bucket = buckets.at(-1);
    bucket.minted += day.minted;
    bucket.burned += day.burned;
    bucket.days++;
  }

  const protocolByDate = new Map(rows.map(row => [row.date, row]));
  const salesEnd = salesDays.at(-1)?.date ?? null;
  const sales = {days: salesDays, asOf: salesEnd,
    window30: salesWindow(salesDays, 30, burns.buybacks, protocolByDate, latestGap),
    window90: salesEnd === lastDay ? salesWindow(salesDays, 90, burns.buybacks, protocolByDate, latestGap) : null,
    window7: salesPace(salesDays, 7, latestGap),
    claim: reportedRevenue(salesDays),
    reference: burns.sales.reference ?? null};
  const cycles = burns.buybacks.cycles.filter(cycle => cycle.date <= lastDay).sort((a, b) => a.block - b.block);
  const buybacks = {...burns.buybacks, cycles, asOf: burns.buybacks.asOf};
  const sources = {
    protocol: {asOf: lastDay, ok: !failures.includes('protocol') && lastDay === yesterday},
    burns: {asOf: burns.lastDay, ok: !failures.includes('burns') && burns.lastDay === yesterday},
    sales: {asOf: sales.asOf, ok: !failures.includes('burns') && sales.asOf === yesterday},
    buybacks: {asOf: buybacks.asOf, ok: !failures.includes('burns') && !failures.includes('buybacks') &&
      buybacks.asOf === yesterday && lastDay === yesterday}
  };
  const checks = [];
  function check(id, title, value, state, text, source = 'protocol', details) {
    checks.push({id, title, value: finite(value) ? value : null,
      state: sources[source].ok ? state : 'stale', text, ...(details ? {details} : {})});
  }
  const cover = windows[90]?.ratio;
  const coverText = burnCoverContext(windows);
  // Include the day before the window so a change on its first day is listed.
  const rateContext = windows[90] ? rateStepText(rateSteps(rows.slice(-Math.min(rows.length, 91)))) : '';
  check('cover', 'Burn cover', cover, grade(cover, THRESHOLDS.burnCover90d),
    coverText.level + (finite(cover) ? ' Burns retired '+whole(windows[90].burned)+' VVV against '+whole(windows[90].minted)+' VVV minted.' : '') + rateContext);
  const trend = sales.window30?.change;
  const split = monthlyPurchaseChange(sales), offerNote = creditOfferNote(sales.window30);
  const salesDay = salesDays.at(-1);
  const coverageNote = latestGap || sales.window30?.coverageNote;
  const partial = sales.window30?.partialDays || sales.window30?.priorPartialDays;
  const confirmedPause = salesDay && !latestGap && salesDay.confirmedBurnEvents === 0 && salesDay.unknown === 0 &&
    salesDay.unpairedPoolBurns === 0 && salesDay.raw.recognizedUsdc === '0' && salesDay.raw.unknownUsdc === '0';
  check('sales', 'Signup and credit purchases', trend, confirmedPause ? 'alert' : grade(trend, THRESHOLDS.paidUse30d),
    confirmedPause ? 'No matched purchase burns in the latest complete day.' :
      coverageNote ? coverageNote + ' A wallet or routing change could affect matching.' : finite(trend)
      ? 'Estimated purchase value ' + movement(trend) + ' versus the preceding 30 days.' +
        (split ? ' Credit value ' + movement(split.credits) + ' and subscription value ' + movement(split.subscriptions) + '.' : '') +
        (offerNote ? ' ' + offerNote : '') +
        (partial ? ' Some days had incomplete matching, so the comparison is approximate.' : '')
      : 'Needs two comparable 30-day windows of matched purchase burns.', 'sales');
  const latestCycle = cycles.at(-1), priorCycle = cycles.at(-2);
  const retiredUsd = burnValueUsd(latestCycle);
  const burnChange = difference(retiredUsd, burnValueUsd(priorCycle));
  const age = latestCycle ? daysBetween(latestCycle.date, lastDay) : null;
  const limits = THRESHOLDS.monthlyBurn;
  let monthlyState = grade(finite(burnChange) ? 1 + burnChange : null, limits);
  if (finite(age) && age > limits.watchDays) monthlyState = 'alert';
  else if (finite(age) && age > limits.goodDays && monthlyState !== 'alert') monthlyState = 'watch';
  let monthlyText = 'Awaiting a verified buyback burn.';
  if (latestCycle) {
    const burnDate = new Date(latestCycle.date + 'T00:00:00Z').toLocaleDateString('en-GB',
      {day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
    monthlyText = 'The Safe retired ' + whole(latestCycle.burnedVvv) + ' VVV on ' + burnDate + '.';
    if (finite(retiredUsd)) monthlyText += ' Estimated burn value was $' + whole(retiredUsd) + '.';
    if (finite(burnChange)) monthlyText += burnChange === 0 ? ' Burn value was unchanged from the previous cycle.' :
      ' Burn value ' + (burnChange > 0 ? 'rose ' : 'fell ') + pct(Math.abs(burnChange)) + ' from the previous cycle.';
    else monthlyText += ' A value comparison needs prices at both burn blocks.';
    if (age > limits.goodDays) monthlyText += ' The last burn was ' + age + ' days ago.';
  }
  if (!sources.buybacks.ok) {
    monthlyText = 'Waiting for the buyback ledger to catch up.' +
      (latestCycle ? ' The last verified burn was on ' + longDate(latestCycle.date) + '.' : '');
  }
  check('monthly', 'Monthly buyback', burnChange, monthlyState, monthlyText, 'buybacks');
  const exits = stakingExits(rows);
  check('exits', 'Staking exits', exits.value, grade(exits.value, THRESHOLDS.exits7d),
    exits.text, 'protocol', exits.details);
  const lockChange = difference(last.locked, prior?.locked);
  check('diem', 'DIEM collateral', lockChange, grade(lockChange, THRESHOLDS.diemLock30d), finite(lockChange)
    ? 'Staked VVV locked for DIEM ' + movement(lockChange) + ' over 30 days.'
    : 'Needs 30 days of collateral history.');
  const holdings = row => row && [row.veniceVvv, row.veniceSvvv, row.veniceCooldown].every(finite)
    ? row.veniceVvv + row.veniceSvvv + row.veniceCooldown : null;
  const mintedToSafe = rows.length >= 31 ? sum(rows.slice(-30), 'mintVenice') : null;
  const treasuryChange = finite(mintedToSafe) && finite(holdings(last)) ? difference(holdings(last) - mintedToSafe, holdings(prior)) : null;
  const walletSet = context.wallets;
  if (Object.hasOwn(context, 'wallets')) {
    sources.wallets = {asOf:walletSet?.asOf ?? null,ok:sources.protocol.ok && !failures.includes('wallets') && walletSet?.asOf===lastDay};
    const change = walletSet?.trackedSafeChange30;
    check('trackedSafes','Tracked Safe holdings',change,grade(change,THRESHOLDS.veniceVvv30d),finite(change)
      ? 'Holdings across the control, incentive and liquidity Safes ' + movement(change) + ' in 30 days after direct emissions.'
      : 'A grade needs both closing balances, confirmed shared signers and 30 days of verified mint events.', 'wallets');
  } else {
    check('venice','Control Safe holdings',treasuryChange,grade(treasuryChange,THRESHOLDS.veniceVvv30d),finite(treasuryChange)
      ? 'Holdings ' + movement(treasuryChange) + ' in 30 days after direct emissions.'
      : 'A grade needs 30 days of verified flows.');
  }
  const scheduled = scheduledEmissions(protocol.rules?.values?.emissionRatePerYear, lastDay);
  const rules = {...protocol.rules, policy: protocol.policy ?? [], ...(scheduled ? {scheduledEmissions: scheduled} : {})};
  return {schemaVersion: 1, generatedAt: now.toISOString(), lastDay, sources, checks,
    alertEvidence: alertEvidence(rows, purchasesByDate),
    vesting: context.vesting ?? null,
    supply: {effective: last.effective, circulating: context.circulating ?? null, staked: last.staked, locked: last.locked, windows, history, buckets},
    evidence: {startBlock30: windows[30]?.startBlock ?? null, startBlock90: windows[90]?.startBlock ?? null, endBlock: last.toBlock},
    diem: {supply: last.diemSupply, deposited: last.diemStaked, locked: last.locked, mintRate: last.mintRate,
      target: DIEM.target, change30: lockChange, utilization: context.utilization, annualCreditRatio: context.prices?.diem?.usd > 0 ? 365 / context.prices.diem.usd : null},
    treasury: {address: VENICE.controlSafe, vvv: last.veniceVvv, svvv: last.veniceSvvv, cooldown: last.veniceCooldown,
      wallets:walletSet?.wallets ?? [],walletsAsOf:walletSet?.asOf ?? null,walletsBlock:walletSet?.block ?? null,
      walletsStartBlock:walletSet?.startBlock ?? null,trackedSafeTotal:walletSet?.trackedSafeTotal ?? null,
      trackedSafeChange30:walletSet?.trackedSafeChange30 ?? null},
    rules, sales, buybacks, prices: context.prices};
}
