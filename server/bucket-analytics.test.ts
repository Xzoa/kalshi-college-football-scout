import test from "node:test";
import assert from "node:assert/strict";
import { buildBucketAnalytics, entryPriceBucket } from "./bucket-analytics.ts";
import { freshState, type Holding, type Intent, type PersistentState } from "./store.ts";
import { createTradeJournal, observeTradeJournal, recordJournalRealized, type TradeJournal } from "./trade-journal.ts";

const NOW = 1_789_233_600_000;
type JournalHolding = Holding & { journal?: TradeJournal };
function addTrade(state: PersistentState, input: {
  id?: string; price?: number; soldAt?: number; salePrice?: number; quantity?: number; remaining?: number;
  maxBid?: number | null; maxTrade?: number; complete?: boolean; observed?: boolean; mode?: "practice" | "live";
  entryFees?: number; exitFees?: number;
} = {}): JournalHolding {
  const id = input.id ?? `h${state.holdings.length + 1}`;
  const price = input.price ?? 100;
  const quantity = input.quantity ?? 10;
  const remaining = input.remaining ?? 0;
  const mode = input.mode ?? "practice";
  const sold = quantity - remaining;
  const entryCost = price * quantity * 100;
  const entryFees = input.entryFees ?? 1000;
  const exitFees = input.exitFees ?? (sold > 0 ? 1000 : 0);
  const saleCost = (input.salePrice ?? 200) * sold * 100;
  let journal = createTradeJournal({ at: NOW, requestedQuantity: quantity, entryPrice: price });
  if (input.observed !== false) journal = observeTradeJournal(journal, { at: NOW + 1000, firstHalf: true,
    heldQuantity: quantity, book: { observedAt: NOW + 1000,
      bids: input.maxBid === null ? [] : [{ price: input.maxBid ?? 200, quantity: 0.01 }], asks: [] },
    lastTrade: input.maxTrade === undefined ? undefined : { price: input.maxTrade, at: NOW + 500 } });
  if (input.complete !== false) journal = observeTradeJournal(journal, { at: NOW + 2000,
    heldQuantity: remaining, firstHalf: false, halftime: true });
  const cost = entryCost * remaining / quantity;
  const fees = entryFees * remaining / quantity;
  const pnl = saleCost - entryCost + cost - entryFees + fees - exitFees;
  if (sold > 0) journal = recordJournalRealized(journal, { id: `${id}-realized`, at: input.soldAt ?? NOW + 1500, netMicros: pnl });
  const holding: JournalHolding = {
    id, mode, gameId: id, ticker: id, title: id, team: id, quantity: remaining,
    costMicros: cost, entryFeesMicros: fees, openedAt: NOW, initialAveragePrice: price,
    initialCostMicros: entryCost, initialQuantityHundredths: quantity * 100, forceClose: false, game: {}, journal,
  };
  const buy: Intent = {
    id: `${id}-buy`, mode, ticker: id, gameId: id, holdingId: id, action: "buy", quantity, price,
    reserved: 0, createdAt: NOW, status: "done", reason: "entry", game: {}, fillIds: [`${id}-buy-fill`],
    appliedQuantityHundredths: quantity * 100, appliedCostMicros: entryCost, appliedFeeMicros: entryFees,
  };
  state.holdings.push(holding);
  state.intents.push(buy);
  if (sold > 0) {
    state.intents.push({ ...buy, id: `${id}-sell`, action: "sell", quantity: sold, price: input.salePrice ?? 200,
      fillIds: [`${id}-sell-fill`], appliedQuantityHundredths: sold * 100,
      appliedCostMicros: saleCost, appliedFeeMicros: exitFees });
    state.realized.push({ at: input.soldAt ?? NOW + 1500, mode, micros: pnl });
  }
  return holding;
}
const report = (state: PersistentState) => buildBucketAnalytics({ state, now: NOW + 3000 });

test("analytics always includes all ten entry buckets and defines fractional entries without rounding up", () => {
  const empty = report(freshState());
  assert.deepEqual(empty.buckets.map((bucket) => bucket.entryCents), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const price of [100, 200, 500, 1000]) assert.equal(entryPriceBucket(price), price / 100);
  assert.equal(entryPriceBucket(199.99), 1);
  assert.equal(entryPriceBucket(999.99), 9);
  assert.equal(entryPriceBucket(1000.01), null);
  assert.equal(entryPriceBucket(99.99), null);
  assert.equal(empty.buckets[0]!.reachingPercent["2x"], null);
  assert.equal(empty.buckets[0]!.totalPnlMicros, 0);
});

test("1c, 2c, 5c and 10c entries use their own true fill average for reaches", () => {
  const state = freshState();
  for (const price of [100, 200, 500, 1000]) addTrade(state, { price, maxBid: price * 2, maxTrade: price * 3 });
  const result = report(state);
  for (const cents of [1, 2, 5, 10]) {
    const bucket = result.buckets[cents - 1]!;
    assert.equal(bucket.trades, 1);
    assert.equal(bucket.reachingPercent["1.5x"], 100);
    assert.equal(bucket.reachingPercent["2x"], 100);
    assert.equal(bucket.reachingPercent["3x"], 0);
    assert.equal(bucket.averageMaximumFirstHalfPrice, cents * 300);
    assert.equal(bucket.averageMaximumFirstHalfBid, cents * 200);
  }
});

test("no-bid longshots remain in completed reach denominators, ongoing and missing samples do not", () => {
  const state = freshState();
  addTrade(state, { maxBid: 200 });
  addTrade(state, { maxBid: null });
  addTrade(state, { maxBid: 9000, complete: false });
  addTrade(state, { observed: false });
  const bucket = report(state).buckets[0]!;
  assert.equal(bucket.trades, 4);
  assert.equal(bucket.completedFirstHalfTrades, 3);
  assert.equal(bucket.reachSampleTrades, 2);
  assert.equal(bucket.reachingPercent["2x"], 50);
  assert.equal(bucket.tradesWithFirstHalfBid, 1);
  assert.equal(bucket.averageMaximumFirstHalfBid, 200);
});

test("a last trade spike cannot satisfy any executable bid target", () => {
  const state = freshState();
  addTrade(state, { maxBid: 100, maxTrade: 1000 });
  const bucket = report(state).buckets[0]!;
  assert.equal(bucket.averageMaximumFirstHalfPrice, 1000);
  assert.equal(bucket.averageMaximumFirstHalfBid, 100);
  assert.deepEqual(Object.values(bucket.reachingPercent), [0, 0, 0, 0, 0, 0, 0]);
});

test("known first-half trade prices remain reportable when book observations are unavailable", () => {
  const state = freshState();
  const holding = addTrade(state, { observed: false });
  holding.journal!.firstHalf.highestTradePrice = 500;
  holding.journal!.firstHalf.highestTradeAt = NOW + 500;
  const bucket = report(state).buckets[0]!;
  assert.equal(bucket.reachSampleTrades, 0);
  assert.equal(bucket.reachingPercent["5x"], null);
  assert.equal(bucket.averageMaximumFirstHalfPrice, 500);
  assert.equal(bucket.tradesWithFirstHalfTradePrice, 1);
});

test("a rapid 1c to 10c bid reaches every requested threshold even if depth is only 0.01 contracts", () => {
  const state = freshState();
  addTrade(state, { maxBid: 1000 });
  assert.deepEqual(Object.values(report(state).buckets[0]!.reachingPercent), [100, 100, 100, 100, 100, 100, 100]);
});

test("closed returns include all fees, partial sale P&L remains separate from closed win rates", () => {
  const state = freshState();
  addTrade(state, { salePrice: 200 }); // +98000, debit101000
  addTrade(state, { salePrice: 50 }); // -52000
  addTrade(state, { salePrice: 200, remaining: 5 }); // +48500, still open
  const bucket = report(state).buckets[0]!;
  assert.equal(bucket.closedTrades, 2);
  assert.equal(bucket.closedTradesWithResults, 2);
  assert.equal(bucket.openTrades, 1);
  assert.equal(bucket.totalPnlMicros, 94_500);
  assert.equal(bucket.feesMicros, 6000);
  assert.equal(bucket.winRatePercent, 50);
  assert.equal(bucket.averageWinnerMicros, 98_000);
  assert.equal(bucket.averageLoserMicros, -52_000);
  assert.equal(bucket.averageRealizedReturn, (98_000 / 101_000 - 52_000 / 101_000) / 2);
  assert.equal(bucket.medianRealizedReturn, bucket.averageRealizedReturn);
});

test("maximum drawdown follows dated realized events and counts initial losses", () => {
  const state = freshState();
  addTrade(state, { salePrice: 200, soldAt: NOW + 200 }); // +98k
  addTrade(state, { salePrice: 50, soldAt: NOW + 300 }); // -52k
  addTrade(state, { salePrice: 25, soldAt: NOW + 100 }); // -77k
  assert.equal(report(state).buckets[0]!.maximumDrawdownMicros, 77_000);
});

test("missing realized event history does not fabricate a drawdown or destroy known P&L", () => {
  const state = freshState();
  const holding = addTrade(state);
  holding.journal!.realizedEvents = [];
  const bucket = report(state).buckets[0]!;
  assert.equal(bucket.totalPnlMicros, 98_000);
  assert.equal(bucket.maximumDrawdownMicros, null);
});

test("legacy incomplete accounting and out-of-range positions are reported honestly", () => {
  const state = freshState();
  const holding = addTrade(state);
  state.intents = [];
  holding.journal = undefined;
  addTrade(state, { price: 1100 });
  const result = report(state);
  assert.equal(result.unbucketedTrades, 1);
  assert.equal(result.buckets[0]!.trades, 1);
  assert.equal(result.buckets[0]!.totalPnlMicros, null);
  assert.equal(result.buckets[0]!.averageRealizedReturn, null);
  assert.equal(result.buckets[0]!.reachSampleTrades, 0);
});

test("practice and live cohorts and financial results remain separate", () => {
  const state = freshState();
  addTrade(state, { price: 100, mode: "practice" });
  addTrade(state, { price: 100, mode: "live", salePrice: 9000 });
  assert.equal(report(state).buckets[0]!.trades, 1);
  assert.equal(report(state).buckets[0]!.totalPnlMicros, 98_000);
  state.mode = "live";
  assert.equal(report(state).buckets[0]!.trades, 1);
  assert.equal(report(state).buckets[0]!.totalPnlMicros, 8_898_000);
});

test("actual average entry beats the intended entry price when assigning the bucket", () => {
  const state = freshState();
  const holding = addTrade(state, { price: 200 });
  holding.initialAveragePrice = 100;
  holding.journal!.intendedEntryPrice = 100;
  assert.equal(report(state).buckets[0]!.trades, 0);
  assert.equal(report(state).buckets[1]!.trades, 1);
});
