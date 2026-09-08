# College Football Scout

A private, local dashboard for following low-priced college-football winner contracts on Kalshi. It explains which games qualify, what the strategy would buy, and why a position is waiting or being closed.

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
| Entry price | Strictly below 10¢ for a contract paying $1 if the selected team wins |
| Per-game purchase budget | $5 including estimated fees |
| Total committed budget | $25 across open positions and pending purchases |
| Profit target | Try to sell when executable bids reach twice the average entry price and the sale would cover purchase cost and fees |
| Time exit | At 2:00 remaining in the second quarter, try to sell remaining contracts at available bids, even at a loss |
| Daily loss limit | Stop new purchases after $10 of realized net losses in the configured day; defaults to the computer's timezone, with UTC as a fallback |
| Repeat buying | One entry campaign per game; no averaging down or re-entry after closing |

For example, a qualifying contract offered at **7¢** has a **14¢** price target. The app considers executable prices and fees, not just the last trade shown on a chart. A low price is not evidence that a contract is undervalued: this is a mechanical price-trigger strategy, not a prediction model.

Spreads, point totals, player props, and season-long markets are outside the strategy. If a game cannot be matched confidently or its clock is unavailable, the app skips it and explains why. It does not guess halftime from elapsed wall time. If an update skips directly past the exit threshold, it acts on the first later update.

## Reading the dashboard

- **Overview:** mode, streaming/fallback health, money committed, realized results, recorded fees, completed trades, and remaining exposure.
- **Games:** potential entries and a plain-language explanation when a game does not qualify.
- **Positions:** entry price, target, remaining contracts, exit progress, and an estimate based on the quantity current buyers actually want. Estimated sale fees are included. A partial sale estimate never prices the rest of the position at zero.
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

- **Stale prices:** the engine pauses trading until market data is fresh again.
- **Clock failure while holding:** it requests an early exit using fresh market data.
- **No buyers or partial sales:** the position remains visible as open or partially closed. Outstanding exits are retried when trading is available.
- **Uncertain order response:** the engine reconciles with the account before attempting another order, to avoid duplicates.
- **Restart:** saved trading mode and positions are restored, orders are reconciled, and new purchases remain paused until you choose **Start scouting**. Existing positions continue to be managed.
- **Daily loss limit reached:** new purchases stop; existing positions continue to be managed.

Practice fills use available order-book depth and conservative estimated fees, including partial fills. They cannot reproduce queue priority, competition from other traders, or all live execution conditions. Whole-contract purchases can fill fractionally; Scout keeps and manages those remaining fractions.

With API credentials, Scout subscribes to Kalshi's [streaming order books](https://docs.kalshi.com/websockets/orderbook-updates) for held positions and upcoming games (up to 250 markets, prioritizing holdings). Coherent price updates trigger a decision pass without waiting for the next scheduled scan. Bursts are combined over 75 milliseconds; actual reaction time also includes queued work, account checks, network latency, and exchange processing. Discovery runs in the background while positions are open, and exits take priority over scouting new entries.

Streaming checks sequence continuity, timestamps, matching heartbeat responses, and complete snapshots. Missing updates or a disconnected stream invalidate its cached prices. Reconnection backs off and signs in again; ordinary REST price checks provide a fallback. A planned streaming order has a two-second dispatch deadline and rechecks connection validity immediately before sending. A brief price jump may still be missed, and a submitted order may not fill.

Game clocks, market discovery, and account reconciliation continue through REST checks, with a five-second pause between scan cycles and longer waits during failures. Candidate checks rotate through up to 12 markets each cycle. Streaming prices do not imply a streaming game clock. Indicative prices in the Games list are for scouting; an entry always requires a fresh order book. The existing price target remains twice the average entry price, with a positive estimate after fees; smaller rises do not trigger that target.

## Understanding results after fees

**Realized net result** is the result of completed sales and settlements, including partial sales, after their allocated purchase cost and recorded purchase/sale fees. A position counts as one completed trade only when it has no remaining contracts and no unresolved orders. Several partial sale fills do not become several winning trades.

**Fees recorded** includes fees on still-open purchases as well as sales. It therefore differs from **Fees on realized activity**, which includes only fees associated with the realized result. Practice fees and results are estimates; Live amounts come from reconciled fills. Older saved records that lack enough detail show an unavailable breakdown instead of invented values.

**Open positions — estimate** is separate from realized results. Scout works through current buyer prices and quantities, subtracts estimated sale fees, and compares the available portion with its allocated purchase cost and fees. Missing buyers, stale prices, unverified fees, or unresolved orders can leave some or all of the position unpriced. That remainder remains exposure; an unavailable value is not zero. Partial fills and orders awaiting confirmation stay visible.

Within a Practice session, simulated fills consume a conservative local allowance of displayed liquidity. Repeated scans, heartbeat timestamps, and changes at other price levels do not refill that allowance; additional displayed availability does. This allowance resets on restart and cannot reproduce competing orders or exact queue position. This is accounting and execution estimation, not a historical replay feature or evidence that the strategy is profitable.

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
