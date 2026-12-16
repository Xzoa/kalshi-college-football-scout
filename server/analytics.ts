import type { Holding, Intent, Mode, PersistentState } from "./store.ts";
import {
  allocatedCost,
  conservativeFee,
  DEFAULT_SETTINGS,
  quantityHundredths,
  tradingDay,
  type FeeSchedule,
  type OrderBook,
} from "./strategy.ts";

/** Every monetary value in this report is integer millionths of a dollar. */
export interface LiquidationEstimate {
  status:
    | "complete"
    | "partial"
    | "no_buyers"
    | "stale"
    | "unavailable"
    | "market_closed"
    | "fees_unverified"
    | "invalid";
  sellableQuantity: number;
  unpricedQuantity: number;
  grossProceedsMicros: number | null;
  estimatedSaleFeesMicros: number | null;
  netProceedsMicros: number | null;
  /** Estimated gain/loss for the portion with visible buyers only. */
  pricedNetMicros: number | null;
  /** Full remaining-position gain/loss; null whenever any quantity is unpriced. */
  netMicros: number | null;
}

export interface HoldingPerformance {
  holdingId: string;
  quantity: number;
  soldQuantity: number | null;
  paidFeesMicros: number | null;
  realizedNetMicros: number | null;
  realizedGrossMicros: number | null;
  realizedFeesMicros: number | null;
  closed: boolean;
  partialExit: boolean;
  unresolvedExit: boolean;
  closeReason: "sale" | "settlement" | "unknown" | null;
  liquidation: LiquidationEstimate;
}

export interface PerformanceSummary {
  mode: Mode;
  realizedNetMicros: number;
  todayNetMicros: number;
  realizedGrossMicros: number | null;
  realizedFeesMicros: number | null;
  /** Fees on all recorded purchases and sales, including still-open contracts. */
  recordedFeesMicros: number;
  feesComplete: boolean;
  closedTrades: number;
  wins: number;
  losses: number;
  breakeven: number;
  unclassifiedClosed: number;
  openPositions: number;
  openCostMicros: number;
  pendingPurchaseMicros: number;
  partialExitPositions: number;
  unresolvedOrders: number;
  pendingExitOrders: number;
  /** Completed orders that filled some, but not all, requested contracts. */
  underfilledOrders: number;
  liquidation: {
    complete: boolean;
    netMicros: number | null;
    pricedNetMicros: number;
    sellableQuantity: number;
    unpricedQuantity: number;
    estimatedSaleFeesMicros: number;
  };
  holdings: HoldingPerformance[];
}

export interface PerformanceMarket {
  marketOpen: boolean;
  /** Pass null when the market's current fee schedule is not verified. */
  feeSchedule: FeeSchedule | null;
}

interface Totals {
  quantityHundredths: number;
  costMicros: number;
  feeMicros: number;
}

const nonnegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function sum(values: readonly number[]): number {
  const value = values.reduce((total, next) => total + BigInt(next), 0n);
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))
    throw new RangeError("Performance totals exceed the safe integer range");
  return Number(value);
}

/** Applied totals already contain fee corrections. Never add fill rows again. */
function intentTotals(intent: Intent): Totals | null {
  const applied = [
    intent.appliedQuantityHundredths,
    intent.appliedCostMicros,
    intent.appliedFeeMicros,
  ];
  let totals: Totals | null = applied.every(nonnegative)
    ? {
        quantityHundredths: applied[0]!,
        costMicros: applied[1]!,
        feeMicros: applied[2]!,
      }
    : null;
  const ids = [...new Set(intent.fillIds)];
  if (ids.length !== intent.fillIds.length) return null;
  const records = intent.fillRecords;
  if (records && Object.keys(records).length === ids.length && ids.every((id) => records[id])) {
    const fills = ids.map((id) => records[id]!);
    if (!fills.every((fill) => nonnegative(fill.quantityHundredths) &&
      fill.quantityHundredths > 0 && nonnegative(fill.costMicros) && nonnegative(fill.feeMicros))) return null;
    const fromRecords = {
      quantityHundredths: sum(fills.map((fill) => fill.quantityHundredths)),
      costMicros: sum(fills.map((fill) => fill.costMicros)),
      feeMicros: sum(fills.map((fill) => fill.feeMicros)),
    };
    if (totals && Object.keys(fromRecords).some((key) =>
      fromRecords[key as keyof Totals] !== totals![key as keyof Totals])) return null;
    totals = fromRecords;
  }
  // An order with no confirmed fill has no recorded cost. Acknowledged fills
  // awaiting reconciliation must not be silently represented as a zero fill.
  if (!totals && !ids.length && !intent.acknowledgedFilled && applied.every((value) => value === undefined))
    totals = { quantityHundredths: 0, costMicros: 0, feeMicros: 0 };
  if (!totals || totals.quantityHundredths > quantityHundredths(intent.quantity) ||
    (totals.quantityHundredths === 0 && (totals.costMicros !== 0 || totals.feeMicros !== 0 || ids.length)))
    return null;
  return totals;
}

function combine(totals: readonly (Totals | null)[]): Totals | null {
  if (totals.some((value) => value === null)) return null;
  return {
    quantityHundredths: sum(totals.map((value) => value!.quantityHundredths)),
    costMicros: sum(totals.map((value) => value!.costMicros)),
    feeMicros: sum(totals.map((value) => value!.feeMicros)),
  };
}

function unavailable(quantity: number, status: LiquidationEstimate["status"]): LiquidationEstimate {
  return {
    status,
    sellableQuantity: 0,
    unpricedQuantity: quantity,
    grossProceedsMicros: null,
    estimatedSaleFeesMicros: null,
    netProceedsMicros: null,
    pricedNetMicros: null,
    netMicros: null,
  };
}

/** Current visible depth is an estimate, never an execution or a last-trade mark. */
function liquidation(
  holding: Holding,
  book: OrderBook | undefined,
  market: PerformanceMarket | undefined,
  now: number,
  unresolved: boolean,
): LiquidationEstimate {
  if (!holding.quantity)
    return { status: "complete", sellableQuantity: 0, unpricedQuantity: 0,
      grossProceedsMicros: 0, estimatedSaleFeesMicros: 0, netProceedsMicros: 0,
      pricedNetMicros: 0, netMicros: 0 };
  if (unresolved || !market) return unavailable(holding.quantity, "unavailable");
  if (!market.marketOpen) return unavailable(holding.quantity, "market_closed");
  if (!book) return unavailable(holding.quantity, "unavailable");
  if (book.valid === false || !Number.isSafeInteger(book.observedAt) || book.observedAt <= 0 ||
      now - book.observedAt > DEFAULT_SETTINGS.maxBookAgeMs ||
      book.observedAt - now > DEFAULT_SETTINGS.futureToleranceMs)
    return unavailable(holding.quantity, "stale");
  try {
    const original = quantityHundredths(holding.quantity);
    if (!nonnegative(holding.costMicros) || !nonnegative(holding.entryFeesMicros) ||
      !Array.isArray(book.bids) || book.bids.some((level) =>
        !nonnegative(level.price) || level.price <= 0 || level.price >= 10_000 ||
        !nonnegative(quantityHundredths(level.quantity))))
      return unavailable(holding.quantity, "invalid");
    const bids = [...book.bids].filter((level) => level.quantity > 0).sort((a, b) => b.price - a.price);
    if (!bids.length) return unavailable(holding.quantity, "no_buyers");
    if (!market.feeSchedule) return unavailable(holding.quantity, "fees_unverified");
    let remaining = original;
    const proceeds: number[] = [], fees: number[] = [];
    for (const bid of bids) {
      if (!remaining) break;
      const count = Math.min(remaining, quantityHundredths(bid.quantity));
      proceeds.push(sum([Number(BigInt(bid.price) * BigInt(count))]));
      fees.push(conservativeFee(bid.price, count / 100, market.feeSchedule) * 100);
      remaining -= count;
    }
    const sellableQuantity = (original - remaining) / 100;
    const grossProceedsMicros = sum(proceeds), estimatedSaleFeesMicros = sum(fees);
    const netProceedsMicros = sum([grossProceedsMicros, -estimatedSaleFeesMicros]);
    const pricedNetMicros = sum([
      netProceedsMicros,
      -allocatedCost(holding.costMicros, sellableQuantity, holding.quantity),
      -allocatedCost(holding.entryFeesMicros, sellableQuantity, holding.quantity),
    ]);
    return {
      status: remaining ? "partial" : "complete",
      sellableQuantity,
      unpricedQuantity: remaining / 100,
      grossProceedsMicros,
      estimatedSaleFeesMicros,
      netProceedsMicros,
      pricedNetMicros,
      netMicros: remaining ? null : pricedNetMicros,
    };
  } catch {
    return unavailable(holding.quantity, "invalid");
  }
}

/**
 * Group executions by holding, not by sell fill or realization row. The ledger
 * remains authoritative for total net; older missing detail is explicitly null.
 * Practice and Live records never contribute to one another's totals.
 */
export function buildPerformance(input: {
  state: PersistentState;
  books: ReadonlyMap<string, OrderBook>;
  markets: ReadonlyMap<string, PerformanceMarket>;
  now: number;
}): PerformanceSummary {
  const { state, books, markets, now } = input;
  const mode = state.mode;
  const positions = state.holdings.filter((holding) => holding.mode === mode);
  const intents = state.intents.filter((intent) => intent.mode === mode);
  const positionIds = new Set(positions.map((holding) => holding.id));
  const byHolding = new Map<string, Intent[]>();
  for (const intent of intents) {
    const related = byHolding.get(intent.holdingId) ?? [];
    related.push(intent);
    byHolding.set(intent.holdingId, related);
  }
  const totals = new Map(intents.map((intent) => [intent.id, intentTotals(intent)]));
  const pending = intents.filter((intent) => intent.status !== "done");
  const holdings: HoldingPerformance[] = positions.map((holding) => {
    const related = byHolding.get(holding.id) ?? [];
    const buys = combine(related.filter((intent) => intent.action === "buy").map((intent) => totals.get(intent.id)!));
    const sales = combine(related.filter((intent) => intent.action === "sell").map((intent) => totals.get(intent.id)!));
    const unresolved = related.some((intent) => intent.status !== "done" && intent.status !== "resting");
    const unresolvedExit = related.some((intent) => intent.action === "sell" && intent.status !== "done" && intent.status !== "resting");
    // This optional record was introduced with performance reporting. Old
    // settlements cannot be reconstructed from a final market price or log text.
    const settlement = (holding as Holding & {
      settlement?: { at: number; revenueMicros: number; quantityHundredths: number };
    }).settlement;
    const settlementValid = !settlement ||
      (nonnegative(settlement.at) && nonnegative(settlement.revenueMicros) &&
        nonnegative(settlement.quantityHundredths) && settlement.quantityHundredths > 0);
    const complete = Boolean(buys && sales && buys.quantityHundredths > 0 && settlementValid &&
      buys.quantityHundredths === sum([sales.quantityHundredths, quantityHundredths(holding.quantity), settlement?.quantityHundredths ?? 0]) &&
      nonnegative(holding.costMicros) && holding.costMicros <= buys.costMicros &&
      nonnegative(holding.entryFeesMicros) && holding.entryFeesMicros <= buys.feeMicros &&
      (holding.quantity > 0 || (holding.costMicros === 0 && holding.entryFeesMicros === 0)));
    const gross = complete ? sum([sales!.costMicros, settlement?.revenueMicros ?? 0, -buys!.costMicros, holding.costMicros]) : null;
    const fees = complete ? sum([buys!.feeMicros, -holding.entryFeesMicros, sales!.feeMicros]) : null;
    const closed = holding.quantity === 0 && !unresolved;
    return {
      holdingId: holding.id,
      quantity: holding.quantity,
      soldQuantity: sales ? sales.quantityHundredths / 100 : null,
      paidFeesMicros: buys && sales && buys.quantityHundredths > 0 ? sum([buys.feeMicros, sales.feeMicros]) : null,
      realizedNetMicros: gross === null || fees === null ? null : sum([gross, -fees]),
      realizedGrossMicros: gross,
      realizedFeesMicros: fees,
      closed,
      partialExit: holding.quantity > 0 && Boolean(sales?.quantityHundredths),
      unresolvedExit,
      closeReason: closed ? complete ? settlement ? "settlement" : "sale" : "unknown" : null,
      liquidation: liquidation(holding, books.get(holding.ticker), markets.get(holding.ticker), now, unresolved),
    };
  });
  const realized = state.realized.filter((record) => record.mode === mode);
  const realizedNetMicros = sum(realized.map((record) => record.micros));
  const detailComplete = holdings.every((holding) => holding.realizedNetMicros !== null) &&
    intents.every((intent) => positionIds.has(intent.holdingId) || totals.get(intent.id)?.quantityHundredths === 0) &&
    sum(holdings.map((holding) => holding.realizedNetMicros ?? 0)) === realizedNetMicros;
  const open = holdings.filter((holding) => holding.quantity > 0);
  const closed = holdings.filter((holding) => holding.closed);
  const liquidations = open.map((holding) => holding.liquidation);
  const liquidationComplete = liquidations.every((estimate) => estimate.netMicros !== null);
  const today = tradingDay(now, state.settings.timezone);
  return {
    mode,
    realizedNetMicros,
    todayNetMicros: sum(realized.filter((record) => tradingDay(record.at, state.settings.timezone) === today).map((record) => record.micros)),
    realizedGrossMicros: detailComplete ? sum(holdings.map((holding) => holding.realizedGrossMicros!)) : null,
    realizedFeesMicros: detailComplete ? sum(holdings.map((holding) => holding.realizedFeesMicros!)) : null,
    recordedFeesMicros: sum([...totals.values()].map((value) => value?.feeMicros ?? 0)),
    feesComplete: [...totals.values()].every((value) => value !== null) && holdings.every((holding) => holding.paidFeesMicros !== null),
    closedTrades: closed.length,
    wins: closed.filter((holding) => holding.realizedNetMicros !== null && holding.realizedNetMicros > 0).length,
    losses: closed.filter((holding) => holding.realizedNetMicros !== null && holding.realizedNetMicros < 0).length,
    breakeven: closed.filter((holding) => holding.realizedNetMicros === 0).length,
    unclassifiedClosed: closed.filter((holding) => holding.realizedNetMicros === null).length,
    openPositions: open.length,
    openCostMicros: sum(positions.filter((holding) => holding.quantity > 0).flatMap((holding) => [holding.costMicros, holding.entryFeesMicros])),
    pendingPurchaseMicros: sum(pending.filter((intent) => intent.action === "buy").map((intent) => intent.reserved * 100)),
    partialExitPositions: open.filter((holding) => holding.partialExit).length,
    unresolvedOrders: pending.filter(i => i.status !== "resting").length,
    pendingExitOrders: pending.filter((intent) => intent.action === "sell").length,
    underfilledOrders: intents.filter((intent) => intent.status === "done" &&
      (totals.get(intent.id)?.quantityHundredths ?? 0) > 0 &&
      totals.get(intent.id)!.quantityHundredths < quantityHundredths(intent.quantity)).length,
    liquidation: {
      complete: liquidationComplete,
      netMicros: liquidationComplete ? sum(liquidations.map((estimate) => estimate.netMicros!)) : null,
      pricedNetMicros: sum(liquidations.map((estimate) => estimate.pricedNetMicros ?? 0)),
      sellableQuantity: sum(liquidations.map((estimate) => quantityHundredths(estimate.sellableQuantity))) / 100,
      unpricedQuantity: sum(liquidations.map((estimate) => quantityHundredths(estimate.unpricedQuantity))) / 100,
      estimatedSaleFeesMicros: sum(liquidations.map((estimate) => estimate.estimatedSaleFeesMicros ?? 0)),
    },
    holdings,
  };
}
