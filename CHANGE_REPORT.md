# Scalable first-half strategy — version 1.2

The existing TypeScript/React/SQLite app was extended on `feature/scalable-first-half-ladder`. The signed Kalshi client, streaming order books, existing financial accounting, local authentication, dashboard, and Windows/Linux launchers remain in use.

## Entry and selling behavior

- Entries accept every valid exchange price from 1¢ through 10¢, inclusive. There is no liquidity, volume, spread, or minimum-depth eligibility threshold. No bids and very small available ask quantities are supported. Without an executable ask the bot waits; it does not invent a purchase from a last-trade price.
- Sizing uses the existing fee-inclusive dollar budgets. The optional strategy position-cost cap can tighten the per-game limit. Saved limits remain $5/game, $25 total committed exposure, and $10 daily realized loss; no bankroll increase was applied. One entry campaign per game remains enforced.
- Actual confirmed entry fills create resting limit sells: 25% at 1.75× entry, 35% at 2.5×, 25% at 4×, and a 15% runner. Exact quantities are allocated in hundredths of a contract; exchange-specific price increments determine upward target rounding and the maximum price below $1. For a 370-contract fill, the allocations are 92.5, 129.5, 92.5, and 55.5 contracts.
- Absolute target prices, entry multiples, and minimum absolute gains can be combined. A level uses the maximum of its configured price expressions. Existing positions retain their entry-time configuration when settings change.
- Default exits rest without repricing. Optional upward repricing and trailing exits obey replacement intervals and price-change thresholds. Partial fills are accounted exactly, cancellations are confirmed before replacements, and total reserved sells cannot exceed held contracts. Live sells also use the exchange's reduce-only flag.
- At the default Q2 2:00 cutoff, remaining targets are canceled and reconciled before a bounded limit handles the remainder. The default runner exits with that remainder. No-bid and partial-fill remainders stay recorded and managed. Runner hold-through-game, other runner exits, alternative halftime modes, and optional stops are configurable. Traditional stops are disabled by default.

## Configuration

Use **Settings → First-half strategy**. The advanced editor exposes every setting in [strategy.example.json](strategy.example.json), which matches the defaults. Money in that configuration is dollars; fractions are proportions of the actual original fill.

```json
{
  "min_entry_price": 0.01,
  "max_entry_price": 0.10,
  "max_position_cost": null,
  "max_simultaneous_positions": null,
  "take_profit_levels": [
    {"fraction": 0.25, "entry_multiple": 1.75},
    {"fraction": 0.35, "entry_multiple": 2.50},
    {"fraction": 0.25, "entry_multiple": 4.00},
    {"fraction": 0.15, "runner": true}
  ],
  "runner_exit_mode": "halftime",
  "halftime_exit_enabled": true,
  "halftime_exit_mode": "marketable_limit",
  "halftime_exit_seconds_remaining": 120,
  "halftime_limit_price": 0.01,
  "halftime_retry_seconds": 30,
  "repricing_enabled": false,
  "minimum_replacement_seconds": 15,
  "minimum_price_improvement": 0.01,
  "trailing_enabled": false,
  "stop_loss_enabled": false
}
```

`max_position_cost: null` inherits the saved per-game budget; `max_simultaneous_positions: null` leaves the existing aggregate dollar limit in charge. Buying defaults to 60–5 minutes before kickoff. To permit near-kickoff entries, set `entry_window_end_minutes` to 0 and optionally set `near_kickoff_grace_minutes`; late entries still require a verified early Q1 clock.

## Records and analytics

SQLite persists order intentions before submission, exchange order/fill IDs, requested and filled quantities, original and remaining basis, exact fees, per-stage sales, realized events, and paper depth consumption. Position journals record entry bid/ask/spread/depth, observed first-half bid/ask/trade highs, visible exit value, target touches and depth estimates, halftime observations and attempts. Average entry/exit prices and P&L derive from actual fill amounts rather than requested orders.

The Analytics page contains all ten entry-price buckets and the requested multiple/cent-gain reach rates, highs, returns, P&L, win/loss statistics, fees, and realized drawdown. Reach rates use observed bids in completed first-half observation cohorts, including observed no-bid markets. A touched bid is not proof that every contract could sell. Open/closed trades, incomplete observations, and unavailable financial detail remain distinguishable. Closed positions continue being observed through the first half while the app is running.

## Verification

- Local Windows: 204 backend tests, 9 Chromium browser tests, TypeScript checks, production build, and the portable launcher passed.
- Tests cover 1/2/5/10¢ entries, all ten price buckets, rounding, tiny allocation, partial entries/exits, rapid 1→10¢ moves, competing exit stages, cancellation races, no-bid markets, halftime remainders, recovery, fee precision, and unchanged-order polling.
- Startup was checked using public Kalshi data: 478 discovered markets, ten analytics buckets, paused Practice mode, no positions, and no API key configured. No real-money order or live activation was used for testing.
- Private GitHub CI passed on Windows and Ubuntu: all 204 backend tests, type checks, and builds; Ubuntu also passed all 9 browser tests. [Verified implementation run](https://github.com/Xzoa/kalshi-college-football-scout/actions/runs/34279181677). The isolated changes are available in [draft pull request #1](https://github.com/Xzoa/kalshi-college-football-scout/pull/1).

## Practical limits and recovery

Paper mode uses the same strategy and order lifecycle with conservative visible-depth fills and estimated fees. It cannot reproduce competing traders, queue priority, maker-fee benefits, or unseen liquidity. Resting orders may fill while the application is disconnected; the app reconciles them on return. Public trade-print sampling, REST reconciliation, throttling, and network delays can miss brief moves. A missing trustworthy clock prevents declaring halftime; the bot keeps managing resting exits instead of guessing a clock or imposing an unconfigured stop.

The exchange is authoritative for live quantities and orders. Attributable detailed fills can repair an incorrectly closed local record. Unrelated manual trades, missing/ambiguous old fill histories, or an ambiguous submission that cannot be found remain blocked for investigation rather than being silently adopted or resubmitted. Keep the computer awake and the launcher running. A halftime price floor can intentionally leave contracts unsold if no buyer meets it.

No secrets or local account database are included in source control. Source changes are isolated on a feature branch. Before changing versions or moving computers, stop the app and back up the external application data directory; do not downgrade while live positions or working orders remain. The older version does not understand staged resting exits.

## Files changed

- `README.md`, `CHANGE_REPORT.md`, `strategy.example.json`, `package.json`, `package-lock.json`
- `server/strategy.ts`, `server/strategy.test.ts`, `server/strategy-config.ts`
- `server/exit-ladder.ts`, `server/exit-ladder.test.ts`
- `server/order-manager.ts`, `server/order-manager.test.ts`
- `server/engine.ts`, `server/engine.test.ts`, `server/index.ts`, `server/store.ts`
- `server/kalshi.ts`, `server/kalshi.test.ts`, `server/paper-liquidity.ts`
- `server/trade-journal.ts`, `server/trade-journal.test.ts`
- `server/bucket-analytics.ts`, `server/bucket-analytics.test.ts`, `server/analytics.ts`
- `server/recovery.ts`, `server/recovery.test.ts`, `server/safety-audit.test.ts`
- `src/App.tsx`, `src/api.ts`, `src/styles.css`, `tests/dashboard.spec.ts`
