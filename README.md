# VVV watch

A daily, independently reproducible ledger of Venice’s VVV issuance, buybacks and DIEM collateral on Base. The dashboard follows the same completed-day approach as [OVER watch](https://github.com/provatidis/overwatch).

**[Open VVV watch](https://vvv.watch/)** · [Latest dashboard data](data/latest.json) · [Protocol history](data/protocol.json) · [Burn and purchase evidence](data/burns.json)

## Read the ledger

- **Burn cover** divides the increase in the VVV zero- and dead-address balances by newly minted VVV over the same dates. The headline uses 90 completed UTC days. The 30-day reading is compared with the preceding, non-overlapping 30 days. The change in each burn program is shown when the breakdown reconciles over both windows. A rolling window can improve as earlier high-issuance days leave it. At 100% cover, burns offset all issuance over that window. Effective supply equals contract total supply minus the two sink balances.
- **Buybacks** follow the buyback Safe from one burn to the next. The collector checks each burn receipt on Base and reconciles indexed transfers against the Safe’s closing VVV and USDC balances. The monthly check grades the time since the last burn and the change in estimated USD value retired. It values the burn at the end of its Base block using the Aerodrome WETH/VVV reserve ratio and the Chainlink ETH/USD feed. Each observation must be within 20 minutes of the burn. Missing prices leave the value comparison pending. A confirmed delay can still trigger a timing alert. The cycle recap compares consecutive burns by date. The ledger reports matched USDC spending, token quantities and carried inventory.
- **Signup and credit purchases** use observed burn-wallet USDC amounts matched to VVV retirement in the same transaction. Both the burn-address VVV change and the wallet’s USDC change must reconcile. The purchase estimate applies published list prices to recognized events. The overview shows the share of estimated purchase value attributable to API credit packs over the same 30 days. The detailed annualized figure multiplies the latest 30-day estimate by 365/30. Beside it, a 7-day figure multiplies the latest seven complete days by 365/7 and compares them with the seven days before. Seven days cover each weekday once. One week shows a change in pace sooner than thirty days and also moves more on a few busy days. The company revenue claim carries its own date and source. Beside it the panel gives this page’s own estimate for the 30 days ending on the claim date and its share of the claimed figure, so the two are compared on the same date. Billing term, discounts and renewals limit the comparison. The per-sale share divides the nominal USDC burn budget by estimated purchases. The combined share adds the estimated market value of every monthly burn in the same window once the receipt amounts reconcile to the classified burn logs. The launch snapshot has independent transaction evidence from September 22, 2026 and a separately labeled VeniceStats reference from July 18. The reference refreshes separately, and the comparison uses 30 complete UTC days ending on a common date.
- **Other burns** are every burn outside the purchase and buyback paths. Since 17 Nov 2026 they include VVV burned through Venice Minds. Each Mind has its own contract, and its VVV is burned through the [VeniceMindFactory](https://basescan.org/address/0xe7ca6617bcd6177243578572dd2f6fa087d24254). The factory’s `GlobalBurn` events and `globalTotalBurned()` give that program’s own total. The ledger counts these burns and does not split them out.
- **DIEM** can be minted by locking staked VVV. The page reports collateral, mint terms and deposited DIEM. Deposits include withdrawals in cooldown. Market price and the maximum annual face value of credits assume distinct units. Each staked DIEM grants up to $1 per day in Venice credits. The seven-day usage ratio uses VeniceStats’ reported daily consumption and capacity for closed days. It is supplementary to the on-chain checks.
- **Treasury and control** covers the control Safe, Incentive Fund Relay and Liquidity Safe. Their owner sets must match at both ends of the 30-day comparison. The holdings check adds liquid VVV, sVVV and pending withdrawals, then subtracts verified direct emissions. Moves inside the group cancel. The page also shows Team Ops and Staking Wallet A with their evidence and attribution. An external transfer alone cannot establish a sale. Rule events and block links provide evidence for changes in protocol settings.

The thresholds in [lib/config.js](lib/config.js) are editorial choices. Burn cover below 25% is graded Alert, 25% through just below 100% is Watch, and 100% or above is Healthy. An Alert describes the observed window. When an input is missing, a grade is pending or stale. The dashboard lists every check’s thresholds under “How the checks are graded”, generated from the same configuration.

The build writes every section into `index.html` from the daily snapshot, so readers, crawlers and tools that don’t run JavaScript see the same figures. The 30-day and 90-day ledger links work directly in the saved page. The browser fetches the snapshot before enabling the DIEM calculator.

The buybacks section checks for finalized VVV transfers from Venice’s buyback Safe to the zero or dead address. Your browser checks on page load, when you return to the tab, and every five minutes while the tab is visible. It sends read-only Base requests to PublicNode (`base-rpc.publicnode.com`) and tries Nodeflare (`rpc.nodeflare.app`) if the first check fails. Each provider contacted can see your IP address and the public chain data requested.

A new burn shows its token amount, UTC time and transaction link. If the last UTC close covered by both daily collectors is more than 72 hours old, the browser pauses Base requests until a fresh daily snapshot arrives. The daily ledger supplies the burn-block valuation and reconciled USDC spending. Burn cover and the other daily figures use completed UTC days.

The holder valuation compares the token value on Venice’s reported circulating supply and on effective supply with estimated purchases at the latest 30-day pace. Each uses the same VVV spot quote. Venice’s API returns a count, so the snapshot records when it was read. The separate figure excluding Venice’s tracked Safes uses their verified balances at the supply close. [Venice circulating supply](https://api.venice.ai/api/v1/vvv/circulatingsupply)

### Staking exits

The grade uses VVV entering cooldown in seven complete UTC days divided by active stake (sVVV supply) at the close. Watch starts above 1.5% and Alert above 3%. A large request can leave the window and clear a Watch without any VVV returning to stake. The cooldown is also seven days, so a Watch tends to clear around the time that VVV can be withdrawn. The issue therefore closes as “Below Watch line” and not as a recovery.

Active stake changes by VVV added minus cooldown starts. The collector reconciles this difference to sVVV supply in wei every day. The percentage change uses opening stake. Withdrawals return previously unstaked principal and do not reduce active stake again. The comparison uses the preceding seven days and, when all are verified, six preceding non-overlapping weeks of starts in VVV. The largest single request shows how much one event explains. It cannot identify an owner or establish a sale.

To investigate a particular week, run `node scripts/verify-exits.mjs YYYY-MM-DD` with its final UTC date, or omit the date for the latest snapshot. The audit reads two weeks of staking logs from Base and checks the archived daily balances, block hashes, UTC boundaries and flows. It groups the latest week’s starts by address in memory. It reports how much of the preceding week’s requested VVV was withdrawn by the cutoff and when the largest prior request was withdrawn, if observed. To see whether a week’s requests were withdrawn, run it again for the date seven days later once that day is archived.

The [staking implementation](https://basescan.org/address/0xe37A7920dbc11253ac6d031C29f592f71B348DCA#code) permits one pending request per address. The audit matches a later withdrawal by address and exact amount in wei. An unmatched request may still be in cooldown or awaiting withdrawal. Later transfers and new deposits cannot reliably tell us whether the same VVV was sold or restaked. The audit reports amounts, counts and dates without addresses. The site stores no staker list and makes no visitor requests for this check.

### Announced emission cuts

Venice sets the emission rate with a transaction from its control Safe, so an announcement is a plan until the contract shows it. `EMISSION_SCHEDULE` in `lib/config.js` holds the announced dates and rates with their source. The snapshot lists each step until the onchain rate is at or below it. A step whose day has closed without the change is labelled as not yet onchain.

The holders section shows each pending step beside today’s figures. Its staking rate assumes today’s staked supply and Venice’s current share of emissions. Its burn cover divides the last 30 days’ burns by 30 days of issuance at that rate. The DIEM calculator averages the announced rates over the holding period, which starts at the last UTC close. Burn cover, the checks and the ledger use only what happened onchain.

### Vesting and unlocks

VeniceStats reports the current release rate, cumulative withdrawals and projected changes to the schedule. The panel dates that observation. Its 30-day run rate assumes the reported daily rate continues. The share of gross inflow compares that rate with scheduled annual issuance divided by 365. The projected change in their combined flow holds issuance steady. A second figure also counts the emission cuts Venice has announced and the contract does not show yet. [Vesting feed](https://venicestats.com/api/vesting)

For the historical rows, the collector reads every page of the VeniceStats stream directory and archives the contract addresses and stream IDs. At the same Base block hashes as the supply ledger, it checks each stream’s underlying token and reads Sablier’s `streamedAmountOf` and `getWithdrawnAmount`. Differences over the window measure newly vested and withdrawn VVV among the indexed streams. Withdrawals can include amounts vested before the window. The comparison divides burns by minting plus newly vested VVV. It measures two ways tokens become available, while the headline measures burns against issuance. [Stream directory](https://venicestats.com/api/vesting?mode=streams) · [Sablier vesting](https://docs.sablier.com/apps/features/vesting)

## Data and publication

The [daily workflow](.github/workflows/watch.yml) refreshes the data once a day, after 03:30 UTC. GitHub starts scheduled runs late. In this repository's first 24 days the median delay was 11 hours and one run never started. So the workflow asks for a start every two hours, and [`lib/schedule.js`](lib/schedule.js) decides what each start does. A start refreshes the data when the last UTC day that closed at least 3.5 hours earlier is missing from the snapshot or from any of its sources. Every other scheduled start stops at its first job, so a failed refresh is retried at the next start. A push to `main` or a manual start always refreshes. A refresh tests the code, updates the source datasets and commits the dashboard snapshot and alert state. Missing archive state or an unavailable provider leaves the last verified record in place. The workflow packages a static GitHub Pages site and delivers issue notifications from the persisted state. Alert evidence is calculated from the archived datasets during the refresh and is omitted from the compact public snapshot.

Freshly seeded history establishes the initial check grades. A later worsening opens an issue. A recovery closes it. The workflow also posts a record of each new monthly burn, protocol-rule change, unexpected mint and large control-Safe outflow, and closes it in the same run. An issue for low burn-wallet funding stays open until the wallet closes a UTC day with at least one day of funding. The open issues are therefore the conditions that hold now. Records and funding issues are posted once and closed once, so one that is closed early or reopened by hand stays that way. Repeated delivery uses stable identifiers.

The page and collectors require Node.js 22 or later and have no npm dependencies.

```sh
node --test
node scripts/snapshot.mjs       # fetch new completed days and compose the page data
node scripts/verify.mjs         # check the 30- and 90-day ledgers and the preceding 30 days against Base
node scripts/verify-exits.mjs   # replay two weeks of staking and match earlier withdrawals
node scripts/verify.mjs --vesting # replay the archived stream IDs at the same blocks
node scripts/verify.mjs --rules # also verify historical emission receipts and adjacent rates
node scripts/build.mjs          # package the static site into dist/
python3 -m http.server 8765 --directory dist
```

Run `node scripts/snapshot.mjs --compose-only` to reuse the archived protocol and purchase history while reading wallet balances, signer sets, market quotes and usage context. The two history collectors can be run independently. `BASE_RPC_URL` can supply an additional Base archive endpoint. For a full staking-proxy emission-event scan from deployment, run `node scripts/verify.mjs --scan-rules` with a provider that serves historical logs. GitHub issue delivery runs separately after the evidence commit. The publication check compares the public homepage and snapshot with the exact files built for the release. In branch publishing mode it requests one rebuild if either file still differs after the propagation period.

### Sources

- [Aerodrome pool pricing contract](https://github.com/aerodrome-finance/contracts/blob/main/contracts/Pool.sol), [Base ETH/USD feed](https://data.chain.link/feeds/base/base/eth-usd), [VeniceStats treasury directory](https://venicestats.com/treasury), and [Voorhees’ October 14 revenue statement](https://x.com/ErikVoorhees/status/2110436081581879460).

- [VVV token](https://basescan.org/token/0xacfE6019Ed1A7Dc6f7B508C02d1b04ec88cC21bf), [staking proxy](https://basescan.org/address/0x321b7ff75154472B18EDb199033fF4D116F340Ff), [DIEM token](https://basescan.org/address/0xF4d97F2da56e8c3098f3a8D538DB630A2606a024), and [buyback Safe](https://basescan.org/address/0x35fb3b67c57849bf57eb24b061eef0b5e560dc57).
- [Safe Transaction Service transfers](https://api.safe.global/tx-service/base/api/v1/safes/0x35Fb3b67C57849Bf57EB24b061EEF0B5E560dc57/transfers/) and [VeniceStats historical burn transaction index](https://venicestats.com/api/discretionary-burn).
- [Venice token documentation](https://docs.venice.ai/overview/vvv-diem), [credit-burn policy](https://venice.ai/blog/tokenomics-update-credit-burns-and-diem-supply-expansion), [published plan prices](https://venice.ai/pricing), and [historical burn-wallet transaction research](https://chainward.ai/decodes/venice-on-chain).
- [VeniceStats usage series](https://venicestats.com/api/diem-usage) and [CoinGecko market quotes](https://docs.coingecko.com/reference/simple-price). Each displayed price carries its own observation time.

An independent project by Apostolos Provatidis. Code is [MIT licensed](LICENSE). Font licenses are included in [assets/fonts](assets/fonts/).
