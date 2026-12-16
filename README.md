# College Football Scout

A private, local dashboard for trading low-priced college-football underdog YES contracts on Kalshi. It buys within a dollar budget, stages limit sells around the actual entry fills, and manages the remainder near halftime. The dashboard explains the current orders, available buyers, and results after fees.

**A new installation starts in Practice mode. Every launch pauses new purchases.** Practice uses real market data and simulated orders. No Kalshi account is needed to explore the dashboard. Practice results are estimates, not proof of achievable returns.

## Start here

1. Install **Node.js 24 LTS, version 24.14 or later within 24.x**, including npm, from [nodejs.org](https://nodejs.org/). On Windows, the launcher also recognizes Codex's bundled Node runtime, so a separate installation may not be needed.
2. Download or clone this private repository and extract it to a normal folder.
3. On **Windows**, double-click **Start-Scout.cmd**. On **Linux**, open a terminal in the folder and run `sh start-scout.sh`.
4. Keep the launcher window open. Your browser opens to **http://127.0.0.1:3210** after setup finishes. Review the dashboard, then choose **Start scouting** to allow new practice purchases.

The first launch downloads dependencies and builds the app, so it needs an internet connection and can take a few minutes. Later launches reuse the installed dependencies and current build. If the browser does not open, type the address above into it.

The dashboard is served on your own computer. Closing the browser does not stop the engine; closing the launcher or pressing **Ctrl+C** does. Your computer must remain running, awake, and connected for the program to react to a game. It cannot guarantee an exit during an outage, suspension, or a market with no buyers.

## What the strategy does

| Rule | Default behavior |
| --- | --- |
| Eligible games | College-football game-winner contracts with a confidently matched game and reliable clock coverage |
| Buying window | From 60 minutes to 5 minutes before scheduled kickoff, while the game is confirmed pregame |
| Entry price | **1¢ through 10¢ inclusive**, configurable within that range |
| Per-game purchase budget | $5 including estimated fees |
| Total committed budget | $25 across open positions and pending purchases |
| Profit targets | Resting sells for 25% at 1.75× entry, 35% at 2.5×, and 25% at 4×; retain 15% as a runner |
| Time exit | At 2:00 remaining in the second quarter, cancel profit orders and attempt a bounded limit sale of the remainder, including the runner |
| Liquidity | Observe spread, available depth, and estimated exit value; **no minimum liquidity, volume, or spread eligibility filter** |
| Stop loss | Disabled by default; optional and configurable |
| Daily loss limit | Stop new purchases after $10 of realized net losses in the configured day; defaults to the computer's timezone, with UTC as a fallback |
| Repeat buying | One entry campaign per game; no averaging down or re-entry after closing |

**A 1¢ contract with no current buyers is intentionally eligible.** Entry requires an available ask within the price range, enough remaining dollar budget, fresh data, and verified game timing. A wide spread or a small amount of available inventory does not disqualify it. Purchases use the affordable quantity available at the allowed prices, so some entries may fill only partially.

The purchase limit includes conservative estimated fees. Lower-priced contracts can therefore produce a larger position without exceeding the same dollar budget. `max_position_cost` can tighten the per-game budget; it never raises the separately saved per-game or total-exposure limit. Existing saved risk limits remain unchanged when this strategy is added.

The experiment concerns temporary first-half moves, not whether the underdog eventually wins. A higher last trade does not establish that buyers would take the whole position at that price. Even a filled price target can produce a small or negative net result after fees; the Analytics page reports the actual net result.

Spreads, point totals, player props, and season-long markets are outside the strategy. If a game cannot be matched confidently or its clock is unavailable, the app skips it and explains why. It does not guess halftime from elapsed wall time. If an update skips directly past the exit threshold, it acts on the first later update.

## Reading the dashboard

- **Overview:** mode, streaming/fallback health, money committed, realized results, recorded fees, completed trades, and remaining exposure.
- **Games:** potential entries and a plain-language explanation when a game does not qualify.
- **Positions:** actual entry fills, each exit level and its orders, remaining contracts, exit progress, first-half observations, and an estimate based on the quantity current buyers actually want. Estimated sale fees are included. A partial sale estimate never prices the rest of the position at zero.
- **Analytics:** compare every 1¢–10¢ entry bucket, bid-target reach rates, trade-price highs, net returns, fees, and realized drawdown.
- **History:** decisions, orders, fills, and reasons for skipped trades during the buying window. Skips outside that window are not added to History.
- **Settings:** strategy controls, timezone, and account setup.

**Pause new purchases** prevents new entries while the program continues to manage its existing positions. **Close positions** requests exits for positions owned by this program. A sale is complete only after it fills; pressing a button does not guarantee that buyers are available.

Useful terms:

| Term | Meaning |
| --- | --- |
| Ask | The price a seller currently requests; used when considering a purchase |
| Bid | The price a buyer currently offers; used when considering a sale |
| Contract | A market position paying $1 if its outcome wins, otherwise $0 |
| Fill | Contracts that actually traded, rather than an order merely being submitted |
| Partial fill | Only part of an order traded; the rest remains unresolved or is cancelled |
| Realized net result | Profit or loss on closed contracts after fees |
| Committed money | Open purchase cost plus money reserved for outstanding purchases |

## Account setup and Live mode

Use **Settings** to enter your Kalshi API key ID and the path to its private PEM key file on this computer. Keep the PEM file outside this repository. Browser login does not supply API credentials to the program.

API credentials also unlock **streaming prices in Practice mode**. This reads market updates without placing real orders. The price-feed card reports Streaming prices, Connecting, or Polling prices and explains any fallback. Without credentials, public polling remains available.

Live trading stays unavailable until credentials, account reconciliation, and reliable verified game-clock coverage pass the readiness checks. Activation must be explicit in the app. Missing coverage can legitimately leave every game ineligible. No paid sports-data subscription is included, and no real-money order should be used merely to test setup.

The program manages only positions it can attribute to its own orders. Existing or manually placed account positions are not automatically adopted. Review account activity in Kalshi if you place other trades in the same markets.

Treat API credentials like a password. They are stored locally outside the source repository and are never meant to appear in browser code, screenshots, logs, or GitHub. GitHub repository privacy does not make it suitable for storing credentials.

## What happens when something goes wrong

- **Stale prices:** new purchases wait for fresh market data. Existing resting sells stay tracked; price-based updates require a fresh bid.
- **Clock failure while holding:** the position stays visible and existing limit sells remain managed. A verified clock is required to trigger the configured time exit; elapsed wall time is not substituted for the game clock.
- **No buyers or partial sales:** the position remains visible as open or partially closed. Resting sells can wait for counterparties. At the time exit, the configured limit price provides a bounded fallback when no bid exists.
- **Uncertain order response:** the engine reconciles with the account before attempting another order, to avoid duplicates.
- **Restart:** saved trading mode, positions, exit orders, and observations are restored. Live fills, orders, and positions are reconciled against Kalshi before another sell is placed. Missing bot-owned position details can be repaired from confirmed fill records; an unexplained quantity or ambiguous old fill history blocks trading instead of guessing. New purchases remain paused until you choose **Start scouting**.
- **Daily loss limit reached:** new purchases stop; existing positions continue to be managed.

Practice fills use available order-book depth and conservative estimated fees, including partial fills. They cannot reproduce queue priority, competition from other traders, or all live execution conditions. Whole-contract purchases can fill fractionally; Scout keeps and manages those remaining fractions.

With API credentials, Scout subscribes to Kalshi's [streaming order books](https://docs.kalshi.com/websockets/orderbook-updates) for held positions and upcoming games (up to 250 markets, prioritizing holdings). Coherent price updates trigger a decision pass without waiting for the next scheduled scan. Bursts are combined over 75 milliseconds; actual reaction time also includes queued work, account checks, network latency, and exchange processing. Discovery runs in the background while positions are open, and exits take priority over scouting new entries.

Streaming checks sequence continuity, timestamps, matching heartbeat responses, and complete snapshots. Missing updates or a disconnected stream invalidate its cached prices. Reconnection backs off and signs in again; ordinary REST price checks provide a fallback. A planned streaming order has a two-second dispatch deadline and rechecks connection validity immediately before sending. A brief price jump may still be missed, and a submitted order may not fill.

Game clocks, market discovery, and account reconciliation continue through REST checks, with a five-second pause between scan cycles and longer waits during failures. Candidate checks rotate through up to 12 markets each cycle. Streaming prices do not imply a streaming game clock. Indicative prices in the Games list are for scouting; an entry always requires a fresh order book. The limit ladder can remain at the exchange between those checks, but cancellations and new orders still require account reconciliation.

## Entry and exit configuration

Use **Settings** for entry prices, position limits, ladder percentages, runner behavior, and time exits. **Advanced configuration · every strategy parameter** contains the **Strategy configuration JSON** editor. Paste or edit the reference in [strategy.example.json](strategy.example.json), then select **Save strategy**. The JSON file is a reference, not a file the launcher automatically loads. Prices and price gains in this configuration are in dollars; `0.01` means 1¢ and fractions such as `0.25` mean 25%.

Strategy changes apply to future entries. Each existing position keeps its saved strategy so editing the next game's setup does not unexpectedly change an open position. The separate bankroll controls remain authoritative.

```json
{
  "min_entry_price": 0.01,
  "max_entry_price": 0.10,
  "max_position_cost": null,
  "max_simultaneous_positions": null,
  "take_profit_levels": [
    { "fraction": 0.25, "entry_multiple": 1.75 },
    { "fraction": 0.35, "entry_multiple": 2.50 },
    { "fraction": 0.25, "entry_multiple": 4.00 },
    { "fraction": 0.15, "runner": true }
  ],
  "runner_exit_mode": "halftime",
  "halftime_exit_enabled": true,
  "halftime_exit_mode": "marketable_limit",
  "halftime_exit_seconds_remaining": 120,
  "halftime_limit_price": 0.01,
  "stop_loss_enabled": false
}
```

This excerpt uses defaults for omitted fields. `null` for `max_position_cost` inherits the saved per-game budget; `null` for `max_simultaneous_positions` leaves the dollar-exposure limit in control. Set `entry_window_end_minutes` to `0` to buy until kickoff. A positive `near_kickoff_grace_minutes` also permits entries within that many minutes of scheduled kickoff and verified first-quarter game time; it requires the window end to be zero and defaults to disabled.

Each non-runner level accepts `entry_multiple`, `absolute_price`, `min_absolute_gain`, or a combination. When combined, the target is the largest of the configured absolute price, entry price times the multiple, and entry price plus the minimum gain. For example, `{"fraction":0.25,"entry_multiple":1.75,"min_absolute_gain":0.01}` requires both 1.75× entry and at least a 1¢ gain. To express the 8¢-entry example directly, use 30% at `absolute_price:0.11`, 40% at `0.13`, and 30% at `0.16`. Fractions must total 1, and at most one stage may be a runner.

Targets round upward to the market's valid price increments and cap at its highest valid price below $1. Assuming a whole-cent price grid, the default ladder looks like this:

| Entry | First 25% | Next 35% | Next 25% | Runner 15% |
| --- | --- | --- | --- | --- |
| 1¢ | 2¢ | 3¢ | 4¢ | Time exit |
| 2¢ | 4¢ | 5¢ | 8¢ | Time exit |
| 5¢ | 9¢ | 13¢ | 20¢ | Time exit |
| 10¢ | 18¢ | 25¢ | 40¢ | Time exit |

The exchange's actual price grid is always used. Different stages may round to the same price. Fractions are allocated down to 0.01 contract, with rounding leftovers assigned consistently so no contracts disappear. If 370 of 1,000 requested contracts fill, the default allocations are 92.5, 129.5, 92.5, and 55.5 contracts. Sold quantities and existing orders are subtracted before additional sells are considered.

After confirmed entry fills, the engine creates good-till-canceled, reduce-only limit sells for the applicable stages. It saves a unique order identity before submission. Before placing or replacing an exit it checks actual positions, open orders, and fills; a cancellation must be confirmed before replacement quantity is released. Partial fills reduce the tracked holding and stage remainder. An uncertain response blocks a duplicate submission until reconciliation resolves it.

Resting targets are the default. `repricing_enabled` optionally raises an exit toward an improved bid; `repricing_interval_seconds`, `minimum_replacement_seconds`, and `minimum_price_improvement` prevent repeated small replacements. `trailing_enabled` uses `trailing_activation_multiple` and `trailing_drawdown` to arm a price-drop exit after appreciation. Missing bids are not interpreted as a price of zero. `stop_loss_enabled` and `stop_loss_drawdown` provide an optional traditional stop, disabled by default.

The runner supports `halftime`, `fixed_target`, `trailing`, and `hold_through_game`. Fixed targets use `runner_absolute_price` when set, otherwise `runner_entry_multiple`. Trailing uses `runner_trailing_activation_multiple` and `runner_trailing_drawdown`. A runner configured to hold through the game is retained when the other stages reach the time exit; **Close positions** still requests closure of the entire holding.

At the configured Q2 clock threshold, the engine cancels remaining profit orders, confirms those cancellations, reconciles the remaining position, and applies the selected behavior:

| `halftime_exit_mode` | Behavior |
| --- | --- |
| `marketable_limit` | Walk visible bids for the wanted quantity and use the deepest available bid above the configured floor as the limit. With no eligible bids, rest at the floor. |
| `best_bid` | Start at the current best bid, bounded by the configured floor; rest at the floor when no bid exists. |
| `aggressive_limit` | Place the remaining quantity at `halftime_limit_price`, rounded to a valid market price. |
| `leave_open` | Cancel profit orders and deliberately retain the remaining contracts. |

`halftime_retry_seconds` controls subsequent attempts or bounded repricing. These are limit orders, and any unfilled remainder stays tracked and managed. A 1¢ default floor does not guarantee a buyer. Disabling `halftime_exit_enabled` removes the strategy-wide time exit; retaining contracts is then intentional. Halftime timing uses verified game-clock data and acts on the first later update if an update skips the threshold.

## Understanding results after fees

**Realized net result** is the result of completed sales and settlements, including partial sales, after their allocated purchase cost and recorded purchase/sale fees. A position counts as one completed trade only when it has no remaining contracts and no unresolved orders. Several partial sale fills do not become several winning trades.

**Fees recorded** includes fees on still-open purchases as well as sales. It therefore differs from **Fees on realized activity**, which includes only fees associated with the realized result. Practice fees and results are estimates; Live amounts come from reconciled fills. Older saved records that lack enough detail show an unavailable breakdown instead of invented values.

**Open positions — estimate** is separate from realized results. Scout works through current buyer prices and quantities, subtracts estimated sale fees, and compares the available portion with its allocated purchase cost and fees. Missing buyers, stale prices, unverified fees, or unresolved orders can leave some or all of the position unpriced. That remainder remains exposure; an unavailable value is not zero. Partial fills and orders awaiting confirmation stay visible.

Practice uses the same entry and exit planning as Live with simulated order placement. Simulated fills consume a conservative local allowance of displayed liquidity shared across exit levels. Repeated scans, heartbeat timestamps, and changes at other price levels do not refill that allowance; additional displayed availability does. The allowance and resting paper orders persist across restart. It cannot reproduce competing orders or exact queue position, and it does not treat candle highs as fills.

The persisted journal keeps the intended entry quote, spread and visible depth, actual requested/filled quantity through the order records, first-half bid/ask/trade highs, target touch and visible-depth estimates, halftime remaining value, exit attempts, and dated realized events. Public trade prices are recorded separately from executable bids. Closed positions remain observed until the first half ends so early selling does not automatically shorten their opportunity measurement.

Analytics reports each whole-cent entry bucket using the actual average entry fill price: the 1¢ bucket covers 1¢ up to but excluding 2¢, and the 10¢ bucket ends at exactly 10¢. Bid reach rates at 1.5×, 2×, 3×, 5×, +1¢, +2¢, and +3¢ use completed first halves with at least one valid book observation. No-bid markets stay in that denominator. Ongoing or missing observations are shown separately; sampled highs can miss a short move. A tiny visible bid can mark a target as reached without proving the full staged order could fill.

Average/median returns, win rate, average winner, and average loser use fully closed positions with complete accounting. Total P&L also includes confirmed partial sales, and recorded fees include still-open entry fees. Maximum drawdown means the largest decline in the dated realized net-result curve; it excludes unrealized open losses. Unknown financial details or missing drawdown history appear as unavailable, not as zero.

Once the daily loss limit is reached, new purchases remain stopped for the rest of that configured calendar day, even if later exits improve the net result. Existing positions can still lose more than the daily limit. Restarting or raising the limit does not clear that day's stop.

## Local data and configuration

Settings, the SQLite database, and trading history belong in the application data directory outside the repository. The app uses an operating-system-appropriate location. Set `SCOUT_DATA_DIR` to choose a different local directory, including when moving between Windows and Linux. Stop the program before copying or backing up its database; update the PEM key path on the new computer.

The supported environment variables are listed in [.env.example](.env.example). The launcher optionally loads a `.env` file in the project folder; shell environment variables take precedence. `.env` is excluded from Git. Prefer the Settings screen for normal account setup.

| Variable | Purpose |
| --- | --- |
| `SCOUT_PORT` | Local web port from `1024` to `65535`; defaults to `3210` |
| `SCOUT_DATA_DIR` | Override the location of local application data |
| `SCOUT_NO_BROWSER` | Set to `1` to start without automatically opening a browser |
| `KALSHI_API_KEY_ID` | Optional API key ID supplied through the environment |
| `KALSHI_PRIVATE_KEY_PATH` | Optional absolute path to a PEM private key outside this repository |

This app is intended for one local instance and does not include public hosting. Do not expose its port to the internet.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| Unsupported Node.js version | Install Node.js 24 LTS, version 24.14 or later within 24.x, then reopen the launcher. |
| npm cannot be found | The Windows launcher can use Codex's bundled package manager when available. Otherwise install Node.js with npm included and reopen your terminal. |
| Dependency download fails | Check your connection and proxy settings, then launch again. |
| Port already in use | Check whether Scout is already running. Stop the old instance, or set `SCOUT_PORT` to an unused local port. |
| Browser does not open | Open `http://127.0.0.1:3210` manually, using your configured port if different. |
| No eligible games | Read the Games explanations. Timing, price, market mapping, or verified clock coverage may exclude them. |
| Live mode is unavailable | Resolve the readiness messages in Settings; do not bypass coverage or reconciliation checks. |
| An exit is still pending | Look for stale data, trading suspension, or unavailable bids. Check the account before taking manual action. |

## Development and private GitHub

The application uses TypeScript, React, a Node.js backend, and SQLite. The Windows and Linux launchers run the same application and use the same persisted data format.

The existing architecture is extended in place: `kalshi.ts` handles signed API mechanics; `strategy.ts` and `strategy-config.ts` handle entry rules and configuration; `exit-ladder.ts` handles pure target, allocation, and timing decisions; `order-manager.ts` manages order lifecycles through shared paper/live interfaces; `engine.ts` coordinates placement and account reconciliation; `recovery.ts` repairs provable local position mismatches; `store.ts` persists state in SQLite; and `trade-journal.ts`, `analytics.ts`, and `bucket-analytics.ts` handle observations and reporting. Live recovery uses persisted fill application order when available and rejects ambiguous older resting-order histories.

```sh
npm ci
npm run check
npm test
npm run build
npm start
```

For browser tests, install Chromium with `npx playwright install chromium`, then run `npm run test:browser`. On a fresh Linux system, use `npx playwright install --with-deps chromium` to include operating-system libraries. CI checks types, strategy/backend tests, and production builds on Windows and Linux, plus dashboard browser tests on Linux. Real account credentials must not be added to CI.

The intended private source repository is **Xzoa/kalshi-college-football-scout**. Keep local databases, account exports, `.env` files, PEM keys, and logs out of commits. To update a cloned copy, stop the app, pull the latest revision, then run the launcher again. It detects dependency and source changes before starting.

## Delivery verification — September 8, 2026

### Scalable first-half strategy, version 1.2

- Local Windows validation passed: 204 backend tests, 9 browser tests, TypeScript, production build, and the portable launcher. Startup remains paused in Practice mode with the saved risk limits unchanged.
- Windows and Ubuntu CI passed all 204 backend tests, type checks, and builds; all 9 browser tests passed on Ubuntu. [Verified version 1.2 CI run](https://github.com/Xzoa/kalshi-college-football-scout/actions/runs/34279181677).
- [Change report and complete file list](CHANGE_REPORT.md), [default strategy configuration](strategy.example.json), and [private draft pull request #1](https://github.com/Xzoa/kalshi-college-football-scout/pull/1).
- Changes are isolated on `feature/scalable-first-half-ladder`. Download or clone that branch to use this version before it is merged. Stop the app and back up its external data directory before changing versions; older versions do not understand staged resting orders, so do not downgrade with live positions or working orders.

### Streaming and net-results update

- Local validation: all 122 backend tests, all 6 browser tests, TypeScript checks, and the production build passed on Windows.
- Windows and Linux CI: all 122 backend tests, type checks, and builds passed on both platforms; all 6 browser tests passed on Ubuntu. [Verified version 1.1 GitHub Actions run](https://github.com/Xzoa/kalshi-college-football-scout/actions/runs/34252414569).
- Added authenticated streaming with REST fallback, prioritized position decisions, and pre-dispatch revalidation. No replay feature was added.
- Added exact net-performance breakdowns, attributed settlements, partial-fill reporting, and estimates based on available buyers. Practice and Live stay separate.
- Streaming protocol and order handling are checked with simulated transports. No authenticated stream connection or real-money order was used to validate this update; an API key is still needed to verify the connection on your computer.

### Original release

- Windows: production build, TypeScript checks, 75 backend tests, and 4 Chromium browser tests passed. The actual launcher was exercised with the bundled runtime, including dependency installation and startup.
- Public Kalshi data: discovered 478 game-winner markets and parsed real order books, fractional depth, pregame clocks, exchange status, and fee metadata. No account order was placed.
- Windows and Linux CI: type checks, all 75 backend tests, and production builds passed on both platforms. The 4 browser tests also passed on Ubuntu. [Verified GitHub Actions run](https://github.com/Xzoa/kalshi-college-football-scout/actions/runs/34234757023).
- Live trading: implemented and tested with simulated exchange responses. Authenticated account checks and real-money execution were not tested. Readiness checks remain enforced.
- GitHub: the source is kept in the private [Xzoa/kalshi-college-football-scout](https://github.com/Xzoa/kalshi-college-football-scout) repository. Local account data and credentials are excluded.

There is no claim of profitability. Purchase budgets limit intended new spending; fills, fees, illiquidity, and outages still matter. Review practice behavior and the visible readiness checks before deciding whether to activate Live mode.
