// Section markup shared by the static build and the browser, so readers without JavaScript see the same data.
import { buybackRecap } from './buyback-recap.js';
import { burnValueUsd } from './burn-value.js';
import { burnChangeDetail, holderBurnCount } from './burn-cover.js';
import { MINDS, RULES, SALES } from './config.js';
import { creditOffers, purchaseGap, weeklyPurchaseChange } from './purchase-mix.js';
import { coverAtRate, diemTradeoff, holderSummary, marketReadings, purchaseBurns, scheduledRateFactor } from './holders.js';
import { DAY, BLANK, round, compact, pct, money, moneyShort, signed, divide, escape, date, blockLink, utcMidnight, completeDays, readingTime } from './format.js';
export const multiple = (value, digits = 2) => Number.isFinite(value) ? `${value.toFixed(digits)}×` : BLANK;
export const stamp = iso => iso ? `Through ${date(iso)} UTC` : 'Source date unavailable';
export const stale = source => source?.ok === false ? ' · last good reading' : '';
export const address = value => /^0x[0-9a-f]{40}$/i.test(value) ? `<a class="address" href="https://basescan.org/address/${value}" title="${value}">${value.slice(0,6)}…${value.slice(-4)}</a>` : BLANK;
export const txLink = (tx, label = 'Transaction ↗') => /^0x[0-9a-f]{64}$/i.test(tx) ? `<a class="evidence-link" href="https://basescan.org/tx/${tx}">${escape(label)}</a>` : BLANK;
export const datum = (label, amount, note = '', observedAt, now) => `<div class="datum"><span class="datum-label">${escape(label)}</span><strong>${escape(amount)}</strong>${note ? `<span class="datum-note">${escape(note)}${observedAt ? ' · ' + readingTime(observedAt, now) : ''}</span>` : ''}</div>`;
export const table = (headers, rows) => `<div class="table-wrap large-table"><table class="data-table"><thead><tr>${headers.map(h => `<th scope="col">${escape(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
export const details = (label, content) => `<details><summary>${escape(label)}</summary>${content}</details>`;
export const empty = text => `<p class="empty">${escape(text)}</p>`;
export const list = rows => `<dl class="summary-list">${rows.map(([k,v,cls]) => `<div${cls ? ` class="${cls}"` : ''}><dt>${escape(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
export function sourceLink(url, label) {
  try {
    const address = new URL(url);
    if (address.protocol === 'https:') return `<a href="${escape(address.href)}">${escape(label)}</a>`;
  } catch { /* Older snapshots may lack a source URL. */ }
  return escape(label);
}

function vestingHistory(s) {
  const history = s.vesting.history;
  const rows = [];
  for (const days of [30, 90]) {
    const stream = history?.windows?.[days];
    const supply = s.supply?.windows?.[days];
    if (!stream || !supply || !['start','end','startBlock','endBlock'].every(k => stream[k] === supply[k]) ||
        ![stream.unlocked,stream.withdrawn,supply.minted,supply.burned].every(Number.isFinite)) continue;
    rows.push([`${days} days`, round(stream.unlocked), round(stream.withdrawn), pct(divide(supply.burned, supply.minted + stream.unlocked))]);
  }
  if (!rows.length) return empty('Historical stream balances are unavailable for these supply windows.');
  const safe = Number.isSafeInteger(history.controlStreamCount) && history.controlStreamCount >= 0 &&
    history.controlStreamCount <= history.streamCount
    ? ` · ${round(history.controlStreamCount)} with Venice’s control Safe as sender` : '';
  return `<h4>Verified stream activity</h4><p class="fine">${round(history.streamCount)} indexed VVV streams across all senders${safe} · Through ${date(history.asOf)} UTC · Base block ${blockLink(s.evidence?.endBlock)}</p>
${table(['Window','Newly vested VVV','Withdrawn VVV','Burns ÷ (minted + vested)'],rows)}
<p class="fine">A withdrawal can include VVV that vested earlier. The percentage compares burns with new minting and newly vested VVV over the same dates.</p>`;
}

// The VeniceStats date is a month bucket. Only Sablier can establish a day.
function unlockOutlook(s, cuts, dailyIssuance) {
  const {dripCliff: cliff, history, asOf, dailyDripRate: rate} = s.vesting;
  if (!Number.isFinite(utcMidnight(cliff?.date)) || !Number.isInteger(cliff.streamCount) ||
      cliff.streamCount < 1 || !Number.isFinite(cliff.dropPct) || cliff.dropPct <= 0 || cliff.dropPct > 100) return '';
  const month = cliff.date.slice(0,7);
  const observed = Math.max(Date.parse(asOf), Date.parse(s.generatedAt) || 0, (utcMidnight(s.lastDay) + DAY) || 0);
  const groups = history?.asOf === s.lastDay && Array.isArray(history?.controlExpiries)
    ? history.controlExpiries.filter(group => typeof group?.date === 'string' && group.date.slice(0,7) === month) : [];
  const group = groups.length === 1 && groups[0].streamCount === cliff.streamCount ? groups[0] : null;
  const lastEnd = Date.parse(group?.lastEndUtc);
  const end = Number.isFinite(lastEnd) && new Date(lastEnd).toISOString().slice(0,10) === group.date ? group.date : null;
  const currentMonth = new Date(observed).toISOString().slice(0,7);
  if (end ? lastEnd <= observed : month < currentMonth) return '';
  const monthLabel = new Date(cliff.date).toLocaleDateString('en-GB', {month:'long',year:'numeric',timeZone:'UTC'});
  if (!end && month === currentMonth) {
    // The change might already have happened. Don't apply the projected drop a second time.
    const streams = cliff.streamCount === 1 ? '1 stream' : round(cliff.streamCount) + ' streams';
    return `<p class="holders-lead">VeniceStats lists ${streams} ending in ${monthLabel}. The exact date is unconfirmed, so the change may already have happened.</p>`;
  }
  const when = end ? 'on ' + date(end) : 'in ' + monthLabel;
  const count = cliff.streamCount === 1 ? '1 stream is' : round(cliff.streamCount) + ' streams are';
  const headline = `${count} scheduled to end ${when}. VeniceStats estimates daily unlocks will fall about ${round(cliff.dropPct)}%.`;
  const lines = [];
  if (Number.isFinite(dailyIssuance) && Number.isFinite(rate) && rate > 0) {
    const after = rate * (1 - cliff.dropPct / 100);
    const reduction = daily => pct(1 - (after + daily) / (rate + dailyIssuance), 0);
    lines.push(`At today’s issuance, daily minting and unlocks combined would fall about ${reduction(dailyIssuance)}.`);
    const pending = cuts.filter(cut => !cut.overdue && cut.date > s.lastDay && cut.rate / 365 < dailyIssuance);
    const atEnd = end && pending.filter(cut => cut.date <= end).at(-1);
    const last = pending.at(-1);
    const changes = [];
    if (atEnd) changes.push(reduction(atEnd.rate / 365) + ' lower after ' + date(end));
    if (last && (end ? last.date > end : last.date.slice(0,7) > month)) {
      changes.push(reduction(last.rate / 365) + ' lower from ' + date(last.date));
    }
    if (changes.length) lines.push('With on-time emission cuts and other unlocks held steady, that daily total would be about ' + changes.join(' and ') + ' than today.');
  }
  return `<p class="holders-lead">${headline}</p>` + (lines.length ? `<p class="fine">${lines.join(' ')}</p>` : '');
}

// `cuts` are the announced emission cuts the contract does not show yet, oldest first.
function vestingPanel(s, cuts = []) {
  const v = s.vesting;
  const title = '<h3>Vesting and unlocks</h3>';
  const source = '<a href="https://venicestats.com/vesting">VeniceStats vesting schedule</a>';
  if (!v || !Number.isFinite(Date.parse(v.asOf))) {
    return `<article class="panel wide" id="vesting">${title}<p class="fine">Vesting data is unavailable for this snapshot. See the ${source}.</p></article>`;
  }
  const rate = v.dailyDripRate;
  const annualIssuance = s.rules?.values?.emissionRatePerYear;
  const observationDay = utcMidnight(v.asOf.slice(0,10));
  const rulesDay = utcMidnight(s.rules?.asOf);
  const samePeriod = Math.abs(observationDay - rulesDay) <= DAY && s.sources?.protocol?.ok !== false;
  const dailyIssuance = samePeriod && Number.isFinite(annualIssuance) && annualIssuance >= 0 ? annualIssuance / 365 : null;
  const share = Number.isFinite(rate) && dailyIssuance !== null ? divide(rate, rate + dailyIssuance) : null;
  const scope = Number.isSafeInteger(v.totalStreams) && v.totalStreams > 0
    ? `VeniceStats reports ${round(v.totalStreams)} ${v.totalStreams === 1 ? 'stream' : 'streams'} in its vesting summary. ` : '';
  const schedule = unlockOutlook(s, cuts, dailyIssuance);
  return `<article class="panel wide" id="vesting"><div class="subhead">${title}<span class="fine">VeniceStats · ${date(v.asOf)} UTC${v.cached ? ' · last good reading' : ''}</span></div>
<p class="fine">${scope}Vesting releases previously issued VVV. Recipients can withdraw, hold, stake or sell it. An unlock leaves your share of effective supply unchanged.</p>
<div class="subgrid">${[
    datum('Scheduled unlock rate', round(rate), 'VVV per day'),
    datum('30 days at this rate', Number.isFinite(rate) ? round(rate * 30) : BLANK, 'VVV if the daily rate holds'),
    ...(share !== null ? [datum('Unlocks as share of gross inflow', pct(share), `At ${round(dailyIssuance)} VVV of scheduled issuance per day`)] : []),
    datum('Withdrawn to date', round(v.totalWithdrawn), 'VVV claimed from tracked streams')
  ].join('')}</div>${schedule}
${vestingHistory(s)}
<p class="fine">${source} · <a href="https://venicestats.com/api/vesting">Source data</a></p></article>`;
}

function chartScale(maximum) {
  const rough = Math.max(maximum,1) / 4;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1,2,2.5,5,10].find(value => value * unit >= rough) * unit;
  const count = Math.ceil(maximum / step) || 1;
  return {upper:count*step, ticks:Array.from({length:count+1},(_,i)=>i*step)};
}

function chartFrame(scale, xLabels, drawing, description, markers='') {
  const ticks = scale.ticks.map(t => `<span class="plot-tick" style="bottom:${t / scale.upper * 100}%"><span>${escape(compact(t))}</span></span>`).join('');
  const labels = xLabels.map(label=>`<span>${escape(label)}</span>`).join('');
  return `<div class="chart-frame" role="img" aria-label="${escape(description)}"><div class="plot-area" aria-hidden="true">${ticks}<svg viewBox="0 0 1000 160" preserveAspectRatio="none">${drawing}</svg>${markers}</div><div class="plot-x" aria-hidden="true">${labels}</div></div>`;
}

function lineChart(rows, series, labelStart, labelEnd, description) {
  const largest = Math.max(...rows.flatMap(row => series.map(s => row[s.key])));
  if (!Number.isFinite(largest) || !rows.length) return empty('The chart does not yet have complete observations.');
  const scale = chartScale(largest);
  const x = index => index * 1000 / Math.max(1,rows.length-1);
  const y = value => 160 - value * 160 / scale.upper;
  const lines = series.map(s => `<polyline class="chart-${s.style}" points="${rows.map((row,i) => `${x(i).toFixed(2)},${y(row[s.key]).toFixed(2)}`).join(' ')}"/>`).join('');
  return chartFrame(scale,[labelStart,labelEnd],lines,description);
}

function attribution(window) {
  if (!window) return '';
  const mint = window.issuanceAttribution;
  const burn = window.burnAttribution;
  if (!mint && !burn) {
    return '<p class="fine attribution-note">A full-period breakdown by recipient and burn program is unavailable. The totals above use onchain balances.</p>';
  }
  const entries = (heading, rows) => `<h4>${heading}</h4>${table(['Destination','VVV','Share'],rows)}`;
  const row = (label, amount, total) => [label,round(amount,2),pct(divide(amount,total))];
  const minted = mint ? entries('Issuance by recipient',[
    row('Stakers',mint.mintStakers,window.minted),
    row('Venice treasury',mint.mintVenice,window.minted),
    row('Other recipients',mint.mintOther,window.minted)
  ]) : empty('The issuance split is unavailable for this period.');
  const retired = burn ? entries('Burns by program',[
    row('Signup and credit purchases',burn.burnSales,window.burned),
    row('Monthly buybacks',burn.burnMonthly,window.burned),
    row('Other burns',burn.burnOther,window.burned)
  ]) : empty('The burn split is unavailable for this period.');
  const minds = burn && window.end >= MINDS.launched
    ? `<p class="fine table-note">Other burns include VVV burned through <a href="https://basescan.org/address/${MINDS.factory}">Venice’s Mind contracts</a>, live since ${date(MINDS.launched)}.</p>` : '';
  return details('Show issuance and burn breakdown',minted + retired + minds);
}

export function ledgerWindow(s, d) {
  const win = s.supply?.windows?.[d];
  const drivers = d === 30 ? burnChangeDetail(win) : '';
  const info = win ? `${date(win.start,false)} – ${date(win.end)} UTC` : 'Awaiting a complete window';
  const summary = `<h3>${d}-day reconciliation</h3><p class="fine">${escape(info)}</p>${list([
    ['Minted', `${round(win?.minted)} VVV`], ['Retired', `${round(win?.burned)} VVV`], ['Net supply change', `${signed(win?.net)} VVV`,'total'], ['Burn cover', pct(win?.ratio)], ['Annualized net change', signed(win?.annualized,pct)]
  ])}${drivers ? `<p class="fine attribution-note">${escape(drivers)}</p>` : ''}${attribution(win)}`;
  let mint = 0, burn = 0;
  const daily = completeDays(s.supply?.history,s.lastDay,d);
  const valid = daily.length && daily.every(r => Number.isFinite(r.minted) && Number.isFinite(r.burned));
  const running = valid ? [{date:null,minted:0,burned:0}, ...daily.map(r => { mint+=r.minted; burn+=r.burned; return {date:r.date,minted:mint,burned:burn}; })] : [];
  const plot = valid ? lineChart(running,[{key:'minted',style:'mint'},{key:'burned',style:'burn'}], date(daily[0].date,false),date(s.lastDay,false),'Cumulative VVV minted and retired over the selected window') : empty('A complete daily series is required to plot this window.');
  const trend = `<h3>Issuance against burns</h3><p class="fine">Cumulative VVV over ${d} completed days</p><div class="legend"><span><i class="sw-mint"></i>Minted</span><span><i class="sw-burn"></i>Retired</span></div>${plot}${valid ? details('Show daily amounts', table(['UTC day','Minted VVV','Retired VVV','Net VVV'],[...daily].reverse().map(r => [date(r.date),round(r.minted,2),round(r.burned,2),signed(r.minted-r.burned,v => round(v,2))]))) : ''}`;
  const ev = s.evidence || {}, start = d === 30 ? ev.startBlock30 : ev.startBlock90;
  const source = `Measured from changes in total VVV issued and the balances of the zero and dead addresses.${s.supply?.history?.[0]?.date ? ` The opening balance for this backfill is dated ${date(s.supply.history[0].date)} UTC.` : ''}${start && ev.endBlock ? ` Base blocks ${blockLink(start)} to ${blockLink(ev.endBlock)}.` : ''}`;
  const suffix = d === 90 ? '-90' : '';
  const windows = [[30, '#ledger'], [90, '#ledger-90']].map(([days, href]) =>
    `<a href="${href}"${days === d ? ' aria-current="location"' : ''}>${days} days</a>`).join('');
  return `<div class="section-head"><div><h2 id="ledger-title${suffix}">Supply <em>ledger.</em></h2><p>New VVV minted on Base and tokens permanently retired during the period.</p></div>
<nav class="seg" aria-label="Supply ledger window">${windows}</nav></div>
<div class="ledger-grid"><article class="panel" id="ledger-summary${suffix}">${summary}</article><article class="panel" id="ledger-trend${suffix}">${trend}</article></div><p class="source-note" id="ledger-source${suffix}">${source}</p>`;
}

export function buybackPanel(s) {
  const b = s.buybacks, cycles = [...(b?.cycles || [])].sort((a,c) => c.date.localeCompare(a.date) || c.block - a.block);
  if (!cycles.length) return empty('Monthly Safe inventory is unavailable in this snapshot.');
  const c = cycles[0], prev = cycles[1];
  const value = burnValueUsd(c) !== null ? c.valuation : null;
  const recap = buybackRecap(c, prev);
  const comparison = recap ? `<h4>What changed since the previous burn?</h4><p class="buyback-comparison">${escape(recap)}</p>` : '';
  const valuationSource = value ? `<p class="fine">The estimate prices retired VVV at ${money(value.priceUsd,2)} per token at Base block ${blockLink(value.block)}. It combines the <a href="https://basescan.org/address/${escape(value.pool)}">Aerodrome VVV/WETH price</a> and <a href="https://basescan.org/address/${escape(value.oracle)}">Chainlink ETH/USD price</a>.</p>` : '<p class="fine">A burn-time market price is unavailable for this cycle.</p>';
  const rows = cycles.map(cycle => [date(cycle.date),round(cycle.openingVvv,1),round(cycle.boughtVvv,1),signed(cycle.otherVvv,v=>round(v,1)),round(cycle.burnedVvv,1),money(burnValueUsd(cycle)),round(cycle.closingVvv,1),money(cycle.spentUsdc),cycle.verified ? 'Verified' : 'Partial',txLink(cycle.tx,'View ↗')]);
  return `<div class="subhead"><h3>Latest burn · ${date(c.date)}</h3><span class="fine">${escape(stamp(s.sources?.buybacks?.asOf || b.asOf)+stale(s.sources?.buybacks))}</span></div><div class="subgrid">${[
    datum('Estimated burn value',moneyShort(value?.usd),'USD at the burn block'), datum('VVV retired',round(c.burnedVvv),'Permanently removed'), datum('Spent during cycle',moneyShort(c.spentUsdc),c.verified ? 'USDC paid for VVV' : 'Attributed USDC purchases'), datum('Closing inventory',round(c.closingVvv),'VVV left in the Safe')
  ].join('')}</div>${comparison}${valuationSource}<p class="fine">${Number.isFinite(c.openingVvv) && Number.isFinite(c.boughtVvv) ? (recap ? `The Safe bought ${round(c.boughtVvv)} VVV during this cycle.` : `The Safe carried ${round(c.openingVvv)} VVV into this cycle and bought ${round(c.boughtVvv)} VVV.`) : 'Earlier Safe balances are unavailable for this cycle.'} ${txLink(c.tx,'Burn transaction ↗')}</p>${details('Show cycle ledger',table(['Burn date','Opening VVV','Bought VVV','Other net VVV','Burned VVV','Est. burn value','Closing VVV','USDC spent','Spending evidence','Evidence'],rows))}`;
}

function referencePurchases(reference, verified) {
  if (!reference?.asOf || !reference.days?.length) return '';
  const dates = verified.length ? [reference.asOf, verified.at(-1).date].sort() : [reference.asOf];
  const end = dates[0];
  const local = completeDays(verified,end,30);
  if (local.length && (local.some(day => day.coverageNote) ||
      purchaseGap(local, verified.filter(day => day.date < local[0].date).slice(-30)))) return '';
  const external = completeDays(reference.days,end,30);
  const sum = rows => rows.length === 30 && rows.every(row => Number.isFinite(row.estimatedUsd))
    ? rows.reduce((total,row) => total + row.estimatedUsd,0) : null;
  const localTotal = sum(local), externalTotal = sum(external);
  const header = '<h4>Purchases over the same 30 days</h4>';
  const source = '<a href="https://venicestats.com/burns">VeniceStats burn data</a>';
  const datesNote = external.length ? `${date(external[0].date)} – ${date(end)} UTC.` : `Through ${date(end)} UTC.`;
  const body = `${header}<p class="fine">${datesNote} VVV watch matches burn payments to retirements on Base. The VeniceStats comparison applies the same list prices to its event counts. Both estimates use public burn activity.</p>`;
  const values = localTotal !== null && externalTotal !== null ? list([
    ['VVV watch',money(localTotal)],['VeniceStats',money(externalTotal)],['VVV watch minus VeniceStats', signed(localTotal-externalTotal,money)]
  ]) : empty('A comparison needs 30 complete days from both sources.') + (externalTotal !== null ? list([['VeniceStats estimate',money(externalTotal)]]) : '');
  const last = reference.days.find(row => row.date === reference.asOf);
  const daily = last ? details('VeniceStats events on ' + date(last.date), list([
    ['Estimated purchases',money(last.estimatedUsd)], ...Object.values(SALES.products).map(p => [p.label,round(last[p.id])])
  ])) : '';
  const content = body + values + daily + `<p class="fine">${source} · reference history from ${date(reference.days[0].date)} UTC</p>`;
  return verified.length ? details('Compare with VeniceStats',content) : content;
}

function purchaseContext(sales) {
  const w = sales.window30;
  if (!w || !Number.isFinite(w.estimatedUsd)) return '';
  // The purchase check compares both periods, so its discount note needs the links for both.
  const {recent, prior} = creditOffers(w);
  const offers = [...prior, ...recent]
    .map(a => sourceLink(a.url, `up to ${pct(a.maxDiscount,0)} on ${date(a.date)}`));
  const change = weeklyPurchaseChange(sales);
  const parts = [];
  if (change) parts.push(`Last 7 days versus the week before · Credits ${signed(change.credits, pct)} · Subscriptions ${signed(change.subscriptions, pct)} at list prices.`);
  if (offers.length) parts.push(`Venice advertised credit discounts of ${offers.join(' and ')}. Onchain burns do not reveal what buyers paid at checkout.`);
  return parts.length ? `<p class="fine table-note">${parts.join(' ')}</p>` : '';
}

function burnShareNote(s) {
  const w = purchaseBurns(s);
  if (!w) {
    const days = s.sales?.days;
    if (days?.length && days.length < 90 && completeDays(days, s.lastDay, days.length).length) {
      return `${days.length} of 90 purchase days recorded`;
    }
    if (s.sales?.window90?.coverageNote && !Number.isFinite(s.sales.window90.estimatedUsd)) return 'Purchase matching incomplete';
    return 'Needs 90 verified days of purchases and burns';
  }
  if (!Number.isFinite(w.totalBurnShare)) return 'Waiting for verified monthly burns and prices';
  return w.partialDays ? 'Partial purchase coverage · 90 days' : 'Purchase-linked and monthly burns over 90 days';
}

function purchaseBurnPanel(s) {
  const w = purchaseBurns(s);
  const title = '<h4>Burns relative to estimated purchases · 90 days</h4>';
  if (!w) return title + empty(burnShareNote(s) + '.');
  const partial = w.partialDays ? ' Partial coverage. Only matched purchases count.' : '';
  const combined = Number.isFinite(w.totalBurnShare)
    ? 'Adds ' + moneyShort(w.monthlyBurnUsd) + ' in monthly burns valued at their burn blocks'
    : burnShareNote(s);
  return `${title}<p class="fine">${moneyShort(w.estimatedUsd)} in estimated purchases from ${date(w.start)} through ${date(w.end)} UTC.${partial}</p>
<div class="subgrid burn-shares">${datum('Purchase-linked burn budget',pct(w.programmaticBurnShare),moneyShort(w.burnUsdc) + ' allocated to burns')}${datum('Including monthly burns',pct(w.totalBurnShare),combined)}</div>`;
}

export function salesPanel(s) {
  const sales = s.sales, recent = [...(sales?.days || [])].sort((a,b) => a.date.localeCompare(b.date));
  const reference = referencePurchases(sales?.reference,recent);
  if (!sales || !recent.length) return empty('No verified purchase observations are available in this snapshot.') + reference;
  const w = sales.window30, week = sales.window7, latest = recent.at(-1), used = completeDays(recent,latest.date,30);
  const gap = w?.coverageNote || week?.coverageNote;
  const warning = gap ? `<p class="fine table-note"><strong>Purchase matching incomplete.</strong> ${escape(gap)} Affected estimates and comparisons are paused. Onchain balances still confirm the total VVV burned.</p>` : '';
  const partial = [w?.partialDays && `${round(w.partialDays)} of the last 30 days`,
    w?.priorPartialDays && `${round(w.priorPartialDays)} of the preceding 30 days`].filter(Boolean);
  const disclosure = partial.length ? `<p class="fine table-note"><strong>Partial coverage.</strong> Matching was incomplete on ${partial.join(' and ')}. Estimates include only matched purchases and may be low.</p>` : '';
  const month = w?.coverageNote && !Number.isFinite(w.estimatedUsd) ? '' : [
    datum('Estimated purchases',moneyShort(w?.estimatedUsd),'Matched purchases at list prices'),
    datum('Versus prior 30 days',signed(w?.change,pct),w?.coverageNote ? 'Prior period incomplete' :
      partial.length ? 'Approximate comparison' : 'Comparable completed windows'),
    datum('Annualized pace · 30 days',moneyShort(w?.annualizedUsd),'30-day estimate × 365 / 30')
  ].join('');
  // Shown only when it ends on the same day as the 30-day figure beside it.
  const weekPace = Number.isFinite(week?.annualizedUsd) && week.end === w?.end ? datum('Annualized pace · 7 days',moneyShort(week.annualizedUsd),
    '7-day estimate × 365 / 7' + (Number.isFinite(week.change) ? ` · ${signed(week.change,pct)} versus prior 7 days` : '') +
    (week.partialDays || week.priorPartialDays ? ' · Partial coverage' : '')) : '';
  const rows = recent.slice().reverse().map(day => {
    const incomplete = day.coverageNote;
    return [date(day.date), round(day.pro), round(day.proplus), round(day.max), round(day.credits),
      round(typeof day.unknown === 'object' ? day.unknown?.count : day.unknown),
      incomplete ? BLANK : money(day.estimatedUsd), incomplete ? BLANK : money(day.burnUsdc)];
  });
  const productRows = used.length && Number.isFinite(w?.estimatedUsd) ? Object.values(SALES.products).map(p => {
    const count = used.every(r=>Number.isFinite(r[p.id])) ? used.reduce((v,r)=>v+r[p.id],0) : null;
    return [escape(p.label),round(count),money(p.price),money(Number.isFinite(count)?count*p.price:null)];
  }) : [];
  const claim = sales.claim;
  const then = claim?.estimate;
  const compared = Number.isFinite(then?.annualizedUsd) && Number.isFinite(then.share)
    ? `. This page’s estimate for the 30 days ending that day is ${moneyShort(then.annualizedUsd)} a year, about ${pct(then.share,0)} of that milestone.` : '';
  const reported = claim?.date && claim?.url && claim?.label ? `<p class="fine company-claim"><strong>Reported company figure · ${date(claim.date)}</strong> ${escape(claim.label)}${compared} ${sourceLink(claim.url,'Source')}</p>` : '';
  const share = purchaseBurnPanel(s);
  const figures = month || weekPace ? `<div class="subgrid">${month}${weekPace}</div>${disclosure}` : '';
  return `<div class="subhead"><h3>Estimated purchases · 30 days</h3><span class="fine">${escape(stamp(s.sources?.sales?.asOf || sales.asOf)+stale(s.sources?.sales))}</span></div>${warning}${figures}${purchaseContext(sales)}${reported}<p class="fine">The onchain purchase backfill starts ${date(recent[0].date)} UTC. The estimate applies list prices to matched purchases. Renewals, discounts, annual billing and transactions outside the burn program limit how closely it tracks company revenue.</p>${share}${productRows.length ? details('Show product mix · 30 days',table(['Product','Events over 30d','List price','Estimated purchases'],productRows)) : ''}${details('Show daily purchase counts',table(['UTC day','Pro','Pro+','Max','Credit packs','Unknown','Estimated purchases','Burn USDC'],rows))}${reference}`;
}

// Snapshot conversion can put a contract boundary a few decimal places off its integer target.
const sameSupply = (a,b) => Math.abs(a-b) <= Math.max(1,Math.abs(a),Math.abs(b))*1e-12;
export function curveAtTarget(curve, target) {
  const points = (Array.isArray(curve) ? curve : []).filter(p => Number.isFinite(p?.supply) && p.supply > 0 && Number.isFinite(p.rate) && p.rate > 0)
    .sort((a,b) => a.supply-b.supply);
  if (!(Number.isFinite(target) && target > 0)) return {points};
  // The bracket's upper bound includes the last DIEM minted to reach it.
  const toTarget = points.find(p => p.supply > target || sameSupply(p.supply,target));
  const afterTarget = points.find(p => p.supply > target && !sameSupply(p.supply,target));
  return {points, toTarget, afterTarget};
}

function curveMarkup(curve, supply, target, currentRate) {
  const {points, toTarget, afterTarget} = curveAtTarget(curve,target);
  if (points.length < 2) return '';
  const precision = n => n >= 1e9 ? n.toExponential(3).replace('+','') : round(n,2);
  const tableOfRates = details('Show full mint schedule',table(['Supply upper bound (DIEM)','sVVV per DIEM'],points.map(p=>[round(p.supply,2),precision(p.rate)])));
  const end = points.at(-1).supply;
  if (!(Number.isFinite(supply) && supply >= 0 && supply <= end && Number.isFinite(target) && target > 0 && target <= end)) return tableOfRates;

  const current = Number.isFinite(currentRate) ? currentRate : points.find(p => p.supply > supply && !sameSupply(p.supply,supply))?.rate;
  if (!toTarget || !Number.isFinite(current)) return tableOfRates;

  const spacing = 5000;
  const low = Math.max(0,Math.floor((Math.min(supply,target)-spacing)/spacing)*spacing);
  const high = Math.min(end,Math.ceil((Math.max(supply,target)+spacing)/spacing)*spacing);
  const steps = [];
  for (let i=0;i<points.length;i++) {
    const start = Math.max(low,i ? points[i-1].supply : 0);
    const stop = Math.min(high,points[i].supply);
    if (stop > start && !sameSupply(start,stop)) steps.push({start,stop,rate:points[i].rate});
  }
  if (!steps.length) return tableOfRates;
  const scale = chartScale(Math.max(current,toTarget.rate,...steps.map(p=>p.rate)));
  const x = value => (value-low)/(high-low)*1000;
  const y = rate => (1-rate/scale.upper)*160;
  const path = steps.map((p,i) => `${i ? 'V' : 'M' + x(p.start).toFixed(2) +' '}${y(p.rate).toFixed(2)}H${x(p.stop).toFixed(2)}`).join(' ');
  function marker(value,rate,kind) {
    return `<span class="curve-guide" style="left:${x(value)/10}%"></span><i class="curve-point ${kind}" style="left:${x(value)/10}%;bottom:${rate/scale.upper*100}%"></i>`;
  }
  const markers = marker(target,toTarget.rate,'target')+marker(supply,current,'current');
  const xLabels = [compact(low),compact((low+high)/2),compact(high)];
  const plot = chartFrame(scale,xLabels,`<path class="chart-teal" d="${path}"/>`,'Linear mint curve from '+round(low)+' to '+round(high)+' DIEM outstanding, with current and policy target rates.',markers);
  const next = afterTarget && afterTarget.rate !== toTarget.rate ? ` The next DIEM above the target costs ${round(afterTarget.rate)} sVVV.` : '';
  return `<div class="curve-section"><h4>DIEM mint curve</h4><p class="fine">sVVV per DIEM minted</p><div class="curve-grid"><div>${plot}<p class="plot-caption">DIEM outstanding</p></div><div class="curve-readings"><div><span class="curve-key current"></span><span>Current supply · ${round(supply)} DIEM</span><strong>${round(current)} <small>sVVV / DIEM</small></strong></div><div><span class="curve-key target"></span><span>Policy target · ${round(target)} DIEM</span><strong>${round(toTarget.rate)} <small>sVVV / DIEM</small></strong></div></div></div><p class="fine">The target rate applies to the last DIEM minted to reach ${round(target)}.${next}</p>${tableOfRates}</div>`;
}

export function diemPanel(s, now = Date.now()) {
  const d = s.diem, u = d?.utilization;
  if (!d) return empty('DIEM contract data is unavailable.');
  const ux = u ? `<h4>Inference credit use</h4><p class="fine">Across ${round(u.days)} completed days through ${date(u.date)}, users consumed ${money(u.consumedPerDay)} of ${money(u.depositedPerDay)} in eligible daily credit on average (${pct(u.ratio)}). <a href="https://venicestats.com/diem">VeniceStats usage data ↗</a></p>` : '<p class="fine">Inference usage is unavailable in this snapshot.</p>';
  const {pDIEM} = marketReadings(s, now);
  const creditNote = pDIEM ? `<p class="fine">Using the full $1 daily allocation for a year would give API credit worth ${pct(365 / pDIEM)} of the DIEM price recorded at ${readingTime(s.prices.diem.asOf, now)}. Unused daily credit expires.</p>` : '';
  return `<div class="subhead"><h3>Compute credit capacity</h3><span class="fine">${escape(stamp(s.lastDay)+stale(s.sources?.protocol))}</span></div><div class="subgrid">${[
    datum('DIEM issued',compact(d.supply),`Policy target ${round(d.target)} DIEM`), datum('Deposited for credits',compact(d.deposited),`${pct(divide(d.deposited,d.supply))} of issued DIEM`), datum('Locked sVVV',compact(d.locked),`${signed(d.change30,pct)} over 30 days`),datum('Mint quote',round(d.mintRate,1),'sVVV per DIEM')].join('')}</div>${creditNote}${ux}${curveMarkup(s.rules?.values?.curve,d.supply,d.target,d.mintRate)}`;
}

const signers = w => Number.isInteger(w.threshold) && Number.isInteger(w.ownerCount) ? `${w.threshold} of ${w.ownerCount}` : BLANK;

// A table on wide screens; each row becomes a labelled card on phones (see .wallet-table in styles.css).
function walletTable(wallets) {
  const columns = ['Wallet', 'Signers', 'Role and evidence', 'VVV', 'sVVV', 'In cooldown', '30-day change (VVV)', 'DIEM'];
  const rows = wallets.map(w => [
    `<span class="wallet-name">${escape(w.label)}</span> <span class="wallet-check">${w.inGrade ? 'Included' : 'Context only'}</span><br>${address(w.address)}`,
    signers(w),
    `${escape(w.attribution ?? w.role ?? '')}${w.sourceUrl ? ' ' + sourceLink(w.sourceUrl, 'Evidence') : ''}`,
    round(w.vvv), round(w.svvv), round(w.cooldown), signed(w.change30), round(w.diem, 1)]);
  return `<div class="table-wrap"><table class="data-table wallet-table" role="table"><thead><tr role="row">${columns.map(c => `<th scope="col" role="columnheader">${escape(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr role="row">${row.map((cell, i) => `<td role="cell" data-label="${escape(columns[i])}">${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

export function treasuryPanel(s) {
  const t = s.treasury || {}, supply=s.supply || {};
  const wallets = t.wallets || [];
  const staking = details('Show protocol-wide staking',list([['Total effective VVV',round(supply.effective)],['Total staked VVV',round(supply.staked)],['Locked behind DIEM',round(supply.locked)],['Share of stake locked',pct(divide(supply.locked,supply.staked))]]));
  const cooldownNote = 'Balances include VVV in the unstake cooldown, which is still owed to the Safe. Transfers and unstaking can move VVV without a sale.';
  if (!wallets.length) {
    // Older snapshots carry only the control Safe.
    const holding = [t.vvv,t.svvv,t.cooldown].every(Number.isFinite) ? t.vvv+t.svvv+t.cooldown : null;
    return `<div class="subhead"><h3>Control Safe holdings</h3><span class="fine">${address(t.address)}</span></div><div class="subgrid">${[
      datum('Wallet VVV',compact(t.vvv),'Unstaked balance'),datum('Staked VVV',compact(t.svvv),'sVVV in the Safe'),datum('In cooldown',compact(t.cooldown),'Principal still owed to the Safe'),datum('Total tracked',compact(holding),'VVV equivalent')].join('')}</div><p class="fine">${cooldownNote}</p>${staking}`;
  }
  return `<div class="subhead"><h3>Tracked Safe holdings</h3><span class="fine">${escape(stamp(t.walletsAsOf)+stale(s.sources?.wallets))}${t.walletsBlock ? ' · '+blockLink(t.walletsBlock) : ''}</span></div><div class="subgrid">${datum('VVV in tracked Safes',compact(t.trackedSafeTotal),'Liquid, staked and in cooldown')}${datum('30-day change',signed(t.trackedSafeChange30,pct),'After direct emissions')}</div><p class="fine">The check combines Safes whose signer sets match the control Safe at both ends of the 30-day window. Wallet role names come from the <a href="https://venicestats.com/treasury">VeniceStats directory</a>. Transfers between the included Safes leave their combined balance unchanged.</p>
<h4>Wallets</h4>${walletTable(wallets)}<p class="fine">Signers is how many of a Safe’s owners must approve a transaction. ${cooldownNote}</p>${staking}`;
}

function shortChange(value) {
  if (value == null) return BLANK;
  if (Array.isArray(value)) return value.map(v=>/^0x[0-9a-f]{40}$/i.test(v)?address(v):escape(v)).join(', ');
  if (typeof value === 'object') return escape(JSON.stringify(value));
  if (/^0x[0-9a-f]{40}$/i.test(value)) return address(value);
  if (/^(0x)?[0-9a-f]{64}$/i.test(value)) return `<span title="${escape(value)}">${escape(value.slice(0,10))}…</span>`;
  if (Number.isFinite(value)) return round(value,5);
  return escape(value);
}

export function rulesPanel(s) {
  const r=s.rules,v=r?.values || {};
  if (!r) return empty('Rules and administrative controls are unavailable for this snapshot.');
  const safe = obj => obj && Number.isInteger(obj.threshold) && Array.isArray(obj.owners) ? `${obj.threshold} of ${obj.owners.length}` : BLANK;
  const changes = [...(r.changes || [])].sort((a,b) => (b.block||0)-(a.block||0));
  const names = Object.fromEntries(RULES.map(k=>[k.id,k.label]));
  names.curveHash = 'DIEM mint curve';
  names.emissionRatePerYear = 'Annual issuance (VVV)';
  const changesTable = changes.length ? `<div class="history-table">${table(['UTC day','Change','Evidence'],changes.map(c => {
    const documented = c.policyTarget;
    let description;
    if (c.id === 'curveHash') {
      const targetChange = Number.isFinite(documented?.to) && Number.isFinite(documented?.from)
        ? `Published DIEM target · ${round(documented.from)} → ${round(documented.to)}` : 'The contract’s DIEM mint schedule changed.';
      const hashes = `<details class="hash-proof"><summary>Curve hashes</summary><code>${escape(c.from)}</code><code>${escape(c.to)}</code></details>`;
      description = `${targetChange} ${documented?.sourceUrl ? sourceLink(documented.sourceUrl,documented.sourceLabel || 'Published schedule') : ''}${hashes}`;
    } else {
      description = `${escape(names[c.id] || c.label || c.id)}<br>${shortChange(c.from)} → ${shortChange(c.to)}`;
    }
    return [date(c.date),description,txLink(c.tx,'Transaction')];
  }))}</div>` : empty('No rule changes appear in the observed history.');
  const policies=[...(r.policy||[])].sort((a,b)=>b.date.localeCompare(a.date));
  const policy=policies.length?`<ul class="event-list">${policies.map(p=>`<li><time>${date(p.date)}</time><span>${escape(p.label)} ${p.sourceUrl ? sourceLink(p.sourceUrl,p.sourceLabel || 'Source') : ''} ${p.tx ? txLink(p.tx,'Transaction') : ''}</span></li>`).join('')}</ul>`:'';
  const secondsToDays = n => Number.isFinite(n) ? `${round(n/86400,2)} ${n===86400 ? 'day' : 'days'}` : BLANK;
  const nextCut = r.scheduledEmissions?.steps?.[0];
  const parameters=[['VVV emissions per year',round(v.emissionRatePerYear)],['Venice share of emissions',pct(v.venicePct)],['Venice share on locked stake',pct(v.venicePctLocked)],['VVV unstake cooldown',secondsToDays(v.cooldown)],['DIEM unstake cooldown',secondsToDays(v.diemCooldown)],['Staking owner',address(v.stakingOwner)],['VVV owner',address(v.vvvOwner)],['Rewards treasury',address(v.treasury)],['Staking implementation',address(v.implementation)]];
  return `<div class="subhead"><h3>Current settings</h3><span class="fine">${escape(stamp(r.asOf)+stale(s.sources?.protocol))}${r.block?` · ${blockLink(r.block)}`:''}</span></div><div class="subgrid">${[
    datum('Control Safe',safe(v.controlSafe),'Signatures required'),datum('Buyback Safe',safe(v.buybackSafe),'Signatures required'),datum('Annual issuance rate',compact(v.emissionRatePerYear),nextCut ? `VVV per year · ${compact(nextCut.rate)} announced ${nextCut.overdue ? 'for' : 'from'} ${date(nextCut.date)}` : 'VVV per year'),datum('Locked-stake share',pct(v.venicePctLocked),'Paid to Venice')].join('')}</div>${details('Show contract parameters',list(parameters))}${details(`Onchain changes (${changes.length})`,changesTable)}${policy?details('Dated policy events',policy):''}`;
}

export const years = n => `${round(n,1)} ${n === 1 ? 'year' : 'years'}`;
function dilutionNote(h) {
  const g = h.g;
  if (!Number.isFinite(g)) return 'A share comparison needs 90 days of burns and the current issuance rate.';
  const change = g === 0 ? 'stay unchanged' : `${g > 0 ? 'grow' : 'shrink'} by ${pct(Math.abs(g),2)}`;
  return `At the current issuance rate and the last 90 days’ burn pace, effective supply would ${change} in a year.`;
}

// Announced cuts next to today's figures. The snapshot drops a cut once the contract shows it.
function cutsOutlook(s, h) {
  const plan = s.rules?.scheduledEmissions;
  if (!h.outlook.length || !h.yields) return '';
  const rate = s.rules.values.emissionRatePerYear;
  const rows = [['Now', compact(rate), pct(h.yields.aprU,2), pct(coverAtRate(s, rate),1)],
    ...h.outlook.map(cut => [escape(cut.overdue ? `Announced for ${date(cut.date)}, not yet onchain` : `From ${date(cut.date)}`),
      compact(cut.rate), pct(cut.aprU,2), pct(cut.cover,1)])];
  return `<h4>Announced emission cuts</h4>${table(['When','VVV issued a year','Staking rate','Cover at this rate'], rows)}
<p class="fine table-note">Venice announced these cuts on ${date(plan.announced)}. Each takes effect when its control Safe changes the rate onchain. Each row holds staked supply and the 90-day burn pace fixed. The <a href="#ledger-90">90-day ledger</a> uses actual issuance. ${plan.sourceUrl ? sourceLink(plan.sourceUrl, plan.sourceLabel || 'Source') : ''}</p>`;
}

export function holderPanels(s, now = Date.now()) {
  const h = holderSummary(s, now);
  const y = h.yields, v = h.value;
  const count = Number.isFinite(v.burnRate) ? holderBurnCount(s) : null;
  const burnNote = 'Share of effective supply at the 90-day pace' +
    (count === null ? '' : `. Includes ${count || 'no'} monthly burn${count === 1 ? '' : 's'}.`);
  const priceNote = h.pVVV ? `VVV ${money(h.pVVV,2)} · ${readingTime(s.prices.vvv.asOf, now)}` : 'VVV price unavailable';
  const close = stamp(s.lastDay) + stale(s.sources?.protocol);
  const salesNotes = [];
  if (v.salesEnd && v.salesEnd !== s.lastDay) salesNotes.push('through ' + date(v.salesEnd) + ' UTC');
  if (s.sources?.sales?.ok === false) salesNotes.push('last good sales reading');
  if (s.sales?.window30?.partialDays) salesNotes.push('partial purchase coverage');
  const share = value => signed(value, x => pct(x,1));
  const staking = y ? `<article class="panel"><div class="subhead"><h3>Staking against dilution</h3><span class="fine">${escape(close)}</span></div>
<p class="holders-lead">${escape(dilutionNote(h))}</p>
<h4>Yearly change in your share of effective supply</h4>
<div class="subgrid holder-positions">${[
    datum('Staked VVV', share(h.share.staked), pct(y.aprU,2) + ' a year in VVV'),
    datum('Locked for DIEM', share(h.share.locked), pct(y.aprL,2) + ' a year in VVV'),
    datum('Not staked', share(h.share.unstaked), 'No staking rewards')].join('')}</div>
<p class="fine">Effective supply includes VVV still vesting. This comparison holds total stake fixed and assumes simple rewards. Locked sVVV earns ${pct(h.lockedKeeps)} of the staking rate.${Number.isFinite(h.cooldownDays) ? ` Unstaking takes ${round(h.cooldownDays,1)} ${h.cooldownDays === 1 ? 'day' : 'days'}.` : ''}</p>${cutsOutlook(s, h)}</article>`
    : `<article class="panel"><h3>Staking against dilution</h3>${empty('Waiting for verified staking settings and staked supply.')}</article>`;
  const worth = `<article class="panel"><div class="subhead"><h3>What holders get</h3><span class="fine">${escape(close)}</span></div>
<p class="fine">VVV has no claim on Venice’s revenue. Holders get burns, paid from sales and a monthly buyback. <a href="https://venice.ai/faqs/all#faq-vvv-pro-features">Staking at least 100 VVV currently unlocks Venice Pro</a>. Venice may end staking rewards on those 100 VVV with at least 15 days’ notice.</p>
<div class="subgrid holder-rates">${[
    datum('Burned a year', pct(v.burnRate,2), burnNote),
    datum('Minted a year', pct(v.emitRate,2), 'Share of effective supply at the current issuance rate'),
    datum('Burns as share of estimated purchases', pct(v.salesShare,1), burnShareNote(s))].join('')}</div>
<h4>Token value ÷ annualized estimated purchases</h4><div class="subgrid">${[
    datum('Reported circulating supply', multiple(v.circulatingMultiple,1), v.circulating ? `${compact(v.circulating)} VVV · Venice` : 'Current Venice reading unavailable',
      v.circulating && s.supply.circulating.observedAt, now),
    datum('Effective supply', multiple(v.psAll,1), `${compact(s.supply?.effective)} VVV outside burn addresses`)
  ].join('')}</div>
<p class="fine">Both multiples use <a href="#sales">estimated purchases at the last 30 days’ pace</a>${salesNotes.length ? ' (' + escape(salesNotes.join(' · ')) + ')' : ''}. ${h.pVVV ? `CoinGecko quoted VVV at ${money(h.pVVV,2)} (${readingTime(s.prices.vvv.asOf, now)}).` : 'The VVV price is unavailable.'} ${Number.isFinite(v.psExVenice) ? `Excluding Venice’s tracked Safes gives ${multiple(v.psExVenice,1)} on the effective-supply basis. ` : ''}<a href="https://api.venice.ai/api/v1/vvv/circulatingsupply">Venice circulating supply</a></p></article>`;
  const diem = `<article class="panel wide"><div class="subhead"><h3>Mint DIEM: use the credits or sell the DIEM</h3><span class="fine">${priceNote}</span></div>
<p class="fine">Locking sVVV mints DIEM and reduces the staking rewards on that collateral. Each staked DIEM provides up to $1 of Venice credit per day.</p>
<p class="fine" id="calc-example">Example for a first mint of 1 DIEM held for one year, using $1 of credit per day.</p>
<form id="diem-calc" novalidate>
<fieldset class="calc" id="calc-controls" aria-label="DIEM calculator inputs" disabled>
<label for="calc-n">DIEM to mint<input id="calc-n" type="number" inputmode="numeric" min="1" max="500" step="1" value="1" required data-error="Enter a whole number from 1 to 500 for DIEM to mint."></label>
<label for="calc-use"><span>Daily credit used per DIEM <output id="calc-use-out" for="calc-use">$1.00</output></span><input id="calc-use" type="range" min="0" max="1" step="0.05" value="1"></label>
<label for="calc-years">Years held<input id="calc-years" type="number" inputmode="decimal" min="0.5" max="5" step="0.5" value="1" required data-error="Enter 0.5 to 5 years in half-year steps."></label>
<label for="calc-mode">Wallet position<select id="calc-mode"><option value="first">First mint in this wallet</option><option value="existing">Existing mint position</option></select></label>
<fieldset class="calc-position" id="calc-position" disabled hidden><legend>Wallet position before this mint</legend>
<label for="calc-debt">Outstanding DIEM from previous mints<input id="calc-debt" type="number" inputmode="decimal" min="0" step="any" required data-error="Enter the positive amount of DIEM still outstanding from this wallet’s previous mints."></label>
<label for="calc-locked">sVVV still locked for those mints<input id="calc-locked" type="number" inputmode="decimal" min="0" step="any" required data-error="Enter the positive amount of sVVV still locked for those mints."></label>
</fieldset>
</fieldset>
</form>
<p id="calc-errors" class="calc-errors" role="status"></p>
<div id="calc-out" aria-live="polite">${calcResult(s, h, CALC_DEFAULTS, now)}</div></article>`;
  return {h, 'holders-panel': staking + worth + vestingPanel(s, h.outlook) + diem, 'holders-source': 'Venice’s control Safe sets the emission rate, the share on locked stake and the DIEM curve, and has changed them without a vote. Every change is listed under <a href="#rules">Rules and control</a>.'};
}

function dailyBreakEven(value) {
  // Compare before rounding. Even $1.001 exceeds one DIEM's daily allocation.
  if (value > 1) return 'Above $1/day cap';
  return value > 0 && value < 0.01 ? 'Under $0.01/day' : money(value, 2) + '/day';
}

function netCredit(value) {
  if (value !== 0 && Math.abs(value) < 0.01) return value < 0 ? 'Loss under $0.01' : 'Gain under $0.01';
  return signed(value, amount => money(amount, amount < 1 && amount !== 0 ? 2 : 0));
}

// Only rewards and the figures derived from them vary with the emission rate.
function rewardComparison(current, projected, duration, n, overdue) {
  if (!Number.isFinite(current.forgoneVVV)) return empty('The staking rates needed to estimate forgone rewards are unavailable.');
  const scenarios = projected ? [current, projected] : [current];
  const headers = ['Over ' + years(duration), 'Current rate', ...(projected ? ['If cuts take effect'] : [])];
  const rows = [
    ['Rewards forgone', ...scenarios.map(t => round(t.forgoneVVV, 2) + ' VVV' +
      (t.forgoneUsd === null ? '' : ' <span>(' + money(t.forgoneUsd) + ')</span>'))]
  ];
  if (current.forgoneUsd !== null) {
    rows.push(['Break-even use per DIEM', ...scenarios.map(t => dailyBreakEven(t.breakEvenUse))],
      ['Credit value after lost rewards', ...scenarios.map(t => netCredit(t.creditsNet))]);
    if (current.buybackTotal !== null) {
      rows.push(['Buyback budget', ...scenarios.map(t => t.buybackTotal < 0
        ? 'Short by ' + money(-t.buybackTotal)
        : money(t.buybackTotal) + (n > 1 ? ' <span>(' + money(t.buybackEach, 2) + ' each)</span>' : ''))]);
    }
  }
  const meaning = current.forgoneUsd === null ? '' :
    'Break-even is the daily credit use per DIEM that offsets lost staking rewards. Count only credits you would otherwise buy. ';
  const note = projected ? 'The cuts scenario uses Venice’s announced dates.' :
    'The estimate holds the current emission rate fixed.';
  return `<div class="calc-comparison">${table(headers, rows)}</div>
<p class="fine table-note">${meaning}${note}${overdue ? ' Missed cuts are excluded until confirmed onchain.' : ''} Staked supply and prices stay fixed.</p>`;
}

export function calcResult(s, h, {n, use, duration, existing = false, priorDiem = 0, priorLocked = 0}, now = Date.now()) {
  const d = s.diem, y = h.yields, curve = s.rules?.values?.curve;
  if (!Number.isFinite(d?.supply) || !curve?.length) {
    return empty('DIEM supply or the mint curve is unavailable.');
  }
  const inputs = {n, usePerDay: use, years: duration, supply: d.supply, curve,
    aprU: y?.aprU, aprL: y?.aprL, pVVV: h.pVVV, pDIEM: h.pDIEM, priorDiem, priorLocked};
  const t = diemTradeoff(inputs);
  if (!t) return empty(`Minting ${round(n)} DIEM would exceed the published curve.`);
  const factor = scheduledRateFactor(h.outlook, s.rules?.values?.emissionRatePerYear, h.cutsFrom, duration);
  const projected = factor < 1 && t.gap > 0 ? diemTradeoff({...inputs, rateFactor: factor}) : null;
  const comparison = rewardComparison(t, projected, duration, n, h.outlook.some(step => step.overdue));
  let redemption = `With no other mints or burns, buying back and burning ${round(n)} DIEM would release the full ${round(t.svvv,1)} sVVV locked by this first mint.`;
  if (existing) {
    const difference = t.svvv - t.unlocked;
    redemption = `With no other mints or burns, buying back and burning ${round(n)} DIEM would release ${round(t.unlocked,1)} sVVV at your wallet’s pooled rate, leaving ${round(t.remainingLocked,1)} sVVV against your earlier DIEM.`;
    if (difference >= 0.05) redemption += ` Of the ${round(t.svvv,1)} sVVV this mint locks, ${round(difference,1)} would stay locked until you burn more of your earlier DIEM.`;
    if (difference <= -0.05) redemption += ` That includes ${round(-difference,1)} sVVV from your earlier collateral.`;
  }
  const {points, toTarget, afterTarget} = curveAtTarget(curve,d.target);
  const risesFurther = afterTarget && points.some(p => p.supply > afterTarget.supply && p.rate > afterTarget.rate);
  const mintRisk = toTarget && afterTarget && afterTarget.rate > toTarget.rate
    ? `The mint rate rises from ${round(toTarget.rate)} to ${round(afterTarget.rate)} sVVV per DIEM as supply passes Venice’s ${round(d.target)} DIEM target. ${risesFurther ? 'Higher rates follow. ' : ''}Current supply is ${round(d.supply)} DIEM. `
    : '';
  const step = t.crossesStep ? ` The mint crosses a curve step, so the average rate is above today’s ${round(t.rateNow,1)}.` : '';
  const util = s.diem?.utilization;
  const usage = Number.isFinite(util?.ratio) ? ` Across all staked DIEM, holders used ${pct(util.ratio)} of their daily credit over the last ${round(util.days)} days (<a href="https://venicestats.com/diem">VeniceStats</a>).` : '';
  const budget = t.buybackTotal === null ? 'The buyback estimate needs both recorded prices and verified staking rates.' :
    'The buyback budget deducts lost staking rewards from the sale proceeds, before fees and price impact.';
  return `<p class="holders-lead">Locks ${round(t.svvv,1)} sVVV${t.lockedUsd !== null ? ` (${money(t.lockedUsd)})` : ''}${n > 1 ? `, ${round(t.rateAvg,1)} sVVV per DIEM` : ''}.${escape(step)}</p>
${comparison}
<div class="calc-columns">
<div class="calc-option"><h4>Use the credits</h4><strong class="calc-figure">${money(t.creditsUsd)}</strong><span class="datum-note">of credit used over ${years(duration)}</span>
<p class="fine">Unused credit expires each day.${usage}</p></div>
<div class="calc-option"><h4>Sell the DIEM</h4><strong class="calc-figure">${money(t.saleUsd)}</strong><span class="datum-note">${h.pDIEM ? `${money(h.pDIEM,2)} per DIEM (${readingTime(s.prices.diem.asOf, now)}) before fees and price impact` : 'DIEM price unavailable'}</span>
<p>${escape(budget)}</p>
<p class="fine calc-redemption">${escape(redemption)}</p>
<p class="fine">${escape(mintRisk)}Buying DIEM back on the market could cost more than you received from selling it.</p></div>
</div>
<p class="fine">${Number.isFinite(t.parity) ? `At the recorded prices, DIEM was worth ${pct(t.parity)} of the sVVV locked to mint it. ` : ''}To burn staked DIEM, first complete its unstaking cooldown of ${Number.isFinite(s.rules?.values?.diemCooldown) ? `${round(s.rules.values.diemCooldown/86400,1)} ${s.rules.values.diemCooldown === 86400 ? 'day' : 'days'}` : 'a cooldown'}.</p>`;
}

export const CALC_DEFAULTS = Object.freeze({n: 1, use: 1, duration: 1, existing: false, priorDiem: 0, priorLocked: 0});

export function sectionFragments(s, now = Date.now()) {
  const {h: _, ...panels} = holderPanels(s, now);
  return {...panels, 'buyback-panel': buybackPanel(s), 'sales-panel': salesPanel(s),
    'diem-panel': diemPanel(s, now), 'treasury-panel': treasuryPanel(s), 'rules-panel': rulesPanel(s)};
}
