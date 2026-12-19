// Arithmetic for the "For holders" section. Pure functions: no DOM, no network.
// The formulas follow StakingV2 on Base (_updateGlobalReward, getDiemAmountOut, burnDiem).
// They describe the settings and prices in one snapshot.

const finite = Number.isFinite;

// Simple yearly staking rates in VVV. Emissions are split by sVVV balance; locked sVVV
// keeps (1 - venicePctLocked) of its share and the rest is minted to Venice's treasury.
export function stakingYields(values, supply) {
  const {emissionRatePerYear: E, venicePct, venicePctLocked} = values ?? {};
  const staked = supply?.staked;
  if (![E, venicePct, venicePctLocked, staked].every(finite) || staked <= 0 || E < 0) return null;
  const aprU = E * (1 - venicePct) / staked;
  return {aprU, aprL: aprU * (1 - venicePctLocked)};
}

const DAY_MS = 86_400_000;
const isDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '');

// Emission cuts Venice has announced and the contract does not show yet, oldest first.
function pendingCuts(snapshot) {
  const steps = snapshot?.rules?.scheduledEmissions?.steps;
  return (Array.isArray(steps) ? steps : [])
    .filter(step => isDay(step?.date) && finite(step.rate) && step.rate >= 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}

// This scenario uses the observed contract setting and the recent burn pace.
// The ledger separately reports what was actually minted over each period.
function settings(snapshot) {
  const rules = snapshot?.rules;
  return rules?.asOf && rules.asOf !== snapshot.lastDay ? null : rules?.values;
}

function full90(window, end) {
  return isDay(end) && window?.end === end && isDay(window.start) &&
    Date.parse(end) - Date.parse(window.start) === 89 * DAY_MS;
}

function annualBurns(snapshot) {
  const w = snapshot?.supply?.windows?.[90];
  return full90(w, snapshot?.lastDay) && finite(w.burned) && w.burned >= 0 ? w.burned * 365 / 90 : null;
}

export function coverAtRate(snapshot, rate) {
  const burned = annualBurns(snapshot);
  return finite(burned) && finite(rate) && rate > 0 ? burned / rate : null;
}

export function emissionOutlook(snapshot) {
  const values = settings(snapshot);
  return pendingCuts(snapshot).map(step => ({
    ...step,
    aprU: stakingYields({...values, emissionRatePerYear: step.rate}, snapshot.supply)?.aprU ?? null,
    cover: coverAtRate(snapshot, step.rate)
  }));
}

// Average emission rate over a holding period as a multiple of today's rate, if each announced
// cut happens on time. Never invent a new effective date for a missed cut.
export function scheduledRateFactor(steps, currentRate, fromMs, years) {
  if (!finite(currentRate) || currentRate <= 0 || !finite(fromMs) || !finite(years) || years <= 0) return 1;
  const end = fromMs + years * 365 * DAY_MS;
  let at = fromMs, rate = currentRate, total = 0;
  for (const step of steps ?? []) {
    const when = Date.parse(step.date + 'T00:00:00Z');
    if (step.overdue || !finite(when) || when < at || when >= end ||
        !finite(step.rate) || step.rate < 0 || step.rate >= rate) continue;
    total += rate * (when - at);
    at = when;
    rate = step.rate;
  }
  return rate === currentRate ? 1 : (total + rate * (end - at)) / (currentRate * (end - fromMs));
}

// Change in a holding's share of effective supply over a year, given its own growth and supply growth g.
export const shareChange = (growth, g) => finite(growth) && finite(g) && g > -1 ? (1 + growth) / (1 + g) - 1 : null;

// Validate at snapshot creation, just as the collector does. Reading the same
// snapshot tomorrow changes its age label, never its arithmetic.
function observedValue(value, timestamp, capturedAt) {
  if (!finite(value) || value <= 0 || typeof timestamp !== 'string') return null;
  const age = capturedAt - Date.parse(timestamp);
  return age >= -300_000 && age <= DAY_MS ? value : null;
}

export function freshPrice(quote, capturedAt = Date.now()) {
  return observedValue(quote?.usd, quote?.asOf, capturedAt);
}

export function marketReadings(s, now = Date.now()) {
  const capturedAt = s?.generatedAt === undefined ? now : Date.parse(s.generatedAt);
  const reading = s?.supply?.circulating;
  return {
    pVVV: freshPrice(s?.prices?.vvv, capturedAt),
    pDIEM: freshPrice(s?.prices?.diem, capturedAt),
    circulating: observedValue(reading?.vvv, reading?.observedAt, capturedAt)
  };
}

function verifiedSafeTotal(snapshot, window) {
  const treasury = snapshot?.treasury;
  const closeDate = snapshot?.lastDay ?? window?.end;
  const closeBlock = snapshot?.evidence?.endBlock ?? window?.endBlock;
  if (!closeDate || treasury?.walletsAsOf !== closeDate || !Number.isSafeInteger(closeBlock) ||
      treasury.walletsBlock !== closeBlock || snapshot.sources?.wallets?.ok === false) return null;
  // The collector clears this total if any of the three required Safes fails verification.
  return finite(treasury.trackedSafeTotal) && treasury.trackedSafeTotal >= 0 ? treasury.trackedSafeTotal : null;
}

export function holderValue(snapshot, now = Date.now()) {
  return valuation(snapshot, marketReadings(snapshot, now));
}

// Never combine an older purchase period with the latest supply close. The
// purchase-linked component is independent of any delay pricing a Safe burn.
export function purchaseBurns(snapshot) {
  const w = snapshot?.sales?.window90;
  const supply = snapshot?.supply?.windows?.[90];
  const current = key => snapshot.sources?.[key]?.ok === true && snapshot.sources[key].asOf === snapshot.lastDay;
  if (!full90(w, snapshot?.lastDay) || w.days !== 90 || !supply?.burnAttribution ||
      supply.start !== w.start || supply.end !== w.end || !['protocol','burns','sales'].every(current) ||
      !finite(w.estimatedUsd) || w.estimatedUsd <= 0 || !finite(w.programmaticBurnShare)) return null;
  return current('buybacks') ? w : {...w, monthlyBurnUsd:null, totalBurnShare:null};
}

function valuation(snapshot, {pVVV: price, circulating}) {
  const w = snapshot?.supply?.windows?.[90];
  const effective = snapshot?.supply?.effective;
  const supplyShare = amount => finite(amount) && amount >= 0 && finite(effective) && effective > 0 ? amount / effective : null;
  // Market multiples continue to use the 30-day purchase pace.
  const period = snapshot?.sales?.window30;
  const salesEnd = /^\d{4}-\d{2}-\d{2}$/.test(period?.end) ? period.end : null;
  const sales = salesEnd && finite(period.annualizedUsd) ? period.annualizedUsd : null;
  const tracked = verifiedSafeTotal(snapshot, w);
  const mvAll = price && effective > 0 ? effective * price : null;
  const mvExVenice = mvAll !== null && tracked !== null && tracked <= effective ? (effective - tracked) * price : null;
  return {
    burnRate: supplyShare(annualBurns(snapshot)),
    emitRate: supplyShare(settings(snapshot)?.emissionRatePerYear),
    salesEnd,
    salesShare: purchaseBurns(snapshot)?.totalBurnShare ?? null,
    circulating, mvAll, mvExVenice,
    circulatingMultiple: price && circulating && sales > 0 ? price * circulating / sales : null,
    psAll: mvAll !== null && sales > 0 ? mvAll / sales : null,
    psExVenice: mvExVenice !== null && sales > 0 ? mvExVenice / sales : null,
    tracked
  };
}

function curvePoints(curve) {
  return (Array.isArray(curve) ? curve : [])
    .filter(p => finite(p?.supply) && finite(p?.rate) && p.supply > 0 && p.rate > 0)
    .sort((a, b) => a.supply - b.supply);
}

// sVVV per DIEM for the next DIEM minted at this supply (the bucket whose upper bound is above it).
export function currentMintRate(supply, curve) {
  if (!finite(supply) || supply < 0) return null;
  return curvePoints(curve).find(p => supply < p.supply)?.rate ?? null;
}

// sVVV needed to mint n DIEM from the given supply: each curve bucket charges its own rate
// for the DIEM minted inside it, as getDiemAmountOut does. Null when n runs past the curve.
export function svvvForDiem(n, supply, curve) {
  if (!(finite(n) && n > 0 && finite(supply) && supply >= 0)) return null;
  let at = supply, left = n, need = 0;
  for (const p of curvePoints(curve)) {
    if (at >= p.supply) continue;
    const take = Math.min(p.supply - at, left);
    need += take * p.rate;
    left -= take;
    at += take;
    if (left <= n * 1e-12) return need;
  }
  return null;
}

// Mint n DIEM and either use the credits or sell the DIEM. Prices may be null: token figures still work.
export function diemTradeoff({n, usePerDay, years, supply, curve, aprU, aprL, pVVV = null, pDIEM = null,
  priorDiem = 0, priorLocked = 0, rateFactor = 1}) {
  const svvv = svvvForDiem(n, supply, curve);
  if (svvv === null || !finite(years) || years <= 0 || !finite(usePerDay) || usePerDay < 0 || usePerDay > 1) return null;
  if (!finite(priorDiem) || !finite(priorLocked) || priorDiem < 0 || priorLocked < 0 ||
      (priorDiem === 0) !== (priorLocked === 0)) return null;
  // burnDiem releases the fraction of the wallet's pooled collateral represented by the DIEM burned.
  const collateral = priorLocked + svvv;
  const debt = priorDiem + n;
  const unlocked = collateral * (n / debt);
  const remainingLocked = collateral * (priorDiem / debt);
  const rateAvg = svvv / n;
  const rateNow = currentMintRate(supply, curve);
  const gap = finite(aprU) && finite(aprL) ? Math.max(0, aprU - aprL) : null;
  // The gap scales with the emission rate, so announced cuts shrink it over the holding period.
  const factor = finite(rateFactor) && rateFactor > 0 ? rateFactor : 1;
  const gapAvg = gap === null ? null : gap * factor;
  const forgoneVVV = gapAvg === null ? null : svvv * gapAvg * years;
  const lockedUsd = pVVV ? svvv * pVVV : null;
  const forgoneUsd = pVVV && forgoneVVV !== null ? forgoneVVV * pVVV : null;
  const creditsUsd = n * usePerDay * 365 * years;
  const saleUsd = pDIEM ? n * pDIEM : null;
  const buybackTotal = saleUsd !== null && forgoneUsd !== null ? saleUsd - forgoneUsd : null;
  return {
    svvv, rateAvg, rateNow, unlocked, remainingLocked,
    crossesStep: finite(rateNow) && rateAvg > rateNow * (1 + 1e-9),
    gap, rateFactor: factor, forgoneVVV, lockedUsd, forgoneUsd, creditsUsd,
    creditsNet: forgoneUsd !== null ? creditsUsd - forgoneUsd : null,
    saleUsd, buybackTotal,
    buybackEach: buybackTotal !== null ? buybackTotal / n : null,
    parity: pVVV && pDIEM ? pDIEM / (rateAvg * pVVV) : null,
    breakEvenUse: pVVV && gapAvg !== null ? gapAvg * rateAvg * pVVV / 365 : null
  };
}

// Everything the section shows that doesn't depend on the reader's inputs.
export function holderSummary(snapshot, now = Date.now()) {
  const values = settings(snapshot);
  const readings = marketReadings(snapshot, now);
  const yields = stakingYields(values, snapshot?.supply);
  const value = valuation(snapshot, readings);
  const g = finite(value.emitRate) && finite(value.burnRate) ? value.emitRate - value.burnRate : null;
  return {
    yields,
    g: finite(g) ? g : null,
    share: {
      unstaked: shareChange(0, g),
      staked: yields ? shareChange(yields.aprU, g) : null,
      locked: yields ? shareChange(yields.aprL, g) : null
    },
    cooldownDays: finite(values?.cooldown) ? values.cooldown / 86400 : null,
    lockedKeeps: finite(values?.venicePctLocked) ? 1 - values.venicePctLocked : null,
    outlook: emissionOutlook(snapshot),
    // Holding periods start at the close of the last complete day, so the page and the build agree.
    cutsFrom: isDay(snapshot?.lastDay) ? Date.parse(snapshot.lastDay + 'T00:00:00Z') + DAY_MS : null,
    value,
    pVVV: readings.pVVV,
    pDIEM: readings.pDIEM
  };
}
