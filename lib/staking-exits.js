import { THRESHOLDS } from './config.js';
import { date, pct, round } from './format.js';

const valid = n => Number.isFinite(n) && n >= 0;
const total = (days, field) => days.reduce((sum, day) => sum + day[field], 0);

const limits = THRESHOLDS.exits7d;

// Keep small threshold crossings visible after rounding.
function share(value) {
  const label = pct(value, 2);
  for (const limit of [limits.good, limits.watch]) {
    if (value > limit && label === pct(limit, 2)) return 'just above ' + label;
  }
  return value > 0 && label === '0%' ? 'under 0.01%' : label;
}

// Older days may lack the maximum. Their entire daily volume is an upper
// bound, so they cannot conceal a larger request if that bound is lower.
function largestRequest(days) {
  let largest = null, unknownMax = 0;
  for (const day of days) {
    if (!valid(day.largestExit) || !day.largestExit || day.largestExit > day.exitsStarted)
      unknownMax = Math.max(unknownMax, day.exitsStarted);
    else if (!largest || day.largestExit > largest.largestExit) largest = day;
  }
  return largest && largest.largestExit >= unknownMax ? largest : null;
}

// makeSnapshot checks the UTC series for gaps first. Require an opening balance
// and seven reconciled days for each week, including historical comparisons.
function week(rows, offset) {
  const end = rows.length - 7 * offset;
  if (end < 8) return null;
  const opening = rows[end - 8].staked;
  const days = rows.slice(end - 7, end);
  let balance = opening;
  for (const day of days) {
    if (day.flowsVerified !== true || ![balance, day.staked, day.stakedIn, day.exitsStarted].every(valid)) return null;
    // The collector checks integer wei. Only allow for rounding in the exported VVV.
    if (Math.abs(day.staked - balance - (day.stakedIn - day.exitsStarted)) > 1e-6) return null;
    balance = day.staked;
  }
  return {days, opening, closing: balance, started: total(days, 'exitsStarted'), added: total(days, 'stakedIn')};
}

export function stakingExits(rows) {
  const current = week(rows, 0);
  if (!current?.closing) return {value: null, text: 'Awaiting seven days of verified staking flows.'};
  const {days, opening, closing, started, added} = current;
  const value = started / closing;
  const net = closing - opening;
  const change = net === 0 ? 'was unchanged' :
    (net > 0 ? 'rose ' : 'fell ') + round(Math.abs(net)) + ' VVV' +
    (opening ? ' (' + pct(Math.abs(net) / opening, 2) + ')' : '');
  const prior = Array.from({length: 6}, (_, i) => week(rows, i + 1));
  let text = round(started) + ' VVV entered cooldown in 7 days (' + share(value) + ' of ending stake)';
  if (prior[0]) text += ', versus ' + round(prior[0].started) + ' VVV the week before';
  text += '. With ' + round(added) + ' VVV added, active stake ' + change + '.';
  const largest = largestRequest(days);
  if (largest) {
    text += ' The largest request (' + date(largest.date, false) + ') made up ' +
      pct(largest.largestExit / started) + ' of exits.';
  }
  const details = [];
  if (prior.every(Boolean)) details.push('Exits exceeded this week’s total in ' +
    prior.filter(w => w.started > started).length + ' of the previous six weeks.');
  if (days.every(d => valid(d.exitsFinalized))) {
    details.push('Separately, stakers withdrew ' + round(total(days, 'exitsFinalized')) +
      ' VVV this week. That VVV already left active stake when its cooldown began.');
  }
  // A request counts for seven UTC days. With a recorded cooldown of seven days
  // or less, it is withdrawable no later than the day it leaves the total.
  const unlocked = days.every(d => valid(d.parameters?.cooldown) && d.parameters.cooldown <= 7 * 86400);
  details.push('A large request leaves the seven-day total a week later, even if nobody restakes.' +
    (unlocked ? ' By then its cooldown is over and that VVV can be withdrawn.' : ''));
  return {value, text, details};
}
