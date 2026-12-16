import test from "node:test";
import assert from "node:assert/strict";
import {
  allocatedCost,
  conservativeFee,
  decideEntry,
  decideExit,
  DEFAULT_SETTINGS,
  dollarsToUnits,
  maximumPurchaseCost,
  quantityHundredths,
  simulateOrder,
  takerFee,
  tradingDay,
  unitsToDollars,
  type GameClock,
  type OrderBook,
  type RiskState,
  type StrategyGame,
  type StrategyPosition,
} from "./strategy.ts";

const NOW = Date.parse("2026-09-12T19:00:00Z");
const clock = (changes: Partial<GameClock> = {}): GameClock => ({
  status: "pregame",
  period: 0,
  secondsRemaining: null,
  observedAt: NOW,
  reliable: true,
  ...changes,
});
const game = (changes: Partial<StrategyGame> = {}): StrategyGame => ({
  id: "college-game-1",
  marketTicker: "KXNCAAFGAME-TEAM",
  kickoffAt: NOW + 30 * 60_000,
  clock: clock(),
  marketOpen: true,
  ...changes,
});
const book = (changes: Partial<OrderBook> = {}): OrderBook => ({
  bids: [{ price: 700, quantity: 1_000 }],
  asks: [{ price: 900, quantity: 1_000 }],
  observedAt: NOW,
  ...changes,
});
const risk = (changes: Partial<RiskState> = {}): RiskState => ({
  openCost: 0,
  pendingCost: 0,
  realizedToday: 0,
  enteredGameIds: [],
  entriesPaused: false,
  ...changes,
});
const position = (
  changes: Partial<StrategyPosition> = {},
): StrategyPosition => ({
  quantity: 40,
  costBasis: 32_000,
  entryFees: 400,
  ...changes,
});
const enter = (changes: Partial<Parameters<typeof decideEntry>[0]> = {}) =>
  decideEntry({
    game: game(),
    book: book(),
    risk: risk(),
    now: NOW,
    ...changes,
  });
const leave = (changes: Partial<Parameters<typeof decideExit>[0]> = {}) =>
  decideExit({
    game: game(),
    book: book(),
    position: position(),
    now: NOW,
    ...changes,
  });

test("purchase includes ten cents, including sub-cent prices inside the configured range", () => {
  assert.equal(
    enter({ book: book({ asks: [{ price: 999, quantity: 50 }] }) }).action,
    "buy",
  );
  assert.equal(
    enter({ book: book({ asks: [{ price: 1_000, quantity: 50 }] }) }).action,
    "buy",
  );
  assert.equal(
    enter({ book: book({ asks: [{ price: 1_100, quantity: 50 }] }) }).reason,
    "price_above_limit",
  );
});

test("60-minute and five-minute entry boundaries are inclusive", () => {
  for (const minutes of [60, 5])
    assert.equal(
      enter({ game: game({ kickoffAt: NOW + minutes * 60_000 }) }).action,
      "buy",
    );
  for (const milliseconds of [60 * 60_000 + 1, 5 * 60_000 - 1, -1]) {
    assert.equal(
      enter({ game: game({ kickoffAt: NOW + milliseconds }) }).reason,
      "outside_entry_window",
    );
  }
});

test("confirmed fresh pregame is required; postponed and running games are skipped", () => {
  for (const state of [
    "in_progress",
    "postponed",
    "cancelled",
    "halftime",
    "final",
  ] as const) {
    assert.equal(
      enter({
        game: game({
          clock: clock({ status: state, period: 1, secondsRemaining: 600 }),
        }),
      }).reason,
      "not_pregame",
    );
  }
  for (const missing of [
    null,
    clock({ reliable: false }),
    clock({ status: "unknown" }),
    clock({ observedAt: NOW - 90_001 }),
  ]) {
    assert.equal(
      enter({ game: game({ clock: missing }) }).reason,
      "clock_unavailable",
    );
  }
});

test("delayed game uses its updated scheduled kickoff but never estimates a running clock", () => {
  assert.equal(
    enter({ game: game({ kickoffAt: NOW + 75 * 60_000 }) }).reason,
    "outside_entry_window",
  );
  assert.equal(
    enter({ game: game({ kickoffAt: NOW - 5 * 60_000 }) }).reason,
    "outside_entry_window",
  );
  assert.equal(
    leave({
      game: game({
        clock: clock({
          status: "in_progress",
          period: 2,
          secondsRemaining: null,
        }),
      }),
    }).reason,
    "clock_failure_exit",
  );
});

test("one entry campaign per game covers other team markets and completed positions", () => {
  const decision = enter({
    game: game({ marketTicker: "KXNCAAFGAME-OTHERTEAM" }),
    risk: risk({ enteredGameIds: ["college-game-1"] }),
  });
  assert.equal(decision.reason, "already_entered");
});

test("purchase reservations cover price at limit and all conservative fees", () => {
  const decision = enter();
  assert.equal(decision.action, "buy");
  assert.equal(decision.order!.quantity, 50);
  assert.equal(decision.order!.maxCost, 50_000);
  assert.ok(decision.order!.estimatedNet <= decision.order!.maxCost);
  assert.ok(decision.order!.maxCost <= DEFAULT_SETTINGS.maxPerGame);
  assert.ok(maximumPurchaseCost(901, 1) >= 901 + takerFee(901, 1));
});

test("open positions and pending purchases both consume the total allowance", () => {
  const decision = enter({
    risk: risk({ openCost: 200_000, pendingCost: 40_000 }),
  });
  assert.equal(decision.order!.maxCost, 10_000);
  assert.equal(decision.order!.quantity, 10);
  assert.equal(
    enter({ risk: risk({ openCost: 200_000, pendingCost: 50_000 }) }).reason,
    "budget_exhausted",
  );
  assert.equal(
    enter({ risk: risk({ pendingCost: 249_999 }) }).reason,
    "budget_exhausted",
  );
});

test("daily realized loss limit is inclusive and does not disable exits", () => {
  assert.equal(
    enter({ risk: risk({ realizedToday: -100_000 }) }).reason,
    "daily_loss_limit",
  );
  assert.equal(
    enter({ risk: risk({ realizedToday: -100_001 }) }).reason,
    "daily_loss_limit",
  );
  assert.equal(enter({ risk: risk({ realizedToday: -99_999 }) }).action, "buy");
  assert.equal(
    enter({ risk: risk({ entriesPaused: true }) }).reason,
    "entries_paused",
  );
  assert.equal(leave({ forceClose: true }).action, "sell");
});

test("absent sellers are explicit and displayed last prices cannot create fills", () => {
  assert.equal(enter({ book: book({ asks: [] }) }).reason, "no_sellers");
  assert.equal(
    enter({ book: book({ asks: [{ price: 800, quantity: 0 }] }) }).reason,
    "no_sellers",
  );
});

test("entry consumes multiple levels without violating worst-case order reservation", () => {
  const decision = enter({
    book: book({
      asks: [
        { price: 900, quantity: 100 },
        { price: 700, quantity: 5 },
      ],
    }),
  });
  assert.equal(decision.order!.quantity, 50);
  assert.equal(decision.order!.limitPrice, 900);
  assert.deepEqual(
    decision.order!.fills.map((fill) => [fill.price, fill.quantity]),
    [
      [700, 5],
      [900, 45],
    ],
  );
  assert.equal(decision.order!.maxCost, 50_000);
});

test("entry ignores asks above the inclusive cap and retains cheap depth if next price is unaffordable", () => {
  const first = enter({
    book: book({
      asks: [
        { price: 700, quantity: 2 },
        { price: 1_001, quantity: 100 },
      ],
    }),
  });
  assert.equal(first.order!.quantity, 2);
  assert.equal(first.order!.limitPrice, 700);
  const second = enter({
    book: book({
      asks: [
        { price: 500, quantity: 80 },
        { price: 900, quantity: 100 },
      ],
    }),
  });
  assert.equal(second.order!.quantity, 80);
  assert.equal(second.order!.limitPrice, 500);
});

test("stale or future market data and closed markets never produce orders", () => {
  for (const invalidBook of [
    null,
    book({ observedAt: NOW - 30_001 }),
    book({ observedAt: NOW + 5_001 }),
    book({ valid: false }),
  ]) {
    assert.equal(enter({ book: invalidBook }).reason, "stale_market");
    const exit = leave({ book: invalidBook, forceClose: true });
    assert.equal(exit.action, "hold");
    assert.equal(exit.exitReason, "manual_close");
    assert.equal(exit.order, undefined);
  }
  assert.equal(
    enter({ game: game({ marketOpen: false }) }).reason,
    "market_closed",
  );
  assert.equal(
    leave({ game: game({ marketOpen: false }), forceClose: true }).reason,
    "market_closed",
  );
});

test("profit exit checks executable bids against weighted average cost exactly", () => {
  assert.equal(
    leave({ book: book({ bids: [{ price: 1_599, quantity: 100 }] }) }).reason,
    "waiting_for_target",
  );
  assert.equal(
    leave({ book: book({ bids: [{ price: 1_600, quantity: 100 }] }) }).reason,
    "profit_target",
  );
  const fractionalAverage = position({
    quantity: 3,
    costBasis: 2_401,
    entryFees: 0,
  });
  assert.equal(
    leave({
      position: fractionalAverage,
      book: book({ bids: [{ price: 1_600, quantity: 3 }] }),
    }).reason,
    "waiting_for_target",
  );
  assert.equal(
    leave({
      position: fractionalAverage,
      book: book({ bids: [{ price: 1_601, quantity: 3 }] }),
    }).reason,
    "profit_target",
  );
});

test("profit taking only fills target-priced depth and reports remaining holding", () => {
  const decision = leave({
    book: book({
      bids: [
        { price: 1_600, quantity: 4 },
        { price: 1_599, quantity: 100 },
      ],
    }),
  });
  assert.equal(decision.reason, "profit_target");
  assert.equal(decision.order!.quantity, 4);
  assert.equal(decision.order!.remaining, 36);
  assert.equal(decision.order!.limitPrice, 1_600);
});

test("a doubled price must leave strictly positive proceeds after allocated entry and exit fees", () => {
  const decision = leave({
    position: position({ entryFees: 40_000 }),
    book: book({ bids: [{ price: 1_600, quantity: 100 }] }),
  });
  assert.equal(decision.reason, "target_not_profitable");
  assert.equal(decision.order, undefined);
});

test("Q2 cutoff includes 2:00 and follows a skipped timestamp into halftime or later", () => {
  assert.equal(
    leave({
      game: game({
        clock: clock({
          status: "in_progress",
          period: 2,
          secondsRemaining: 121,
        }),
      }),
    }).reason,
    "waiting_for_target",
  );
  for (const state of [
    clock({ status: "in_progress", period: 2, secondsRemaining: 120 }),
    clock({ status: "in_progress", period: 2, secondsRemaining: 119 }),
    clock({ status: "halftime", period: 2, secondsRemaining: 0 }),
    clock({ status: "in_progress", period: 3, secondsRemaining: 899 }),
    clock({ status: "final", period: 4, secondsRemaining: 0 }),
  ]) {
    const decision = leave({ game: game({ clock: state }) });
    assert.equal(decision.reason, "halftime_cutoff");
    assert.equal(decision.action, "sell");
    assert.ok(decision.order!.estimatedNet < position().costBasis);
  }
});

test("clock failures trigger an early exit using fresh market data", () => {
  for (const missing of [
    null,
    clock({ reliable: false }),
    clock({ observedAt: NOW - 90_001 }),
    clock({ status: "unknown" }),
    clock({ status: "in_progress", period: 0, secondsRemaining: 500 }),
    clock({ status: "in_progress", period: 1, secondsRemaining: 901 }),
  ]) {
    assert.equal(
      leave({ game: game({ clock: missing }) }).reason,
      "clock_failure_exit",
    );
  }
  assert.equal(
    leave({ game: game({ clock: clock({ status: "postponed" }) }) }).reason,
    "game_interrupted",
  );
  assert.equal(
    leave({ game: game({ clock: clock({ status: "cancelled" }) }) }).reason,
    "game_interrupted",
  );
});

test("no buyers leaves holdings open and preserves required exit reason", () => {
  const decision = leave({
    game: game({ clock: null }),
    book: book({ bids: [] }),
  });
  assert.equal(decision.reason, "no_buyers");
  assert.equal(decision.action, "hold");
  assert.equal(decision.exitReason, "clock_failure_exit");
  assert.equal(decision.order, undefined);
});

test("fractional residual positions can close without rounding away or overselling", () => {
  const decision = leave({
    forceClose: true,
    position: position({ quantity: 0.25, costBasis: 200, entryFees: 5 }),
    book: book({
      bids: [
        { price: 700, quantity: 0.1 },
        { price: 600, quantity: 0.11 },
      ],
    }),
  });
  assert.equal(decision.order!.quantity, 0.21);
  assert.equal(decision.order!.remaining, 0.04);
  assert.deepEqual(
    decision.order!.fills.map((fill) => fill.quantity),
    [0.1, 0.11],
  );
});

test("fractional depth is eligible, including less than one contract", () => {
  const decision = enter({
    book: book({
      asks: [
        { price: 800, quantity: 0.25 },
        { price: 900, quantity: 1.25 },
      ],
    }),
  });
  assert.equal(decision.order!.quantity, 1.5);
  assert.deepEqual(
    decision.order!.fills.map((fill) => fill.quantity),
    [0.25, 1.25],
  );
  assert.equal(
    enter({ book: book({ asks: [{ price: 800, quantity: 0.99 }] }) }).action,
    "buy",
  );
});

test("fractional profit target uses integer ratios", () => {
  const smallPosition = position({
    quantity: 0.25,
    costBasis: 200,
    entryFees: 1,
  });
  assert.equal(
    leave({
      position: smallPosition,
      book: book({ bids: [{ price: 1_599, quantity: 0.25 }] }),
    }).reason,
    "waiting_for_target",
  );
  assert.equal(
    leave({
      position: smallPosition,
      book: book({ bids: [{ price: 1_600, quantity: 0.25 }] }),
    }).reason,
    "profit_target",
  );
});

test("simulation is pure, sorts depth, honors limits and returns partial execution", () => {
  const levels = Object.freeze(
    [
      { price: 800, quantity: 1 },
      { price: 900, quantity: 0.25 },
      { price: 600, quantity: 20 },
    ].map((level) => Object.freeze(level)),
  );
  const result = simulateOrder({
    side: "sell",
    levels,
    quantity: 2,
    limitPrice: 700,
  });
  assert.equal(result.quantity, 1.25);
  assert.equal(result.remaining, 0.75);
  assert.deepEqual(
    result.fills.map((fill) => fill.price),
    [900, 800],
  );
  assert.deepEqual(
    levels.map((level) => level.price),
    [800, 900, 600],
  );
});

test("empty simulation remains unfilled and amounts stay zero", () => {
  const result = simulateOrder({
    side: "buy",
    levels: [],
    quantity: 5,
    limitPrice: 900,
  });
  assert.equal(result.quantity, 0);
  assert.equal(result.remaining, 5);
  assert.equal(result.estimatedNet, 0);
});

test("fee math follows fixed precision schedule and conservative split fee never understates aggregate fee", () => {
  assert.equal(takerFee(5_000, 100), 17_500);
  assert.equal(takerFee(900, 1), 58);
  assert.equal(takerFee(900, 0.25), 15);
  assert.equal(
    takerFee(900, 1, { rateBps: 0, multiplierBps: 10_000, roundingUnit: 1 }),
    0,
  );
  assert.equal(
    takerFee(900, 1, { rateBps: 700, multiplierBps: 20_000, roundingUnit: 1 }),
    115,
  );
  for (const price of [1, 10, 100, 555, 900, 5_000, 9_999])
    for (const count of [0.01, 0.25, 1, 5, 100]) {
      assert.ok(conservativeFee(price, count) >= takerFee(price, count));
    }
});

test("notional estimates round conservatively for sub-cent fractional fills", () => {
  const levels = [{ price: 901, quantity: 0.25 }];
  assert.equal(
    simulateOrder({ side: "buy", levels, quantity: 0.25, limitPrice: 901 })
      .estimatedNotional,
    226,
  );
  assert.equal(
    simulateOrder({ side: "sell", levels, quantity: 0.25, limitPrice: 901 })
      .estimatedNotional,
    225,
  );
  assert.equal(allocatedCost(101, 0.25, 1), 26);
});

test("invalid quantities, risk, settings and books fail closed", () => {
  for (const quantity of [-1, 0.001, NaN, Infinity]) {
    assert.equal(
      leave({ position: position({ quantity }) }).reason,
      "invalid_data",
    );
    assert.equal(
      enter({ book: book({ asks: [{ price: 800, quantity }] }) }).reason,
      "invalid_data",
    );
  }
  assert.equal(
    enter({ risk: risk({ pendingCost: -1 }) }).reason,
    "invalid_data",
  );
  assert.equal(
    enter({ settings: { minEntryPrice: 1_001, maxEntryPrice: 1_000 } }).reason,
    "invalid_data",
  );
  assert.equal(enter({ settings: { maxPerGame: NaN } }).reason, "invalid_data");
  assert.equal(
    leave({ position: position({ quantity: 0 }) }).reason,
    "no_position",
  );
  assert.throws(() =>
    simulateOrder({
      side: "buy",
      levels: [{ price: 0, quantity: 1 }],
      quantity: 1,
      limitPrice: 900,
    }),
  );
});

test("decimal conversions are exact and reject excess precision", () => {
  assert.equal(dollarsToUnits("0.0001"), 1);
  assert.equal(dollarsToUnits("5"), 50_000);
  assert.equal(dollarsToUnits("-10.0012"), -100_012);
  assert.equal(unitsToDollars(-100_012), "-10.0012");
  assert.equal(quantityHundredths(0.29), 29);
  assert.equal(quantityHundredths(10.01), 1001);
  assert.throws(() => dollarsToUnits("0.00001"));
  assert.throws(() => dollarsToUnits("1e4"));
  assert.throws(() => quantityHundredths(0.001));
});

test("daily loss calendar follows configured timezone and daylight saving boundaries", () => {
  assert.equal(
    tradingDay(Date.parse("2026-09-09T00:30:00Z"), "UTC"),
    "2026-09-09",
  );
  assert.equal(
    tradingDay(Date.parse("2026-09-09T00:30:00Z"), "America/New_York"),
    "2026-09-08",
  );
  assert.equal(
    tradingDay(Date.parse("2026-11-01T05:30:00Z"), "America/New_York"),
    "2026-11-01",
  );
  assert.equal(
    tradingDay(Date.parse("2026-11-01T06:30:00Z"), "America/New_York"),
    "2026-11-01",
  );
  assert.throws(() => tradingDay(NOW, "Invalid/Timezone"));
});
