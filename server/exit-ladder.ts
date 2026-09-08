import { dollarsToUnits, type GameClock } from "./strategy.ts";
import type { StrategyConfig, TakeProfitLevel } from "./strategy-config.ts";

export interface PriceIncrement { start: number; end: number; step: number }
export interface LadderLevel {
  id: string;
  index: number;
  fraction: number;
  runner: boolean;
  targetPrice: number | null;
  quantityHundredths: number;
}

function priceGrid(ranges: readonly PriceIncrement[]): number[] {
  if (!ranges.length || ranges.some(range => !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) || !Number.isSafeInteger(range.step) || range.start < 0 ||
    range.end > 10_000 || range.end < range.start || range.step <= 0))
    throw new RangeError("Valid exchange price increments are required");
  const prices = new Set<number>();
  for (const range of ranges) {
    const first = range.start + Math.max(0, Math.ceil((1 - range.start) / range.step)) * range.step;
    for (let price = first; price <= range.end && price < 10_000; price += range.step) prices.add(price);
  }
  if (!prices.size) throw new RangeError("Exchange price increments contain no tradable price");
  return [...prices].sort((a, b) => a - b);
}

/** Round upward on the actual exchange grid, capping at its highest price below $1. */
export function roundSellPrice(rawUnits: number, ranges: readonly PriceIncrement[]): number {
  if (!Number.isFinite(rawUnits) || rawUnits <= 0) throw new RangeError("Invalid target price");
  const prices = priceGrid(ranges);
  return prices.find(price => price >= rawUnits) ?? prices[prices.length - 1]!;
}

/** For marketable limits, round down so rounding cannot remove the intended buyer. */
export function roundMarketableSellPrice(rawUnits: number, ranges: readonly PriceIncrement[]): number {
  if (!Number.isFinite(rawUnits) || rawUnits <= 0) throw new RangeError("Invalid sell price");
  const prices = priceGrid(ranges);
  return prices.findLast(price => price <= rawUnits) ?? prices[0]!;
}

const decimalUnits = (value: number) => dollarsToUnits(String(value));
function exactTarget(entryCostMicros: number, entryQuantityHundredths: number, level: TakeProfitLevel): number {
  const quantity = BigInt(entryQuantityHundredths);
  // Four decimal places of multiplier precision are validated in configuration.
  let numerator = 0n;
  if (level.entry_multiple !== undefined)
    numerator = BigInt(entryCostMicros) * BigInt(decimalUnits(level.entry_multiple));
  if (level.absolute_price !== undefined)
    numerator = numerator > BigInt(decimalUnits(level.absolute_price)) * quantity * 10_000n
      ? numerator : BigInt(decimalUnits(level.absolute_price)) * quantity * 10_000n;
  if (level.min_absolute_gain !== undefined) {
    const gainTarget = (BigInt(entryCostMicros) + BigInt(decimalUnits(level.min_absolute_gain)) * quantity) * 10_000n;
    numerator = numerator > gainTarget ? numerator : gainTarget;
  }
  const denominator = quantity * 10_000n;
  return Number((numerator + denominator - 1n) / denominator);
}

/** Largest-remainder allocation preserves every actual filled .01 contract. */
export function allocateLadderQuantity(totalHundredths: number, levels: readonly Pick<TakeProfitLevel, "fraction">[]): number[] {
  if (!Number.isSafeInteger(totalHundredths) || totalHundredths < 0 || !levels.length)
    throw new RangeError("Invalid ladder quantity");
  const weights = levels.map(level => decimalUnits(level.fraction));
  if (weights.some(weight => weight <= 0) || weights.reduce((a, b) => a + b, 0) !== 10_000)
    throw new RangeError("Ladder fractions must add up to 1");
  const shares = weights.map((weight, index) => ({
    index, quantity: Number(BigInt(totalHundredths) * BigInt(weight) / 10_000n),
    remainder: BigInt(totalHundredths) * BigInt(weight) % 10_000n,
  }));
  const remainder = totalHundredths - shares.reduce((sum, share) => sum + share.quantity, 0);
  const priority = [...shares].sort((a, b) => Number(b.remainder - a.remainder) || a.index - b.index);
  for (let index = 0; index < remainder; index++) priority[index]!.quantity++;
  return shares.map(share => share.quantity);
}

/** Uses lifetime confirmed entry fills, never the submitted entry order quantity. */
export function buildExitLadder(input: {
  entryCostMicros: number;
  entryQuantityHundredths: number;
  priceRanges: readonly PriceIncrement[];
  config: StrategyConfig;
}): LadderLevel[] {
  const { entryCostMicros, entryQuantityHundredths, priceRanges, config } = input;
  if (!Number.isSafeInteger(entryCostMicros) || entryCostMicros <= 0 ||
    !Number.isSafeInteger(entryQuantityHundredths) || entryQuantityHundredths <= 0 ||
    BigInt(entryCostMicros) >= BigInt(entryQuantityHundredths) * 10_000n)
    throw new RangeError("Confirmed entry cost and quantity are required");
  const quantities = allocateLadderQuantity(entryQuantityHundredths, config.take_profit_levels);
  return config.take_profit_levels.map((level, index) => {
    const runner = level.runner === true;
    const runnerTarget: TakeProfitLevel = {
      fraction: level.fraction,
      ...(config.runner_absolute_price !== null
        ? { absolute_price: config.runner_absolute_price }
        : { entry_multiple: config.runner_entry_multiple }),
    };
    return {
      id: runner ? "runner" : `level-${index + 1}`,
      index,
      fraction: level.fraction,
      runner,
      targetPrice: runner && config.runner_exit_mode !== "fixed_target" ? null
        : roundSellPrice(exactTarget(entryCostMicros, entryQuantityHundredths, runner ? runnerTarget : level), priceRanges),
      quantityHundredths: quantities[index]!,
    };
  });
}

/** Calendar time is insufficient: only a fresh, verified game clock triggers this exit. */
export function isHalftimeExitDue(clock: GameClock | null, now: number, config: StrategyConfig): boolean {
  if (!config.halftime_exit_enabled || !clock?.reliable || !Number.isSafeInteger(clock.observedAt) ||
    now - clock.observedAt > 90_000 || clock.observedAt - now > 5_000) return false;
  return clock.status === "halftime" || clock.status === "final" ||
    (clock.status === "in_progress" && Number.isSafeInteger(clock.period) && clock.period! >= 3) ||
    (clock.status === "in_progress" && clock.period === 2 && Number.isSafeInteger(clock.secondsRemaining) &&
      clock.secondsRemaining! >= 0 && clock.secondsRemaining! <= config.halftime_exit_seconds_remaining);
}

/** A missing bid is an explicit absence of execution evidence, not a reason to abandon the holding. */
export function trailingExitTriggered(input: {
  entryPrice: number; highestBid: number | null; currentBid: number | null;
  activationMultiple: number; drawdown: number;
}): boolean {
  const { entryPrice, highestBid, currentBid, activationMultiple, drawdown } = input;
  return Number.isFinite(entryPrice) && entryPrice > 0 && highestBid !== null && currentBid !== null &&
    highestBid > 0 && currentBid > 0 && activationMultiple > 1 && drawdown > 0 && drawdown < 1 &&
    highestBid >= entryPrice * activationMultiple && currentBid <= highestBid * (1 - drawdown);
}

/** A replacement needs both elapsed time and an economically meaningful price improvement. */
export function shouldReplaceExit(input: {
  now: number; lastPlacedAt: number; currentPrice: number; proposedPrice: number; config: StrategyConfig;
}): boolean {
  const { now, lastPlacedAt, currentPrice, proposedPrice, config } = input;
  return config.repricing_enabled && Number.isSafeInteger(now) && Number.isSafeInteger(lastPlacedAt) &&
    now - lastPlacedAt >= Math.max(config.repricing_interval_seconds, config.minimum_replacement_seconds) * 1_000 &&
    proposedPrice > currentPrice && proposedPrice - currentPrice >= decimalUnits(config.minimum_price_improvement);
}
