import test from "node:test";
import assert from "node:assert/strict";
import {
  allocateLadderQuantity, buildExitLadder, isHalftimeExitDue,
  roundMarketableSellPrice, roundSellPrice, shouldReplaceExit, trailingExitTriggered,
} from "./exit-ladder.ts";
import { DEFAULT_STRATEGY_CONFIG, parseStrategyConfig, strategySettings } from "./strategy-config.ts";
import { decideEntry, maximumPurchaseCost, quantityHundredths, type GameClock } from "./strategy.ts";

const centGrid = [{ start: 0, end: 10_000, step: 100 }];
const NOW = 1_800_000_000_000;
const config = parseStrategyConfig({});
const ladder = (entryPrice: number, entryQuantityHundredths = 100_000, changes: unknown = {}) => buildExitLadder({
  entryCostMicros: entryPrice * entryQuantityHundredths,
  entryQuantityHundredths, priceRanges: centGrid,
  config: parseStrategyConfig({ ...config, ...(changes as object) }),
});
const clock = (changes: Partial<GameClock> = {}): GameClock => ({
  status: "pregame", period: 0, secondsRemaining: null, reliable: true, observedAt: NOW, ...changes,
});
const entry = (price: number, quantity = 1_000, changes: Partial<Parameters<typeof decideEntry>[0]> = {}) => decideEntry({
  game: { id: "game", marketTicker: "TEAM", kickoffAt: NOW + 30 * 60_000, marketOpen: true, clock: clock() },
  book: { bids: [], asks: [{ price, quantity }], observedAt: NOW },
  risk: { openCost: 0, pendingCost: 0, realizedToday: 0, enteredGameIds: [], entriesPaused: false },
  now: NOW, settings: strategySettings(config), ...changes,
});

test("default configuration preserves budgets, enables halftime, and disables stops and churn", () => {
  assert.equal(config.min_entry_price, 0.01);
  assert.equal(config.max_entry_price, 0.1);
  assert.equal(config.max_position_cost, null);
  assert.equal(config.max_simultaneous_positions, null);
  assert.equal(config.runner_exit_mode, "halftime");
  assert.equal(config.halftime_exit_enabled, true);
  assert.equal(config.stop_loss_enabled, false);
  assert.equal(config.repricing_enabled, false);
  assert.equal(config.trailing_enabled, false);
  assert.deepEqual(config, DEFAULT_STRATEGY_CONFIG);
});

test("strict configuration rejects unknown liquidity gates, invalid fractions, and price ranges", () => {
  for (const invalid of [
    { min_liquidity: 1 }, { min_volume: 0 }, { max_spread: 0.1 },
    { min_entry_price: 0.02, max_entry_price: 0.01 }, { min_entry_price: 0.001 },
    { max_entry_price: 0.11 }, { max_position_cost: -1 },
    { take_profit_levels: [{ fraction: 0.8, entry_multiple: 2 }] },
    { take_profit_levels: [{ fraction: 1 }] },
    { take_profit_levels: [{ fraction: 0.5, runner: true }, { fraction: 0.5, runner: true }] },
    { take_profit_levels: [{ fraction: 1, runner: true, absolute_price: 0.5 }] },
    { take_profit_levels: [{ fraction: 1, entry_multiple: 1.12345 }] },
    { near_kickoff_grace_minutes: 2 },
  ]) assert.throws(() => parseStrategyConfig(invalid));
});

for (const [cents, targets] of [[1, [200, 300, 400]], [2, [400, 500, 800]], [5, [900, 1_300, 2_000]], [10, [1_800, 2_500, 4_000]]] as const) {
  test(`${cents}¢ entry is eligible without bids and has valid scalable cent targets`, () => {
    const decision = entry(cents * 100);
    assert.equal(decision.action, "buy");
    assert.ok(decision.order!.quantity > 0);
    assert.ok(decision.order!.maxCost <= 50_000);
    assert.equal(decision.order!.maxCost, maximumPurchaseCost(decision.order!.limitPrice, decision.order!.quantity));
    const levels = ladder(cents * 100);
    assert.deepEqual(levels.map(level => level.targetPrice), [...targets, null]);
    assert.deepEqual(levels.map(level => level.quantityHundredths), [25_000, 35_000, 25_000, 15_000]);
  });
}

test("1–10¢ entry buckets all remain eligible with only .01 contract of visible depth", () => {
  for (let cents = 1; cents <= 10; cents++) {
    const decision = entry(cents * 100, 0.01);
    assert.equal(decision.action, "buy", `${cents}¢ must not have a liquidity threshold`);
    assert.equal(decision.order!.quantity, 0.01);
  }
});

test("wide spreads and absent bids do not exclude a valid entry", () => {
  assert.equal(entry(1_000, 0.01, { book: { asks: [{ price: 1_000, quantity: 0.01 }], bids: [{ price: 1, quantity: 0.01 }], observedAt: NOW } }).action, "buy");
  assert.equal(entry(100, 0.01).action, "buy");
  assert.equal(entry(100, 0, { book: { bids: [], asks: [], observedAt: NOW } }).reason, "no_sellers");
});

test("entry range narrows inclusively and dollar risk scales quantity", () => {
  const narrowed = strategySettings(parseStrategyConfig({ min_entry_price: 0.02, max_entry_price: 0.05 }));
  assert.equal(entry(100, 1_000, { settings: narrowed }).reason, "price_below_limit");
  assert.equal(entry(200, 1_000, { settings: narrowed }).action, "buy");
  assert.equal(entry(500, 1_000, { settings: narrowed }).action, "buy");
  assert.equal(entry(501, 1_000, { settings: narrowed }).reason, "price_above_limit");
  assert.ok(entry(100).order!.quantity > entry(800).order!.quantity);
  const small = entry(100, 1_000, { settings: { maxPerGame: 100, maxCommitted: 100 } });
  assert.equal(small.order!.maxCost, 100);
  assert.equal(small.order!.quantity, 0.5);
});

test("count risk cap requires reconciled count and never replaces dollar limits", () => {
  assert.equal(entry(100, 1_000, { settings: { maxSimultaneousPositions: 1 } }).reason, "invalid_data");
  const risk = { openCost: 0, pendingCost: 0, realizedToday: 0, enteredGameIds: [], entriesPaused: false, activePositionCount: 1 };
  assert.equal(entry(100, 1_000, { settings: { maxSimultaneousPositions: 1 }, risk }).reason, "position_count_limit");
  assert.equal(entry(100, 1_000, { settings: { maxSimultaneousPositions: 1 }, risk: { ...risk, activePositionCount: 0, pendingCost: 250_000 } }).reason, "budget_exhausted");
});

test("optional near-kickoff entry requires fresh early Q1 and stays inside both grace windows", () => {
  const settings = strategySettings(parseStrategyConfig({ entry_window_end_minutes: 0, near_kickoff_grace_minutes: 2 }));
  const runningGame = { id: "game", marketTicker: "TEAM", kickoffAt: NOW - 60_000, marketOpen: true, clock: clock({ status: "in_progress", period: 1, secondsRemaining: 850 }) };
  assert.equal(entry(100, 1, { game: runningGame, settings }).action, "buy");
  assert.equal(entry(100, 1, { game: { ...runningGame, kickoffAt: NOW - 120_001 }, settings }).reason, "not_pregame");
  assert.equal(entry(100, 1, { game: { ...runningGame, clock: clock({ status: "in_progress", period: 1, secondsRemaining: 700 }) }, settings }).reason, "not_pregame");
  assert.equal(entry(100, 1, { game: { ...runningGame, clock: clock({ status: "in_progress", period: 2, secondsRemaining: 850 }) }, settings }).reason, "not_pregame");
});

test("absolute prices and optional absolute gains have explicit composable semantics", () => {
  const levels = [
    { fraction: 0.3, absolute_price: 0.11 },
    { fraction: 0.4, absolute_price: 0.13 },
    { fraction: 0.3, absolute_price: 0.16 },
  ];
  assert.deepEqual(ladder(800, 1_000, { take_profit_levels: levels }).map(level => level.targetPrice), [1_100, 1_300, 1_600]);
  assert.equal(ladder(100, 1_000, { take_profit_levels: [{ fraction: 1, entry_multiple: 1.75, min_absolute_gain: 0.03 }] })[0]!.targetPrice, 400);
  assert.equal(ladder(800, 1_000, { take_profit_levels: [{ fraction: 1, min_absolute_gain: 0.03 }] })[0]!.targetPrice, 1_100);
  assert.equal(ladder(800, 1_000, { take_profit_levels: [{ fraction: 1, absolute_price: 0.05 }] })[0]!.targetPrice, 500);
});

test("rounding follows piecewise exchange increments and caps strictly below $1", () => {
  const ranges = [{ start: 100, end: 500, step: 25 }, { start: 500, end: 10_000, step: 100 }];
  assert.equal(roundSellPrice(175.0001, ranges), 200);
  assert.equal(roundSellPrice(500.1, ranges), 600);
  assert.equal(roundSellPrice(15_000, ranges), 9_900);
  assert.equal(roundMarketableSellPrice(575, ranges), 500);
  assert.equal(roundMarketableSellPrice(1, ranges), 100);
  assert.equal(ladder(1_000, 100, { take_profit_levels: [{ fraction: 1, entry_multiple: 1_000 }] })[0]!.targetPrice, 9_900);
  assert.throws(() => roundSellPrice(100, []));
  assert.throws(() => roundSellPrice(100, [{ start: 0, end: 10_000, step: 0 }]));
  assert.throws(() => roundSellPrice(NaN, centGrid));
});

test("fractional average entry price is rounded from exact cost, not a rounded display average", () => {
  const levels = buildExitLadder({ entryCostMicros: 10_001, entryQuantityHundredths: 100, priceRanges: [{ start: 1, end: 9_999, step: 1 }], config });
  assert.equal(levels[0]!.targetPrice, 176);
  assert.equal(levels[1]!.targetPrice, 251);
  assert.equal(levels[2]!.targetPrice, 401);
});

test("tiny and partial entry allocations conserve all and only actual filled contracts", () => {
  for (const quantity of [1, 2, 3, 7, 99, 101, 37_000, 100_001]) {
    const levels = ladder(100, quantity);
    assert.equal(levels.reduce((sum, level) => sum + level.quantityHundredths, 0), quantity);
    assert.ok(levels.every(level => Number.isSafeInteger(level.quantityHundredths) && level.quantityHundredths >= 0));
  }
  assert.deepEqual(ladder(100, quantityHundredths(370)).map(level => level.quantityHundredths), [9_250, 12_950, 9_250, 5_550]);
  assert.deepEqual(allocateLadderQuantity(1, config.take_profit_levels), [0, 1, 0, 0]);
  assert.deepEqual(allocateLadderQuantity(3, config.take_profit_levels), [1, 1, 1, 0]);
});

test("runner modes leave a dedicated allocation and create a target only for fixed mode", () => {
  assert.equal(ladder(100, 10_000, { runner_exit_mode: "fixed_target" })[3]!.targetPrice, 800);
  assert.equal(ladder(100, 10_000, { runner_exit_mode: "fixed_target", runner_absolute_price: 0.25 })[3]!.targetPrice, 2_500);
  for (const mode of ["halftime", "trailing", "hold_through_game"])
    assert.equal(ladder(100, 10_000, { runner_exit_mode: mode })[3]!.targetPrice, null);
});

test("verified halftime cutoff catches a skipped clock update but ignores stale clocks", () => {
  assert.equal(isHalftimeExitDue(clock({ status: "in_progress", period: 2, secondsRemaining: 121 }), NOW, config), false);
  for (const gameClock of [
    clock({ status: "in_progress", period: 2, secondsRemaining: 120 }),
    clock({ status: "halftime", period: 2, secondsRemaining: 0 }),
    clock({ status: "in_progress", period: 3, secondsRemaining: 890 }),
    clock({ status: "final", period: 4, secondsRemaining: 0 }),
  ]) assert.equal(isHalftimeExitDue(gameClock, NOW, config), true);
  assert.equal(isHalftimeExitDue(clock({ status: "halftime", observedAt: NOW - 90_001 }), NOW, config), false);
  assert.equal(isHalftimeExitDue(clock({ status: "halftime" }), NOW, { ...config, halftime_exit_enabled: false }), false);
  assert.equal(isHalftimeExitDue(null, NOW, config), false);
});

test("trailing waits for activation and a retracement; a missing bid is not an executable exit", () => {
  const base = { entryPrice: 100, activationMultiple: 2, drawdown: 0.25 };
  assert.equal(trailingExitTriggered({ ...base, highestBid: 150, currentBid: 100 }), false);
  assert.equal(trailingExitTriggered({ ...base, highestBid: 1_000, currentBid: 900 }), false);
  assert.equal(trailingExitTriggered({ ...base, highestBid: 1_000, currentBid: 750 }), true);
  assert.equal(trailingExitTriggered({ ...base, highestBid: 1_000, currentBid: null }), false);
});

test("replacement requires opt-in, meaningful improvement, and both configured waiting intervals", () => {
  const base = { now: NOW, lastPlacedAt: NOW - 30_000, currentPrice: 200, proposedPrice: 300, config };
  assert.equal(shouldReplaceExit(base), false);
  const enabled = { ...config, repricing_enabled: true };
  assert.equal(shouldReplaceExit({ ...base, config: enabled }), true);
  assert.equal(shouldReplaceExit({ ...base, config: enabled, proposedPrice: 299 }), false);
  assert.equal(shouldReplaceExit({ ...base, config: enabled, lastPlacedAt: NOW - 29_999 }), false);
  assert.equal(shouldReplaceExit({ ...base, config: { ...enabled, minimum_replacement_seconds: 60 } }), false);
  assert.equal(shouldReplaceExit({ ...base, config: enabled, proposedPrice: 100 }), false);
});
