import test from "node:test";
import assert from "node:assert/strict";
import { buildPerformance, type PerformanceMarket } from "./analytics.ts";
import { freshState, type Holding, type Intent, type PersistentState } from "./store.ts";
import { DEFAULT_FEE_SCHEDULE, type OrderBook } from "./strategy.ts";

const NOW = Date.parse("2026-09-12T19:00:00Z");
const holding = (changes: Partial<Holding> = {}): Holding => ({
  id: "h1", mode: "practice", gameId: "game1", ticker: "TEAM1", title: "Underdog vs favorite",
  team: "Underdog", quantity: 10, costMicros: 800_000, entryFeesMicros: 50_000,
  openedAt: NOW - 60_000, initialAveragePrice: 800, initialCostMicros: 800_000,
  initialQuantityHundredths: 1000, forceClose: false, game: {}, ...changes,
});
const intent = (changes: Partial<Intent> = {}): Intent => ({
  id: "buy1", mode: "practice", ticker: "TEAM1", gameId: "game1", holdingId: "h1", action: "buy",
  quantity: 10, price: 800, reserved: 0, createdAt: NOW - 60_000, status: "done", reason: "entry",
  fillIds: ["f1"], game: {}, appliedQuantityHundredths: 1000,
  appliedCostMicros: 800_000, appliedFeeMicros: 50_000, ...changes,
});
function state(): PersistentState {
  return { ...freshState(), holdings: [holding()], intents: [intent()] };
}
function report(s: PersistentState, book: OrderBook | null = {
  bids: [{ price: 1600, quantity: 10 }], asks: [], observedAt: NOW,
}, market: PerformanceMarket | null = { marketOpen: true, feeSchedule: DEFAULT_FEE_SCHEDULE }) {
  return buildPerformance({ state: s, now: NOW,
    books: new Map(book ? [["TEAM1", book]] : []),
    markets: new Map(market ? [["TEAM1", market]] : []),
  });
}
function sell(s: PersistentState, changes: Partial<Intent> = {}) {
  s.intents.push(intent({ id: "sell1", action: "sell", fillIds: ["f2"],
    appliedCostMicros: 1_600_000, appliedFeeMicros: 100_000, ...changes }));
}

test("full-depth estimate uses both entry fees and conservative sale fees", () => {
  const r = report(state());
  assert.equal(r.realizedNetMicros, 0);
  assert.equal(r.realizedGrossMicros, 0);
  assert.equal(r.realizedFeesMicros, 0);
  assert.equal(r.recordedFeesMicros, 50_000);
  assert.equal(r.openCostMicros, 850_000);
  assert.equal(r.liquidation.netMicros, 650_000);
  assert.equal(r.holdings[0]!.liquidation.netProceedsMicros, 1_500_000);
  assert.equal(r.liquidation.estimatedSaleFeesMicros, 100_000);
  assert.equal(r.closedTrades, 0);
});

test("partial sale realizes only released basis and does not count as a closed trade", () => {
  const s = state();
  s.holdings[0] = holding({ quantity: 6, costMicros: 480_000, entryFeesMicros: 30_000 });
  sell(s, { quantity: 10, appliedQuantityHundredths: 400, appliedCostMicros: 640_000, appliedFeeMicros: 40_000 });
  s.realized.push({ at: NOW, mode: "practice", micros: 260_000 });
  const r = report(s);
  assert.equal(r.realizedNetMicros, 260_000);
  assert.equal(r.realizedGrossMicros, 320_000);
  assert.equal(r.realizedFeesMicros, 60_000);
  assert.equal(r.recordedFeesMicros, 90_000);
  assert.equal(r.partialExitPositions, 1);
  assert.equal(r.underfilledOrders, 1);
  assert.equal(r.closedTrades, 0);
  assert.equal(r.holdings[0]!.soldQuantity, 4);
  assert.equal(r.liquidation.netMicros, 390_000);
});

test("multiple sale fills and later fee adjustment produce one closed win", () => {
  const s = state();
  s.holdings[0] = holding({ quantity: 0, costMicros: 0, entryFeesMicros: 0 });
  sell(s, { appliedFeeMicros: 101_234,
    fillIds: ["f2", "f3"], fillRecords: {
      f2: { quantityHundredths: 400, costMicros: 640_000, feeMicros: 40_000 },
      f3: { quantityHundredths: 600, costMicros: 960_000, feeMicros: 61_234 },
    },
  });
  s.realized.push({ at: NOW, mode: "practice", micros: 260_000 },
    { at: NOW, mode: "practice", micros: 390_000 },
    { at: NOW, mode: "practice", micros: -1234 });
  const r = report(s);
  assert.equal(r.realizedNetMicros, 648_766);
  assert.equal(r.realizedGrossMicros, 800_000);
  assert.equal(r.realizedFeesMicros, 151_234);
  assert.equal(r.recordedFeesMicros, 151_234);
  assert.equal(r.closedTrades, 1);
  assert.equal(r.wins, 1);
  assert.equal(r.holdings[0]!.closeReason, "sale");
});

test("visible depth prices only the sellable portion, including fractional contracts", () => {
  const s = state();
  s.holdings[0] = holding({ quantity: 1.25, costMicros: 100_001, entryFeesMicros: 5001 });
  s.intents[0] = intent({ quantity: 1.25, appliedQuantityHundredths: 125, appliedCostMicros: 100_001, appliedFeeMicros: 5001 });
  const r = report(s, { bids: [{ price: 1699, quantity: 0.75 }], asks: [], observedAt: NOW });
  const estimate = r.holdings[0]!.liquidation;
  assert.equal(estimate.status, "partial");
  assert.equal(estimate.grossProceedsMicros, 127_425);
  assert.equal(estimate.estimatedSaleFeesMicros, 7500);
  assert.equal(estimate.pricedNetMicros, 56_923); // 127425 - 7500 - ceil(100001*.6) - ceil(5001*.6)
  assert.equal(estimate.netMicros, null);
  assert.equal(r.liquidation.netMicros, null);
  assert.equal(r.liquidation.complete, false);
  assert.equal(r.liquidation.sellableQuantity, 0.75);
  assert.equal(r.liquidation.unpricedQuantity, 0.5);
});

test("stale, empty, invalid and unverified books never value the position at zero", () => {
  const cases: [OrderBook | null, PerformanceMarket | null, string][] = [
    [null, { marketOpen: true, feeSchedule: DEFAULT_FEE_SCHEDULE }, "unavailable"],
    [{ bids: [], asks: [], observedAt: NOW }, { marketOpen: true, feeSchedule: DEFAULT_FEE_SCHEDULE }, "no_buyers"],
    [{ bids: [{ price: 1600, quantity: 10 }], asks: [], observedAt: NOW - 30_001 }, { marketOpen: true, feeSchedule: DEFAULT_FEE_SCHEDULE }, "stale"],
    [{ bids: [{ price: 1600, quantity: 10 }], asks: [], observedAt: NOW + 5001 }, { marketOpen: true, feeSchedule: DEFAULT_FEE_SCHEDULE }, "stale"],
    [{ bids: [{ price: 1600, quantity: 10 }], asks: [], observedAt: NOW, valid: false }, { marketOpen: true, feeSchedule: DEFAULT_FEE_SCHEDULE }, "stale"],
    [{ bids: [{ price: 1600, quantity: 10 }], asks: [], observedAt: NOW }, { marketOpen: true, feeSchedule: null }, "fees_unverified"],
    [{ bids: [{ price: 1600, quantity: 10 }], asks: [], observedAt: NOW }, { marketOpen: false, feeSchedule: DEFAULT_FEE_SCHEDULE }, "market_closed"],
    [{ bids: [{ price: 1600, quantity: 10.001 }], asks: [], observedAt: NOW }, { marketOpen: true, feeSchedule: DEFAULT_FEE_SCHEDULE }, "invalid"],
  ];
  for (const [book, market, expected] of cases) {
    const r = report(state(), book, market);
    assert.equal(r.holdings[0]!.liquidation.status, expected);
    assert.equal(r.holdings[0]!.liquidation.netProceedsMicros, null);
    assert.equal(r.liquidation.netMicros, null);
    assert.equal(r.liquidation.unpricedQuantity, 10);
  }
});

test("book depth across levels and positions never overstates available buyers", () => {
  const s = state();
  s.holdings.push(holding({ id: "h2", ticker: "TEAM2", quantity: 2 }));
  s.intents.push(intent({ id: "buy2", holdingId: "h2", ticker: "TEAM2" }));
  const r = report(s, { bids: [{ price: 1500, quantity: 2 }, { price: 1600, quantity: 3 }], asks: [], observedAt: NOW });
  assert.equal(r.holdings[0]!.liquidation.grossProceedsMicros, 780_000);
  assert.equal(r.liquidation.sellableQuantity, 5);
  assert.equal(r.liquidation.unpricedQuantity, 7);
  assert.equal(r.liquidation.netMicros, null);
});

test("uncertain exits hide liquidation estimates and pending purchases remain reserved", () => {
  const s = state();
  sell(s, { status: "uncertain", fillIds: [], appliedQuantityHundredths: 0, appliedCostMicros: 0, appliedFeeMicros: 0 });
  s.intents.push(intent({ id: "pendingBuy", holdingId: "notYetHeld", status: "pending", reserved: 50_000,
    fillIds: [], appliedQuantityHundredths: undefined, appliedCostMicros: undefined, appliedFeeMicros: undefined }));
  const r = report(s);
  assert.equal(r.unresolvedOrders, 2);
  assert.equal(r.pendingExitOrders, 1);
  assert.equal(r.pendingPurchaseMicros, 5_000_000);
  assert.equal(r.holdings[0]!.unresolvedExit, true);
  assert.equal(r.holdings[0]!.liquidation.status, "unavailable");
  assert.equal(r.liquidation.netMicros, null);
  assert.equal(r.underfilledOrders, 0);
});

test("mode isolation includes fees, holds, pending orders and timezone daily net", () => {
  const s = state();
  s.settings.timezone = "America/New_York";
  s.holdings.push(holding({ id: "live", mode: "live", quantity: 1000 }));
  s.intents.push(intent({ id: "live", holdingId: "live", mode: "live", reserved: 99999, status: "pending" }));
  s.realized.push({ at: NOW, mode: "live", micros: 999_999_999 },
    { at: Date.parse("2026-09-12T03:30:00Z"), mode: "practice", micros: -20_000 },
    { at: NOW, mode: "practice", micros: 5000 });
  const r = report(s);
  assert.equal(r.realizedNetMicros, -15_000);
  assert.equal(r.todayNetMicros, 5000);
  assert.equal(r.recordedFeesMicros, 50_000);
  assert.equal(r.pendingPurchaseMicros, 0);
  assert.equal(r.openPositions, 1);
  assert.equal(r.realizedGrossMicros, null); // Unattributed legacy ledger entries.
});

test("old closed settlements retain ledger net but never invent sale wins or fees", () => {
  const s = state();
  s.holdings[0] = holding({ quantity: 0, costMicros: 0, entryFeesMicros: 0 });
  s.realized.push({ at: NOW, mode: "practice", micros: 9_150_000 });
  const r = report(s);
  assert.equal(r.realizedNetMicros, 9_150_000);
  assert.equal(r.closedTrades, 1);
  assert.equal(r.unclassifiedClosed, 1);
  assert.equal(r.wins, 0);
  assert.equal(r.realizedGrossMicros, null);
  assert.equal(r.holdings[0]!.closeReason, "unknown");
});

test("attributed settlement after a partial sale closes one loss with exact basis and fees", () => {
  const s = state();
  s.holdings[0] = { ...holding({ quantity: 0, costMicros: 0, entryFeesMicros: 0 }),
    settlement: { at: NOW, quantityHundredths: 600, revenueMicros: 0 },
  } as Holding;
  sell(s, { appliedQuantityHundredths: 400, appliedCostMicros: 640_000, appliedFeeMicros: 40_000 });
  s.realized.push({ at: NOW, mode: "practice", micros: 260_000 }, { at: NOW, mode: "practice", micros: -510_000 });
  const r = report(s);
  assert.equal(r.realizedNetMicros, -250_000);
  assert.equal(r.realizedGrossMicros, -160_000);
  assert.equal(r.realizedFeesMicros, 90_000);
  assert.equal(r.closedTrades, 1);
  assert.equal(r.losses, 1);
  assert.equal(r.holdings[0]!.closeReason, "settlement");
});

test("legacy complete fill records can recover detail without double counting applied totals", () => {
  const s = state();
  s.intents[0] = intent({ appliedQuantityHundredths: undefined, appliedCostMicros: undefined,
    appliedFeeMicros: undefined,
    fillRecords: { f1: { quantityHundredths: 1000, costMicros: 800_000, feeMicros: 50_000 } } });
  const r = report(s);
  assert.equal(r.feesComplete, true);
  assert.equal(r.recordedFeesMicros, 50_000);
  assert.equal(r.holdings[0]!.realizedNetMicros, 0);
  delete s.intents[0]!.fillRecords;
  const missing = report(s);
  assert.equal(missing.feesComplete, false);
  assert.equal(missing.holdings[0]!.paidFeesMicros, null);
  assert.equal(missing.realizedFeesMicros, null);
});

test("no holdings and no activity produces zero totals, not fabricated completed trades", () => {
  const r = report(freshState());
  assert.equal(r.realizedNetMicros, 0);
  assert.equal(r.realizedGrossMicros, 0);
  assert.equal(r.closedTrades, 0);
  assert.equal(r.liquidation.netMicros, 0);
  assert.equal(r.feesComplete, true);
});
