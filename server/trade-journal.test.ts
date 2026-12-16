import test from "node:test";
import assert from "node:assert/strict";
import { createTradeJournal, journalQuote, observeTradeJournal, recordHalftimeAttempt, recordJournalRealized } from "./trade-journal.ts";
import type { OrderBook } from "./strategy.ts";

const NOW = 1_789_233_600_000;
const book = (changes: Partial<OrderBook> = {}): OrderBook => ({
  observedAt: NOW, bids: [{ price: 100, quantity: 2 }], asks: [{ price: 200, quantity: 3 }], ...changes,
});
const journal = () => createTradeJournal({ at: NOW, requestedQuantity: 1000, entryPrice: 100, book: book({ bids: [] }) });

test("journal preserves a 1c intended entry and a no-bid book without inventing exit value", () => {
  const result = journal();
  assert.equal(result.intendedEntryPrice, 100);
  assert.equal(result.requestedQuantityHundredths, 100_000);
  assert.equal(result.entryQuote!.bestBid, null);
  assert.equal(result.entryQuote!.spread, null);
  assert.equal(result.entryQuote!.visibleBidQuantityHundredths, 0);
  assert.equal(result.entryQuote!.estimatedExit.grossProceedsMicros, null);
  assert.equal(result.entryQuote!.estimatedExit.unpricedQuantityHundredths, 100_000);
});

test("thin books value only actual visible quantity at executable bid prices", () => {
  const result = journalQuote(book({
    bids: [{ price: 100, quantity: 0.5 }, { price: 150, quantity: 1.25 }],
  }), NOW, 370)!;
  assert.equal(result.bestBid, 150);
  assert.equal(result.bestAsk, 200);
  assert.equal(result.spread, 50);
  assert.equal(result.visibleBidQuantityHundredths, 175);
  assert.equal(result.estimatedExit.sellableQuantityHundredths, 175);
  assert.equal(result.estimatedExit.unpricedQuantityHundredths, 36_825);
  assert.equal(result.estimatedExit.grossProceedsMicros, 23_750);
});

test("stale, malformed and crossed quotes are unknown rather than zero", () => {
  for (const value of [book({ observedAt: NOW - 30_001 }), book({ observedAt: NOW + 5001 }),
    book({ valid: false }), book({ bids: [{ price: 200, quantity: 1 }] }),
    book({ bids: [{ price: 100, quantity: 0.001 }] })])
    assert.equal(journalQuote(value, NOW, 1), null);
  assert.equal(journalQuote(undefined, NOW, 1), null);
  assert.equal(journalQuote(book({ bids: [{ price: 9999, quantity: 90_071_992_547.4 }], asks: [] }), NOW, 90_071_992_547.4), null);
});

test("first-half observations exclude pregame and distinguish last trade from executable bid", () => {
  const original = journal();
  const pregame = observeTradeJournal(original, { at: NOW, book: book(), heldQuantity: 370, firstHalf: false,
    lastTrade: { at: NOW, price: 900 } });
  assert.equal(pregame.firstHalf.observations, 0);
  const active = observeTradeJournal(pregame, { at: NOW + 1000, book: book({ observedAt: NOW + 1000 }),
    heldQuantity: 370, firstHalf: true, firstHalfStartedAt: NOW + 1,
    lastTrade: { at: NOW + 500, price: 900 } });
  assert.equal(active.firstHalf.highestBid, 100);
  assert.equal(active.firstHalf.highestAsk, 200);
  assert.equal(active.firstHalf.highestTradePrice, 900);
  assert.equal(active.latestQuote!.estimatedExit.heldQuantityHundredths, 37_000);
  assert.equal(active.entryQuote!.estimatedExit.heldQuantityHundredths, 100_000);
  assert.equal(original.firstHalf.observations, 0);
});

test("a repeated snapshot does not multiply observations or turn visible depth into fills", () => {
  const input = { at: NOW, book: book(), heldQuantity: 2, firstHalf: true,
    targets: [{ id: "stage1", price: 100, quantityHundredths: 200 }] };
  const once = observeTradeJournal(journal(), input);
  const twice = observeTradeJournal(once, input);
  assert.equal(twice.firstHalf.observations, 1);
  assert.equal(twice.targets.stage1!.maximumConcurrentFillQuantityHundredths, 200);
  assert.equal(twice.targets.stage1!.maximumVisibleQuantityHundredths, 200);
});

test("simultaneously marketable targets share one thin bid and cap at current holding", () => {
  const result = observeTradeJournal(journal(), { at: NOW,
    book: book({ bids: [{ price: 1000, quantity: 2.5 }], asks: [{ price: 1100, quantity: 2 }] }),
    heldQuantity: 2, firstHalf: true,
    targets: [{ id: "one", price: 200, quantityHundredths: 125 },
      { id: "two", price: 300, quantityHundredths: 125 },
      { id: "three", price: 400, quantityHundredths: 125 }],
  });
  assert.equal(result.firstHalf.highestBid, 1000);
  assert.equal(result.targets.one!.firstBidReachedAt, NOW);
  assert.equal(result.targets.two!.firstBidReachedAt, NOW);
  assert.equal(result.targets.three!.firstBidReachedAt, NOW);
  assert.equal(result.targets.one!.maximumConcurrentFillQuantityHundredths, 125);
  assert.equal(result.targets.two!.maximumConcurrentFillQuantityHundredths, 75);
  assert.equal(result.targets.three!.maximumConcurrentFillQuantityHundredths, 0);
});

test("no-bid samples are counted and a later rapid move from 1c to 10c is observed", () => {
  const empty = observeTradeJournal(journal(), { at: NOW, book: book({ bids: [] }), heldQuantity: 370, firstHalf: true });
  const jump = observeTradeJournal(empty, { at: NOW + 1000, heldQuantity: 370, firstHalf: true,
    book: book({ observedAt: NOW + 1000, bids: [{ price: 1000, quantity: 1 }], asks: [{ price: 1100, quantity: 1 }] }) });
  assert.equal(jump.firstHalf.noBidObservations, 1);
  assert.equal(jump.firstHalf.bidObservations, 1);
  assert.equal(jump.firstHalf.observations, 2);
  assert.equal(jump.firstHalf.highestBid, 1000);
  assert.equal(jump.firstHalf.highestTradePrice, null);
});

test("halftime persists remaining liquidity and freezes first-half highs across restart", () => {
  const first = observeTradeJournal(journal(), { at: NOW, book: book(), heldQuantity: 370, firstHalf: true });
  const halftime = observeTradeJournal(first, { at: NOW + 1000, book: book({ observedAt: NOW + 1000, bids: [] }),
    heldQuantity: 150, firstHalf: false, halftime: true });
  const restarted = JSON.parse(JSON.stringify(halftime));
  const late = observeTradeJournal(restarted, { at: NOW + 2000, book: book({ observedAt: NOW + 2000,
    bids: [{ price: 1000, quantity: 10 }], asks: [] }), heldQuantity: 150, firstHalf: true,
    lastTrade: { price: 1500, at: NOW + 2000 } });
  assert.equal(late.firstHalf.complete, true);
  assert.equal(late.firstHalf.endedAt, NOW + 1000);
  assert.equal(late.firstHalf.highestBid, 100);
  assert.equal(late.firstHalf.highestTradePrice, null);
  assert.equal(late.halftime.quote!.estimatedExit.unpricedQuantityHundredths, 15_000);
  assert.equal(late.halftime.quote!.estimatedExit.grossProceedsMicros, null);
});

test("halftime attempts and realized events are idempotent with explicit fee corrections", () => {
  const attempt = { id: "order1", at: NOW, mode: "best_bid", quantityHundredths: 100,
    limitPrice: 100, outcome: "submitted" as const };
  let result = recordHalftimeAttempt(journal(), attempt);
  result = recordHalftimeAttempt(result, { ...attempt, outcome: "partial", orderId: "exchange-order1" });
  assert.equal(result.halftime.attempts.length, 1);
  assert.equal(result.halftime.attempts[0]!.outcome, "partial");
  const event = { id: "sell-fill1", at: NOW, netMicros: 10_000 };
  result = recordJournalRealized(result, event);
  result = recordJournalRealized(result, event);
  result = recordJournalRealized(result, { ...event, netMicros: 9000 });
  result = recordJournalRealized(result, { id: "fee-correction", at: NOW + 1, netMicros: -1000 });
  assert.equal(result.realizedEvents.length, 2);
  assert.equal(result.realizedEvents.reduce((total, item) => total + item.netMicros, 0), 8000);
});

test("actual trade highs reject pre-kickoff and future trades", () => {
  const preKickoff = observeTradeJournal(journal(), { at: NOW + 2000, heldQuantity: 1, firstHalf: true,
    firstHalfStartedAt: NOW + 1000, lastTrade: { at: NOW, price: 9000 } });
  assert.equal(preKickoff.firstHalf.highestTradePrice, null);
  const future = observeTradeJournal(preKickoff, { at: NOW + 2000, heldQuantity: 1, firstHalf: true,
    lastTrade: { at: NOW + 2001, price: 9000 } });
  assert.equal(future.firstHalf.highestTradePrice, null);
});
