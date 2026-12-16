/** Pure strategy decisions. Every amount is an integer in $0.0001 units. */
export const DOLLAR = 10_000;

export interface BookLevel {
  price: number;
  quantity: number;
}
export interface OrderBook {
  bids: readonly BookLevel[];
  asks: readonly BookLevel[];
  observedAt: number;
  valid?: boolean;
}
export type GameStatus =
  | "pregame"
  | "in_progress"
  | "halftime"
  | "final"
  | "postponed"
  | "cancelled"
  | "unknown";
export interface GameClock {
  status: GameStatus;
  period: number | null;
  secondsRemaining: number | null;
  observedAt: number;
  reliable: boolean;
}
export interface StrategyGame {
  id: string;
  marketTicker: string;
  kickoffAt: number;
  clock: GameClock | null;
  marketOpen: boolean;
}
/** Cost and entry fees refer to the remaining quantity, not lifetime purchases. */
export interface StrategyPosition {
  quantity: number;
  costBasis: number;
  entryFees: number;
  /** Live accounting can preserve exchange precision rather than round a small residual. */
  costBasisMicros?: number;
  entryFeesMicros?: number;
  /** Original purchase basis remains unchanged after partial sales. */
  initialCostMicros?: number;
  initialQuantityHundredths?: number;
}
export interface RiskState {
  openCost: number;
  pendingCost: number;
  realizedToday: number;
  enteredGameIds: readonly string[];
  entriesPaused: boolean;
  /** Open campaigns plus unresolved entry reservations, when a count limit is configured. */
  activePositionCount?: number;
}
export interface FeeSchedule {
  rateBps: number;
  multiplierBps: number;
  roundingUnit: number;
}
export const DEFAULT_FEE_SCHEDULE: Readonly<FeeSchedule> = Object.freeze({
  rateBps: 700,
  multiplierBps: 10_000,
  roundingUnit: 1,
});
export interface StrategySettings {
  minEntryPrice: number;
  maxEntryPrice: number;
  nearKickoffGraceMinutes: number;
  /** Optional cap; zero means the existing dollar budgets are the only exposure cap. */
  maxSimultaneousPositions: number;
  maxPerGame: number;
  maxCommitted: number;
  dailyLossLimit: number;
  entryWindowStartMinutes: number;
  entryWindowEndMinutes: number;
  exitSecondsRemaining: number;
  maxBookAgeMs: number;
  maxClockAgeMs: number;
  futureToleranceMs: number;
}
export const DEFAULT_SETTINGS: Readonly<StrategySettings> = Object.freeze({
  minEntryPrice: 100,
  maxEntryPrice: 1_000,
  nearKickoffGraceMinutes: 0,
  maxSimultaneousPositions: 0,
  maxPerGame: 5 * DOLLAR,
  maxCommitted: 25 * DOLLAR,
  dailyLossLimit: 10 * DOLLAR,
  entryWindowStartMinutes: 60,
  entryWindowEndMinutes: 5,
  exitSecondsRemaining: 120,
  maxBookAgeMs: 30_000,
  maxClockAgeMs: 90_000,
  futureToleranceMs: 5_000,
});

export interface SimulationFill {
  price: number;
  quantity: number;
  notional: number;
  fees: number;
}
export interface SimulationResult {
  quantity: number;
  remaining: number;
  fills: SimulationFill[];
  estimatedNotional: number;
  estimatedFees: number;
  /** Purchase debit (buy) or sale credit (sell), including estimated fees. */
  estimatedNet: number;
}
export interface PlannedOrder extends SimulationResult {
  limitPrice: number;
  /** Buy reservation at the limit, including worst-case per-contract fees. */
  maxCost: number;
}
export type DecisionReason =
  | "eligible"
  | "entries_paused"
  | "already_entered"
  | "daily_loss_limit"
  | "budget_exhausted"
  | "market_closed"
  | "stale_market"
  | "invalid_data"
  | "clock_unavailable"
  | "not_pregame"
  | "outside_entry_window"
  | "no_sellers"
  | "price_above_limit"
  | "price_below_limit"
  | "position_count_limit"
  | "waiting_for_target"
  | "target_not_profitable"
  | "profit_target"
  | "halftime_cutoff"
  | "clock_failure_exit"
  | "game_interrupted"
  | "manual_close"
  | "no_buyers"
  | "no_position";
export interface StrategyDecision {
  action: "buy" | "sell" | "hold" | "skip";
  reason: DecisionReason;
  message: string;
  order?: PlannedOrder;
  /** Present while an exit is required even if no fresh tradable book exists. */
  exitReason?: DecisionReason;
}

const integer = (v: number): boolean => Number.isSafeInteger(v);
const nonnegative = (v: number): boolean => integer(v) && v >= 0;
/** Convert contract counts to integer hundredths without floating-point multiplication. */
export function quantityHundredths(value: number): number {
  const raw = String(value);
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw))
    throw new RangeError(
      "Contract quantities must have at most two decimal places",
    );
  const [whole, fraction = ""] = raw.split(".");
  const result = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (result > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError("Quantity exceeds safe integer range");
  return Number(result);
}
const validQuantity = (v: number): boolean => {
  try {
    quantityHundredths(v);
    return true;
  } catch {
    return false;
  }
};
const validPrice = (v: number): boolean => integer(v) && v > 0 && v < DOLLAR;
const sumSafe = (values: readonly number[]): number => {
  const result = values.reduce((sum, value) => sum + BigInt(value), 0n);
  if (
    result > BigInt(Number.MAX_SAFE_INTEGER) ||
    result < BigInt(Number.MIN_SAFE_INTEGER)
  )
    throw new RangeError("Money exceeds safe integer range");
  return Number(result);
};
const productSafe = (a: number, b: number): number => {
  const result = BigInt(a) * BigInt(b);
  if (result > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError("Money exceeds safe integer range");
  return Number(result);
};
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
function validFees(fees: FeeSchedule): boolean {
  return (
    nonnegative(fees.rateBps) &&
    nonnegative(fees.multiplierBps) &&
    integer(fees.roundingUnit) &&
    fees.roundingUnit > 0
  );
}
function validSettings(s: StrategySettings): boolean {
  return (
    Object.values(s).every(nonnegative) &&
    s.minEntryPrice > 0 &&
    s.maxEntryPrice >= s.minEntryPrice &&
    s.maxEntryPrice < DOLLAR &&
    s.nearKickoffGraceMinutes <= 15 &&
    s.maxPerGame > 0 &&
    s.maxCommitted > 0 &&
    s.dailyLossLimit > 0 &&
    s.entryWindowStartMinutes > s.entryWindowEndMinutes &&
    s.entryWindowEndMinutes >= 0 &&
    s.exitSecondsRemaining <= 900
  );
}

/**
 * July 7, 2026 official fee schedule: M * 0.07 * C * P * (1-P).
 * https://kalshi.com/docs/kalshi-fee-schedule.pdf
 * Estimates round upward to the configured balance unit. Fractional fill
 * balance adjustments and rebates are reconciled from the actual exchange fill.
 * Actual fills remain authoritative; multiplier/rate must be verified per series.
 */
export function takerFee(
  price: number,
  quantity: number,
  fees: FeeSchedule = DEFAULT_FEE_SCHEDULE,
): number {
  if (!validPrice(price) || !validQuantity(quantity) || !validFees(fees))
    throw new RangeError("Invalid price, quantity, or fee schedule");
  const numerator =
    BigInt(fees.rateBps) *
    BigInt(fees.multiplierBps) *
    BigInt(quantityHundredths(quantity)) *
    BigInt(price) *
    BigInt(DOLLAR - price);
  const denominator = 100_000_000_000_000n * BigInt(fees.roundingUnit);
  const result = ceilDiv(numerator, denominator) * BigInt(fees.roundingUnit);
  if (result > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError("Fee exceeds safe integer range");
  return Number(result);
}

/** Unknown counterparties may split fills to .01 contracts; reserve for each split. */
export function conservativeFee(
  price: number,
  quantity: number,
  fees: FeeSchedule = DEFAULT_FEE_SCHEDULE,
): number {
  return productSafe(takerFee(price, 0.01, fees), quantityHundredths(quantity));
}

/** Also covers sub-cent notional alignment if the exchange splits every .01 contract. */
export function maximumPurchaseCost(
  price: number,
  quantity: number,
  fees: FeeSchedule = DEFAULT_FEE_SCHEDULE,
): number {
  const notional = productSafe(
    Math.ceil(price / 100),
    quantityHundredths(quantity),
  );
  return sumSafe([notional, conservativeFee(price, quantity, fees)]);
}

/** Lower bound for any fills at or above a sell limit, including .01-fill alignment. */
export function minimumSaleCredit(
  limitPrice: number,
  quantity: number,
  fees: FeeSchedule = DEFAULT_FEE_SCHEDULE,
): number {
  if (!validPrice(limitPrice) || !validFees(fees))
    throw new RangeError("Invalid sale limit or fee schedule");
  let minimum = Infinity;
  // Within each price band the rounded notional of .01 contracts is constant.
  // Evaluate its largest fee; higher executable prices cannot breach this bound.
  for (let band = Math.floor(limitPrice / 100); band < 100; band++) {
    const start = Math.max(limitPrice, band * 100);
    const end = Math.min(DOLLAR - 1, band * 100 + 99);
    const peakFeePrice = Math.max(start, Math.min(5_000, end));
    minimum = Math.min(minimum, band - takerFee(peakFeePrice, 0.01, fees));
  }
  return minimum * quantityHundredths(quantity);
}

function validLevels(levels: readonly BookLevel[]): boolean {
  return (
    Array.isArray(levels) &&
    levels.every(
      (level) => validPrice(level.price) && validQuantity(level.quantity),
    )
  );
}

/** Consume only available depth within the limit. Inputs are never mutated. */
export function simulateOrder(input: {
  side: "buy" | "sell";
  levels: readonly BookLevel[];
  quantity: number;
  limitPrice: number;
  feeSchedule?: FeeSchedule;
}): SimulationResult {
  const { side, levels, quantity, limitPrice } = input;
  const feeSchedule = input.feeSchedule ?? DEFAULT_FEE_SCHEDULE;
  if (
    !validQuantity(quantity) ||
    !validPrice(limitPrice) ||
    !validLevels(levels) ||
    !validFees(feeSchedule)
  )
    throw new RangeError("Invalid simulation input");
  const sorted = [...levels].sort((a, b) =>
    side === "buy" ? a.price - b.price : b.price - a.price,
  );
  const fills: SimulationFill[] = [];
  let remainingUnits = quantityHundredths(quantity);
  for (const level of sorted) {
    if (remainingUnits === 0) break;
    if (side === "buy" ? level.price > limitPrice : level.price < limitPrice)
      continue;
    const countUnits = Math.min(
      remainingUnits,
      quantityHundredths(level.quantity),
    );
    if (!countUnits) continue;
    const count = countUnits / 100;
    const rawNotional = BigInt(level.price) * BigInt(countUnits);
    const notional = Number(
      side === "buy" ? ceilDiv(rawNotional, 100n) : rawNotional / 100n,
    );
    if (!nonnegative(notional))
      throw new RangeError("Notional exceeds safe integer range");
    fills.push({
      price: level.price,
      quantity: count,
      notional,
      fees: conservativeFee(level.price, count, feeSchedule),
    });
    remainingUnits -= countUnits;
  }
  const estimatedNotional = sumSafe(fills.map((fill) => fill.notional));
  const estimatedFees = sumSafe(fills.map((fill) => fill.fees));
  return {
    quantity: (quantityHundredths(quantity) - remainingUnits) / 100,
    remaining: remainingUnits / 100,
    fills,
    estimatedNotional,
    estimatedFees,
    estimatedNet: sumSafe([
      estimatedNotional,
      side === "buy" ? estimatedFees : -estimatedFees,
    ]),
  };
}

function fresh(
  timestamp: number,
  now: number,
  age: number,
  tolerance: number,
): boolean {
  return (
    integer(timestamp) &&
    timestamp > 0 &&
    now - timestamp <= age &&
    timestamp - now <= tolerance
  );
}
function marketProblem(
  game: StrategyGame,
  book: OrderBook | null,
  now: number,
  settings: StrategySettings,
): StrategyDecision | null {
  if (!game.marketOpen)
    return {
      action: "hold",
      reason: "market_closed",
      message: "Market is closed or paused. Waiting for trading to resume.",
    };
  if (
    !book ||
    book.valid === false ||
    !fresh(
      book.observedAt,
      now,
      settings.maxBookAgeMs,
      settings.futureToleranceMs,
    )
  ) {
    return {
      action: "hold",
      reason: "stale_market",
      message: "Waiting for fresh market prices before sending an order.",
    };
  }
  if (!validLevels(book.bids) || !validLevels(book.asks))
    return {
      action: "hold",
      reason: "invalid_data",
      message: "Market data is invalid. Orders are paused.",
    };
  return null;
}
function reliableClock(
  clock: GameClock | null,
  now: number,
  settings: StrategySettings,
): clock is GameClock {
  if (
    !clock ||
    !clock.reliable ||
    !fresh(
      clock.observedAt,
      now,
      settings.maxClockAgeMs,
      settings.futureToleranceMs,
    )
  )
    return false;
  if (clock.status === "unknown") return false;
  if (clock.status === "in_progress")
    return (
      clock.period !== null &&
      integer(clock.period) &&
      clock.period >= 1 &&
      clock.secondsRemaining !== null &&
      integer(clock.secondsRemaining) &&
      clock.secondsRemaining >= 0 &&
      clock.secondsRemaining <= 900
    );
  return ["pregame", "halftime", "final", "postponed", "cancelled"].includes(
    clock.status,
  );
}

export function decideEntry(input: {
  game: StrategyGame;
  book: OrderBook | null;
  risk: RiskState;
  now: number;
  settings?: Partial<StrategySettings>;
  feeSchedule?: FeeSchedule;
}): StrategyDecision {
  const { game, book, risk, now } = input;
  const settings = { ...DEFAULT_SETTINGS, ...input.settings };
  const fees = input.feeSchedule ?? DEFAULT_FEE_SCHEDULE;
  const skip = (reason: DecisionReason, message: string): StrategyDecision => ({
    action: "skip",
    reason,
    message,
  });
  if (
    !validSettings(settings) ||
    !validFees(fees) ||
    !integer(now) ||
    !integer(game.kickoffAt) ||
    !nonnegative(risk.openCost) ||
    !nonnegative(risk.pendingCost) ||
    !integer(risk.realizedToday) ||
    !Number.isSafeInteger(risk.openCost + risk.pendingCost)
  )
    return skip(
      "invalid_data",
      "Settings or risk totals are invalid. New purchases are paused.",
    );
  if (risk.entriesPaused)
    return skip(
      "entries_paused",
      "New purchases are paused. Existing positions are still managed.",
    );
  if (risk.enteredGameIds.includes(game.id))
    return skip(
      "already_entered",
      "This game already had an entry attempt. No repeat purchases.",
    );
  if (risk.realizedToday <= -settings.dailyLossLimit)
    return skip(
      "daily_loss_limit",
      "The daily loss limit has been reached. New purchases are paused until the next day.",
    );
  if (settings.maxSimultaneousPositions > 0) {
    if (risk.activePositionCount === undefined || !nonnegative(risk.activePositionCount))
      return skip("invalid_data", "The current number of positions must be reconciled before another entry.");
    if (risk.activePositionCount >= settings.maxSimultaneousPositions)
      return skip("position_count_limit", "The configured number of simultaneous positions has been reached.");
  }
  const budget = Math.min(
    settings.maxPerGame,
    settings.maxCommitted - risk.openCost - risk.pendingCost,
  );
  if (budget <= 0)
    return skip(
      "budget_exhausted",
      "The spending limit is fully committed to positions and pending purchases.",
    );
  const problem = marketProblem(game, book, now, settings);
  if (problem) return { ...problem, action: "skip" };
  if (!reliableClock(game.clock, now, settings))
    return skip(
      "clock_unavailable",
      "Skipped: a reliable game clock is not available.",
    );
  const untilKickoff = game.kickoffAt - now;
  const nearKickoff = settings.nearKickoffGraceMinutes > 0 &&
    game.clock.status === "in_progress" && game.clock.period === 1 &&
    untilKickoff <= 0 && untilKickoff >= -settings.nearKickoffGraceMinutes * 60_000 &&
    game.clock.secondsRemaining! >= 900 - settings.nearKickoffGraceMinutes * 60;
  if (game.clock.status !== "pregame" && !nearKickoff)
    return skip(
      "not_pregame",
      "The game is outside the configured pregame or early first-quarter entry period.",
    );
  if (
    !nearKickoff && (untilKickoff > settings.entryWindowStartMinutes * 60_000 ||
    untilKickoff < settings.entryWindowEndMinutes * 60_000)
  ) {
    return skip(
      "outside_entry_window",
      `Watching: purchases open ${settings.entryWindowStartMinutes} to ${settings.entryWindowEndMinutes} minutes before kickoff.`,
    );
  }
  const asks = [...book!.asks]
    .filter((level) => level.quantity > 0)
    .sort((a, b) => a.price - b.price);
  if (!asks.length)
    return skip(
      "no_sellers",
      "Skipped: there are no contracts available to buy.",
    );
  if (asks[0]!.price < settings.minEntryPrice)
    return skip("price_below_limit", `The available purchase price is below the configured ${settings.minEntryPrice / 100}¢ minimum.`);
  if (asks[0]!.price > settings.maxEntryPrice)
    return skip(
      "price_above_limit",
      `The available purchase price is above the configured ${settings.maxEntryPrice / 100}¢ maximum.`,
    );
  let requestedUnits = 0;
  let depthUnits = 0;
  let limitPrice = asks[0]!.price;
  for (const ask of asks) {
    if (ask.price > settings.maxEntryPrice) break;
    // No depth threshold: even .01 of a contract can be requested. Depth limits
    // simulated execution, while dollars (including conservative fees) cap risk.
    const unitMaxCost = maximumPurchaseCost(ask.price, 0.01, fees);
    const affordableUnits = Math.floor(budget / unitMaxCost);
    if (affordableUnits <= requestedUnits) break;
    depthUnits = sumSafe([depthUnits, quantityHundredths(ask.quantity)]);
    const nextQuantity = Math.min(depthUnits, affordableUnits);
    if (nextQuantity > requestedUnits) {
      requestedUnits = nextQuantity;
      limitPrice = ask.price;
    }
    if (requestedUnits === affordableUnits) break;
  }
  const quantity = requestedUnits / 100;
  if (!quantity)
    return skip(
      "budget_exhausted",
      "The remaining spending allowance cannot cover the smallest contract quantity and its fee.",
    );
  const simulation = simulateOrder({
    side: "buy",
    levels: asks,
    quantity,
    limitPrice,
    feeSchedule: fees,
  });
  const maxCost = maximumPurchaseCost(limitPrice, quantity, fees);
  return {
    action: "buy",
    reason: "eligible",
    message: `Ready to buy ${quantity} contracts in the ${settings.minEntryPrice / 100}¢–${settings.maxEntryPrice / 100}¢ range within the spending limits.`,
    order: { ...simulation, limitPrice, maxCost },
  };
}

/** Round allocation up for profit eligibility so a tiny partial sale cannot hide fees. */
export function allocatedCost(
  total: number,
  quantity: number,
  originalQuantity: number,
): number {
  if (
    !nonnegative(total) ||
    !validQuantity(quantity) ||
    !validQuantity(originalQuantity) ||
    originalQuantity <= 0 ||
    quantity > originalQuantity
  )
    throw new RangeError("Invalid cost allocation");
  return Number(
    ceilDiv(
      BigInt(total) * BigInt(quantityHundredths(quantity)),
      BigInt(quantityHundredths(originalQuantity)),
    ),
  );
}

export function decideExit(input: {
  game: StrategyGame;
  book: OrderBook | null;
  position: StrategyPosition;
  now: number;
  settings?: Partial<StrategySettings>;
  feeSchedule?: FeeSchedule;
  forceClose?: boolean;
}): StrategyDecision {
  const { game, book, position, now } = input;
  const settings = { ...DEFAULT_SETTINGS, ...input.settings };
  const fees = input.feeSchedule ?? DEFAULT_FEE_SCHEDULE;
  if (
    !validSettings(settings) ||
    !validFees(fees) ||
    !integer(now) ||
    !validQuantity(position.quantity) ||
    !nonnegative(position.costBasis) ||
    !nonnegative(position.entryFees) ||
    !Number.isSafeInteger(position.costBasis + position.entryFees)
  )
    return {
      action: "hold",
      reason: "invalid_data",
      message: "Position or settings are invalid. Reconciliation is required.",
    };
  if (!position.quantity)
    return {
      action: "hold",
      reason: "no_position",
      message: "There are no remaining contracts to sell.",
    };
  const costMicros = position.costBasisMicros ?? position.costBasis * 100;
  const feeMicros = position.entryFeesMicros ?? position.entryFees * 100;
  const initialCost = position.initialCostMicros ?? costMicros;
  const initialQuantity =
    position.initialQuantityHundredths ?? quantityHundredths(position.quantity);
  if (
    !nonnegative(costMicros) ||
    !nonnegative(feeMicros) ||
    !nonnegative(initialCost) ||
    !nonnegative(initialQuantity) ||
    !Number.isSafeInteger(costMicros + feeMicros) ||
    !initialCost ||
    !initialQuantity ||
    costMicros <= 0 ||
    BigInt(costMicros) >=
      BigInt(quantityHundredths(position.quantity)) * BigInt(DOLLAR)
  )
    return {
      action: "hold",
      reason: "invalid_data",
      message: "Position cost is invalid. Reconciliation is required.",
    };
  let exitReason: DecisionReason | undefined;
  if (input.forceClose) exitReason = "manual_close";
  else if (!reliableClock(game.clock, now, settings))
    exitReason = "clock_failure_exit";
  else if (
    game.clock.status === "cancelled" ||
    game.clock.status === "postponed"
  )
    exitReason = "game_interrupted";
  else if (
    game.clock.status === "halftime" ||
    game.clock.status === "final" ||
    (game.clock.period !== null && game.clock.period > 2) ||
    (game.clock.status === "in_progress" &&
      game.clock.period === 2 &&
      game.clock.secondsRemaining! <= settings.exitSecondsRemaining)
  )
    exitReason = "halftime_cutoff";
  const problem = marketProblem(game, book, now, settings);
  if (problem) return { ...problem, ...(exitReason ? { exitReason } : {}) };
  const bids = [...book!.bids]
    .filter((level) => level.quantity > 0)
    .sort((a, b) => b.price - a.price);
  if (!bids.length)
    return {
      action: "hold",
      reason: "no_buyers",
      message: "No buyers are available. The position remains open.",
      ...(exitReason ? { exitReason } : {}),
    };
  const eligible = exitReason
    ? bids
    : bids.filter(
        (bid) =>
          BigInt(bid.price) * BigInt(initialQuantity) >=
          2n * BigInt(initialCost),
      );
  if (!eligible.length)
    return {
      action: "hold",
      reason: "waiting_for_target",
      message:
        "Holding: available sale prices have not doubled the average entry price.",
    };
  const limitPrice = eligible[eligible.length - 1]!.price;
  const simulation = simulateOrder({
    side: "sell",
    levels: eligible,
    quantity: position.quantity,
    limitPrice,
    feeSchedule: fees,
  });
  if (!exitReason) {
    const cost = allocatedCost(
      costMicros,
      simulation.quantity,
      position.quantity,
    );
    const entryFees = allocatedCost(
      feeMicros,
      simulation.quantity,
      position.quantity,
    );
    const minimumCreditMicros =
      minimumSaleCredit(limitPrice, simulation.quantity, fees) * 100;
    if (minimumCreditMicros <= sumSafe([cost, entryFees]))
      return {
        action: "hold",
        reason: "target_not_profitable",
        message:
          "The sale limit does not guarantee a positive estimated return after purchase cost and both sets of fees.",
      };
    exitReason = "profit_target";
  }
  const descriptions: Partial<Record<DecisionReason, string>> = {
    manual_close: "Closing as requested",
    clock_failure_exit: "Closing because the game clock is unavailable",
    game_interrupted: "Closing because the game was postponed or cancelled",
    halftime_cutoff: "Closing before halftime",
    profit_target: "The sale price has doubled and covers the estimated fees",
  };
  return {
    action: "sell",
    reason: exitReason,
    exitReason,
    message: `${descriptions[exitReason]}. ${simulation.quantity} of ${position.quantity} contracts have visible buyers; execution is not guaranteed.`,
    order: { ...simulation, limitPrice, maxCost: 0 },
  };
}

/** Locale-independent calendar key for the configured daily-loss timezone. */
export function tradingDay(timestamp: number, timeZone: string): string {
  if (!integer(timestamp)) throw new RangeError("Invalid timestamp");
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(timestamp);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function dollarsToUnits(value: string): number {
  if (!/^-?\d+(?:\.\d{1,4})?$/.test(value))
    throw new RangeError("Expected a dollar amount with at most four decimals");
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const result =
    BigInt(whole!) * BigInt(DOLLAR) + BigInt(fraction.padEnd(4, "0"));
  if (result > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError("Amount exceeds safe integer range");
  return Number(negative ? -result : result);
}
export function unitsToDollars(value: number): string {
  if (!integer(value)) throw new RangeError("Expected integer money units");
  const absolute = BigInt(value < 0 ? -value : value);
  return `${value < 0 ? "-" : ""}${absolute / BigInt(DOLLAR)}.${String(absolute % BigInt(DOLLAR)).padStart(4, "0")}`;
}
