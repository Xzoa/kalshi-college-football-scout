import { buildPerformance, type HoldingPerformance, type PerformanceSummary } from "./analytics.ts";
import type { Holding, Intent, PersistentState } from "./store.ts";
import type { JournalRealizedEvent, TradeJournal } from "./trade-journal.ts";

export const BUCKET_REACH_LEVELS = ["1.5x", "2x", "3x", "5x", "+1c", "+2c", "+3c"] as const;
export type BucketReachLevel = typeof BUCKET_REACH_LEVELS[number];

export interface EntryPriceBucket {
  entryCents: number;
  label: string;
  trades: number;
  openTrades: number;
  closedTrades: number;
  closedTradesWithResults: number;
  firstHalfObservedTrades: number;
  completedFirstHalfTrades: number;
  /** Completed first halves with at least one valid book; includes no-bid observations. */
  reachSampleTrades: number;
  /** Percentage of reachSampleTrades whose observed executable best bid touched the target. */
  reachingPercent: Record<BucketReachLevel, number | null>;
  averageMaximumFirstHalfPrice: number | null;
  averageMaximumFirstHalfBid: number | null;
  tradesWithFirstHalfTradePrice: number;
  tradesWithFirstHalfBid: number;
  /** Ratio: net realized P&L / original cost including entry fees, for closed trades only. */
  averageRealizedReturn: number | null;
  medianRealizedReturn: number | null;
  /** Includes confirmed partial-sale P&L; null if any position's detail is unavailable. */
  totalPnlMicros: number | null;
  knownPnlMicros: number;
  financialResultsComplete: boolean;
  winRatePercent: number | null;
  averageWinnerMicros: number | null;
  averageLoserMicros: number | null;
  feesMicros: number | null;
  /** Peak-to-trough decline in the dated realized net-P&L curve, not unrealized drawdown. */
  maximumDrawdownMicros: number | null;
}

export interface BucketAnalytics {
  mode: PersistentState["mode"];
  buckets: EntryPriceBucket[];
  unbucketedTrades: number;
  basis: {
    price: string;
    reach: string;
    returns: string;
    drawdown: string;
  };
}

interface Trade {
  holding: Holding;
  journal?: TradeJournal;
  performance: HoldingPerformance | undefined;
  entryPrice: number;
  entryDebitMicros: number | null;
}

const validMoney = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const sum = (values: number[]): number => {
  const total = values.reduce((result, value) => result + BigInt(value), 0n);
  if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < BigInt(Number.MIN_SAFE_INTEGER))
    throw new RangeError("Bucket totals exceed the safe integer range");
  return Number(total);
};
const mean = (values: number[]): number | null =>
  values.length ? values.reduce((total, value) => total + value / values.length, 0) : null;
const median = (values: number[]): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** Bucket 1 is [1c,2c), etc.; bucket 10 is exactly 10c, not prices above the entry range. */
export function entryPriceBucket(entryPrice: number): number | null {
  if (!Number.isFinite(entryPrice) || entryPrice < 100 || entryPrice > 1000) return null;
  return Math.floor(entryPrice / 100);
}

function entryAccounting(holding: Holding, intents: Intent[]): { price: number; debit: number | null } {
  const buys = intents.filter((intent) => intent.action === "buy");
  const records = buys.map((intent) => {
    if (validMoney(intent.appliedQuantityHundredths) && validMoney(intent.appliedCostMicros) && validMoney(intent.appliedFeeMicros))
      return { quantity: intent.appliedQuantityHundredths, cost: intent.appliedCostMicros, fees: intent.appliedFeeMicros };
    const fills = intent.fillIds.map((id) => intent.fillRecords?.[id]);
    if (fills.length && new Set(intent.fillIds).size === fills.length && fills.every((fill) => fill &&
      validMoney(fill.quantityHundredths) && validMoney(fill.costMicros) && validMoney(fill.feeMicros)))
      return { quantity: sum(fills.map((fill) => fill!.quantityHundredths)),
        cost: sum(fills.map((fill) => fill!.costMicros)), fees: sum(fills.map((fill) => fill!.feeMicros)) };
    if (!intent.fillIds.length && !intent.acknowledgedFilled) return { quantity: 0, cost: 0, fees: 0 };
    return null;
  });
  if (records.length && records.every((record) => record !== null)) {
    const quantity = sum(records.map((record) => record!.quantity));
    const cost = sum(records.map((record) => record!.cost));
    if (quantity > 0) return { price: cost / quantity, debit: sum([cost, ...records.map((record) => record!.fees)]) };
  }
  const quantity = holding.initialQuantityHundredths;
  const price = validMoney(quantity) && quantity > 0 && validMoney(holding.initialCostMicros)
    ? holding.initialCostMicros / quantity : holding.initialAveragePrice;
  return { price, debit: null };
}

function reached(trade: Trade, level: BucketReachLevel): boolean {
  const bid = trade.journal?.firstHalf.highestBid;
  if (bid === null || bid === undefined) return false;
  if (level.endsWith("x")) return bid >= trade.entryPrice * Number.parseFloat(level);
  return bid >= trade.entryPrice + Number.parseInt(level.slice(1), 10) * 100;
}

function drawdown(trades: Trade[]): number | null {
  const events: (JournalRealizedEvent & { holdingId: string })[] = [];
  for (const trade of trades) {
    const realized = trade.performance?.realizedNetMicros;
    if (realized === null || realized === undefined) return null;
    if (!trade.journal && (trade.performance?.closed || (trade.performance?.soldQuantity ?? 0) > 0)) return null;
    const records = trade.journal?.realizedEvents ?? [];
    if (new Set(records.map((event) => event.id)).size !== records.length ||
      records.some((event) => !event.id || !validMoney(event.at) || !Number.isSafeInteger(event.netMicros)) ||
      sum(records.map((event) => event.netMicros)) !== realized) return null;
    events.push(...records.map((event) => ({ ...event, holdingId: trade.holding.id })));
  }
  events.sort((a, b) => a.at - b.at || a.holdingId.localeCompare(b.holdingId) || a.id.localeCompare(b.id));
  let equity = 0;
  let peak = 0;
  let maximum = 0;
  // Events sharing an exchange timestamp are one observation, avoiding an
  // arbitrary tie-break order manufacturing a drawdown within that instant.
  for (let index = 0; index < events.length;) {
    const at = events[index]!.at;
    const sameTime: number[] = [];
    while (index < events.length && events[index]!.at === at) sameTime.push(events[index++]!.netMicros);
    equity = sum([equity, ...sameTime]);
    peak = Math.max(peak, equity);
    maximum = Math.max(maximum, sum([peak, -equity]));
  }
  return maximum;
}

function summarize(entryCents: number, trades: Trade[]): EntryPriceBucket {
  const completed = trades.filter((trade) => trade.journal?.firstHalf.complete);
  const sample = completed.filter((trade) => (trade.journal?.firstHalf.observations ?? 0) > 0);
  const closed = trades.filter((trade) => trade.performance?.closed);
  const withResults = closed.filter((trade) => trade.performance?.realizedNetMicros !== null &&
    trade.performance?.realizedNetMicros !== undefined && trade.entryDebitMicros !== null && trade.entryDebitMicros > 0);
  const returns = withResults.map((trade) => trade.performance!.realizedNetMicros! / trade.entryDebitMicros!);
  const winner = withResults.filter((trade) => trade.performance!.realizedNetMicros! > 0);
  const loser = withResults.filter((trade) => trade.performance!.realizedNetMicros! < 0);
  const bids = sample.map((trade) => trade.journal!.firstHalf.highestBid).filter((price): price is number => price !== null);
  const prices = completed.map((trade) => trade.journal!.firstHalf.highestTradePrice).filter((price): price is number => price !== null);
  const financialResultsComplete = trades.every((trade) => trade.performance?.realizedNetMicros !== null && trade.performance?.realizedNetMicros !== undefined);
  const knownPnl = sum(trades.map((trade) => trade.performance?.realizedNetMicros ?? 0));
  const feesComplete = trades.every((trade) => trade.performance?.paidFeesMicros !== null && trade.performance?.paidFeesMicros !== undefined);
  return {
    entryCents, label: `${entryCents}¢`, trades: trades.length,
    openTrades: trades.filter((trade) => trade.holding.quantity > 0).length,
    closedTrades: closed.length, closedTradesWithResults: withResults.length,
    firstHalfObservedTrades: trades.filter((trade) => (trade.journal?.firstHalf.observations ?? 0) > 0).length,
    completedFirstHalfTrades: completed.length, reachSampleTrades: sample.length,
    reachingPercent: Object.fromEntries(BUCKET_REACH_LEVELS.map((level) => [level,
      sample.length ? sample.filter((trade) => reached(trade, level)).length / sample.length * 100 : null,
    ])) as Record<BucketReachLevel, number | null>,
    averageMaximumFirstHalfPrice: mean(prices), averageMaximumFirstHalfBid: mean(bids),
    tradesWithFirstHalfTradePrice: prices.length, tradesWithFirstHalfBid: bids.length,
    averageRealizedReturn: mean(returns), medianRealizedReturn: median(returns),
    totalPnlMicros: financialResultsComplete ? knownPnl : null, knownPnlMicros: knownPnl,
    financialResultsComplete,
    winRatePercent: withResults.length ? winner.length / withResults.length * 100 : null,
    averageWinnerMicros: mean(winner.map((trade) => trade.performance!.realizedNetMicros!)),
    averageLoserMicros: mean(loser.map((trade) => trade.performance!.realizedNetMicros!)),
    feesMicros: feesComplete ? sum(trades.map((trade) => trade.performance!.paidFeesMicros!)) : null,
    maximumDrawdownMicros: drawdown(trades),
  };
}

export function buildBucketAnalytics(input: {
  state: PersistentState;
  now: number;
  /** Pass the existing dashboard calculation to avoid calculating financial totals twice. */
  performance?: PerformanceSummary;
}): BucketAnalytics {
  const { state } = input;
  const performance = input.performance?.mode === state.mode ? input.performance : buildPerformance({
    state, now: input.now, books: new Map(), markets: new Map(),
  });
  const byHolding = new Map(performance.holdings.map((holding) => [holding.holdingId, holding]));
  const intents = new Map<string, Intent[]>();
  for (const intent of state.intents.filter((intent) => intent.mode === state.mode))
    intents.set(intent.holdingId, [...intents.get(intent.holdingId) ?? [], intent]);
  const buckets = new Map<number, Trade[]>(Array.from({ length: 10 }, (_, index) => [index + 1, []]));
  let unbucketedTrades = 0;
  for (const holding of state.holdings.filter((holding) => holding.mode === state.mode)) {
    const entry = entryAccounting(holding, intents.get(holding.id) ?? []);
    const bucket = entryPriceBucket(entry.price);
    if (bucket === null) { unbucketedTrades += 1; continue; }
    buckets.get(bucket)!.push({ holding,
      journal: (holding as Holding & { journal?: TradeJournal }).journal,
      performance: byHolding.get(holding.id), entryPrice: entry.price, entryDebitMicros: entry.debit,
    });
  }
  return {
    mode: state.mode,
    buckets: [...buckets].map(([price, trades]) => summarize(price, trades)),
    unbucketedTrades,
    basis: {
      price: "Actual average entry fill price. Each whole-cent bucket includes prices below the next cent; the 10¢ bucket ends at 10¢.",
      reach: "Sampled best executable bids from completed first halves, including observed no-bid markets. A touched bid does not prove the entire position could fill. Missing or ongoing observations are excluded.",
      returns: "Closed positions only, net of recorded fees, divided by original purchase cost including entry fees. Total P&L also includes confirmed partial sales.",
      drawdown: "Maximum decline in the dated realized net-P&L curve. Open-position losses are excluded; unavailable history is shown as missing.",
    },
  };
}
