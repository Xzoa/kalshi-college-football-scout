import { quantityHundredths, type BookLevel, type OrderBook } from "./strategy.ts";

/** Prices are $0.0001 units; money is integer millionths of a dollar. */
export interface JournalQuote {
  at: number;
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  bids: BookLevel[];
  asks: BookLevel[];
  visibleBidQuantityHundredths: number;
  visibleAskQuantityHundredths: number;
  estimatedExit: {
    heldQuantityHundredths: number;
    sellableQuantityHundredths: number;
    unpricedQuantityHundredths: number;
    /** Gross value of visible buyers only. Null when there are no buyers. */
    grossProceedsMicros: number | null;
  };
}

export interface JournalTarget {
  id: string;
  price: number;
  quantityHundredths: number;
  firstBidReachedAt: number | null;
  maximumVisibleQuantityHundredths: number;
  /** One snapshot, sharing depth with earlier targets. This is not an actual fill. */
  maximumConcurrentFillQuantityHundredths: number;
}

export interface HalftimeAttempt {
  id: string;
  at: number;
  mode: string;
  quantityHundredths: number;
  limitPrice: number | null;
  orderId?: string;
  outcome: "submitted" | "resting" | "partial" | "filled" | "no_bid" | "rejected" | "uncertain";
}

export interface JournalRealizedEvent {
  /** Stable fill/correction identity. Repeating it replaces, rather than adds, its value. */
  id: string;
  at: number;
  netMicros: number;
}

export interface TradeJournal {
  version: 1;
  intendedEntryPrice: number;
  requestedQuantityHundredths: number;
  createdAt: number;
  entryQuote: JournalQuote | null;
  latestQuote: JournalQuote | null;
  firstHalf: {
    observations: number;
    bidObservations: number;
    noBidObservations: number;
    firstObservedAt: number | null;
    lastObservedAt: number | null;
    highestBid: number | null;
    highestAsk: number | null;
    highestTradePrice: number | null;
    highestTradeAt: number | null;
    /** A confirmed clock reached halftime; this does not imply uninterrupted coverage. */
    complete: boolean;
    endedAt: number | null;
  };
  targets: Record<string, JournalTarget>;
  halftime: { at: number | null; quote: JournalQuote | null; attempts: HalftimeAttempt[] };
  realizedEvents: JournalRealizedEvent[];
}

const validPrice = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < 10_000;
const validAt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const max = (previous: number | null, value: number | null) =>
  value === null ? previous : previous === null ? value : Math.max(previous, value);

function checkedSum(values: number[]): number {
  const total = values.reduce((sum, value) => sum + BigInt(value), 0n);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("Journal amount exceeds safe integer range");
  return Number(total);
}

function checkedProduct(a: number, b: number): number {
  const value = BigInt(a) * BigInt(b);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("Journal amount exceeds safe integer range");
  return Number(value);
}

/** An empty bid side is valid, observable data, not an eligibility failure. */
export function journalQuote(book: OrderBook | undefined, at: number, heldQuantity: number): JournalQuote | null {
  if (!book || book.valid === false || !validAt(at) || !validAt(book.observedAt) ||
    at - book.observedAt > 30_000 || book.observedAt - at > 5000) return null;
  try {
    const held = quantityHundredths(heldQuantity);
    const normalize = (levels: readonly BookLevel[]) => {
      const byPrice = new Map<number, number>();
      for (const level of levels) {
        if (!validPrice(level.price)) throw new RangeError("Invalid journal book price");
        const quantity = quantityHundredths(level.quantity);
        if (quantity <= 0) throw new RangeError("Invalid journal book quantity");
        byPrice.set(level.price, checkedSum([byPrice.get(level.price) ?? 0, quantity]));
      }
      return [...byPrice].map(([price, quantity]) => ({ price, quantity: quantity / 100 }));
    };
    const bids = normalize(book.bids).sort((a, b) => b.price - a.price);
    const asks = normalize(book.asks).sort((a, b) => a.price - b.price);
    const bestBid = bids[0]?.price ?? null;
    const bestAsk = asks[0]?.price ?? null;
    if (bestBid !== null && bestAsk !== null && bestBid >= bestAsk) return null;
    let remaining = held;
    const values: number[] = [];
    for (const bid of bids) {
      const quantity = Math.min(remaining, quantityHundredths(bid.quantity));
      values.push(checkedProduct(bid.price, quantity));
      remaining -= quantity;
    }
    return {
      at: book.observedAt, bestBid, bestAsk,
      spread: bestBid === null || bestAsk === null ? null : bestAsk - bestBid,
      bids, asks,
      visibleBidQuantityHundredths: checkedSum(bids.map((level) => quantityHundredths(level.quantity))),
      visibleAskQuantityHundredths: checkedSum(asks.map((level) => quantityHundredths(level.quantity))),
      estimatedExit: {
        heldQuantityHundredths: held,
        sellableQuantityHundredths: held - remaining,
        unpricedQuantityHundredths: remaining,
        grossProceedsMicros: held === 0 ? 0 : remaining === held ? null : checkedSum(values),
      },
    };
  } catch {
    return null;
  }
}

export function createTradeJournal(input: {
  requestedQuantity: number;
  entryPrice: number;
  at: number;
  book?: OrderBook;
}): TradeJournal {
  if (!validPrice(input.entryPrice) || !validAt(input.at)) throw new RangeError("Invalid journal entry");
  const quote = journalQuote(input.book, input.at, input.requestedQuantity);
  return {
    version: 1,
    intendedEntryPrice: input.entryPrice,
    requestedQuantityHundredths: quantityHundredths(input.requestedQuantity),
    createdAt: input.at,
    entryQuote: quote,
    latestQuote: quote,
    firstHalf: {
      observations: 0, bidObservations: 0, noBidObservations: 0,
      firstObservedAt: null, lastObservedAt: null, highestBid: null, highestAsk: null,
      highestTradePrice: null, highestTradeAt: null, complete: false, endedAt: null,
    },
    targets: {},
    halftime: { at: null, quote: null, attempts: [] },
    realizedEvents: [],
  };
}

export interface JournalObservation {
  at: number;
  book?: OrderBook;
  heldQuantity: number;
  /** Caller must verify the game clock, including that this quote belongs to the first half. */
  firstHalf: boolean;
  halftime?: boolean;
  /** Actual reported trade, with its exchange timestamp. Never pass an ask or candle high. */
  lastTrade?: { price: number; at: number };
  /** Optional known kickoff boundary prevents older pregame trades from inflating first-half highs. */
  firstHalfStartedAt?: number;
  targets?: readonly { id: string; price: number; quantityHundredths: number }[];
}

/** Pure and restart-safe: the caller persists the returned journal with the holding. */
export function observeTradeJournal(journal: TradeJournal, input: JournalObservation): TradeJournal {
  if (!validAt(input.at)) throw new RangeError("Invalid journal observation time");
  const next = structuredClone(journal);
  const quote = journalQuote(input.book, input.at, input.heldQuantity);
  if (quote && (!next.latestQuote || quote.at >= next.latestQuote.at)) next.latestQuote = quote;
  const half = next.firstHalf;
  const quoteInHalf = input.firstHalf && !half.complete && quote &&
    quote.at >= (input.firstHalfStartedAt ?? journal.createdAt);
  if (quoteInHalf && (half.lastObservedAt === null || quote.at > half.lastObservedAt)) {
    half.observations += 1;
    if (quote.bestBid === null) half.noBidObservations += 1;
    else half.bidObservations += 1;
    half.firstObservedAt ??= quote.at;
    half.lastObservedAt = quote.at;
    half.highestBid = max(half.highestBid, quote.bestBid);
    half.highestAsk = max(half.highestAsk, quote.bestAsk);
  }
  const trade = input.lastTrade;
  if (input.firstHalf && !half.complete && trade && validPrice(trade.price) && validAt(trade.at) &&
    trade.at >= (input.firstHalfStartedAt ?? journal.createdAt) && trade.at <= input.at &&
    (half.highestTradePrice === null || trade.price > half.highestTradePrice)) {
    half.highestTradePrice = trade.price;
    half.highestTradeAt = trade.at;
  }
  // Depth is shared between targets in one snapshot. We do not accumulate it
  // across snapshots: repeated displayed liquidity is not evidence of new fills.
  const available = quoteInHalf ? quote.bids.map((level) => ({
    price: level.price, quantity: quantityHundredths(level.quantity),
  })) : [];
  let capacity = quantityHundredths(input.heldQuantity);
  for (const target of [...input.targets ?? []].sort((a, b) => a.price - b.price || a.id.localeCompare(b.id))) {
    if (!target.id || !validPrice(target.price) || !Number.isSafeInteger(target.quantityHundredths) || target.quantityHundredths < 0)
      throw new RangeError("Invalid journal target");
    const previous = next.targets[target.id];
    const level: JournalTarget = previous?.price === target.price ? { ...previous, ...target } : {
      ...target, firstBidReachedAt: null, maximumVisibleQuantityHundredths: 0,
      maximumConcurrentFillQuantityHundredths: 0,
    };
    if (quoteInHalf) {
      if (quote.bestBid !== null && quote.bestBid >= target.price) level.firstBidReachedAt ??= quote.at;
      const visible = checkedSum(quote.bids.filter((bid) => bid.price >= target.price).map((bid) => quantityHundredths(bid.quantity)));
      level.maximumVisibleQuantityHundredths = Math.max(level.maximumVisibleQuantityHundredths, visible);
      let needed = Math.min(capacity, target.quantityHundredths);
      const initial = needed;
      for (const bid of available) {
        if (bid.price < target.price) continue;
        const consumed = Math.min(needed, bid.quantity);
        needed -= consumed;
        bid.quantity -= consumed;
      }
      capacity -= initial - needed;
      level.maximumConcurrentFillQuantityHundredths = Math.max(level.maximumConcurrentFillQuantityHundredths, initial - needed);
    }
    next.targets[target.id] = level;
  }
  if (input.halftime) {
    next.halftime.at ??= input.at;
    next.halftime.quote ??= quote;
    half.complete = true;
    half.endedAt ??= input.at;
  }
  return next;
}

export function recordHalftimeAttempt(journal: TradeJournal, attempt: HalftimeAttempt): TradeJournal {
  if (!attempt.id || !validAt(attempt.at) || !Number.isSafeInteger(attempt.quantityHundredths) || attempt.quantityHundredths < 0 ||
    (attempt.limitPrice !== null && !validPrice(attempt.limitPrice))) throw new RangeError("Invalid halftime attempt");
  const next = structuredClone(journal);
  const index = next.halftime.attempts.findIndex((entry) => entry.id === attempt.id);
  if (index < 0) next.halftime.attempts.push(attempt);
  else next.halftime.attempts[index] = attempt;
  return next;
}

export function recordJournalRealized(journal: TradeJournal, event: JournalRealizedEvent): TradeJournal {
  if (!event.id || !validAt(event.at) || !Number.isSafeInteger(event.netMicros)) throw new RangeError("Invalid realized journal event");
  const next = structuredClone(journal);
  const index = next.realizedEvents.findIndex((entry) => entry.id === event.id);
  if (index < 0) next.realizedEvents.push(event);
  else next.realizedEvents[index] = event;
  return next;
}
