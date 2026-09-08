import test from "node:test";
import assert from "node:assert/strict";
import { Engine, type EngineOptions } from "./engine.ts";
import { freshState, Store, type Holding, type Intent } from "./store.ts";
import { restoreHoldingFromFills } from "./recovery.ts";
import { OrderManager } from "./order-manager.ts";
import type { KalshiGame } from "./kalshi.ts";

const at = Date.parse("2026-09-12T18:00:00Z");
const game: KalshiGame = {
  id: "audit-game", eventTicker: "KXNCAAFGAME-AUDIT", marketTicker: "KXNCAAFGAME-AUDIT-TEAM",
  title: "Underdog at Favorite", team: "Underdog", kickoffAt: at - 60_000, milestoneId: "audit-clock",
  clock: { status: "in_progress", period: 1, secondsRemaining: 850, observedAt: at, reliable: true, sourceUpdatedAt: at },
  marketOpen: true, priceRanges: [{ start: 0, end: 10_000, step: 100 }],
  fee: { known: true, type: "quadratic", multiplier: 1, observedAt: at },
  indicativeAsk: 100, indicativeBid: null, result: "", rules: "College football winner", url: "https://kalshi.com",
};
const holding = (mode: "practice" | "live", quantity = 10): Holding => ({
  id: "audit-holding", mode, gameId: game.id, ticker: game.marketTicker, title: game.title, team: game.team,
  quantity, costMicros: quantity * 10_000, entryFeesMicros: quantity * 1_000,
  initialAveragePrice: 100, initialCostMicros: 100_000, initialQuantityHundredths: 1000,
  openedAt: at - 1000, forceClose: false, game,
});
const intent = (changes: Partial<Intent> = {}): Intent => ({
  id: "audit-order", mode: "practice", ticker: game.marketTicker, gameId: game.id, holdingId: "audit-holding",
  action: "sell", quantity: 2.5, price: 200, reserved: 0, createdAt: at - 1000,
  status: "pending", timeInForce: "good_till_canceled", purpose: "target", stageId: "level-1",
  fillIds: [], reason: "Saved before simulated placement", game, ...changes,
});

test("a crash between saving and accepting a paper GTC cannot permanently block its real held position", async () => {
  for (const status of ["pending", "uncertain"] as const) {
    const store = new Store("", true), state = freshState();
    state.holdings = [holding("practice")];
    state.entered = [`practice:${game.id}`];
    state.intents = [intent({ status, createdAt: at - 30_000 })];
    store.save(state);
    let exchangeMutations = 0;
    const client: ReturnType<NonNullable<EngineOptions["clientFactory"]>> = {
      async discoverCollegeFootball() { return { games: [game], observedAt: at, warnings: [] }; },
      async getGame() { return game; },
      async getOrderbook() { return { bids: [], asks: [{ price: 100, quantity: .01 }], observedAt: at, valid: true }; },
      async getExchangeStatus() { return { exchangeActive: true, tradingActive: true }; },
      async getOrders() { return []; }, async getOrder() { throw new Error("Unexpected account read"); },
      async getFills() { return []; }, async getPositions() { return []; }, async getSettlements() { return []; },
      async getBalance() { return { balance: 0, balanceMicros: 0, portfolioValue: 0, updatedAt: at }; },
      async submitOrder() { exchangeMutations++; throw new Error("Paper must never submit to the exchange"); },
      async cancelOrder() { exchangeMutations++; throw new Error("Paper must never cancel on the exchange"); },
    };
    const engine = new Engine(store, { now: () => at, clientFactory: () => client });
    try {
      assert.equal(engine.state.intents[0]!.status, "done", "A saved paper intent has no uncertain external side effect");
      await engine.tick();
      assert.equal(engine.state.holdings[0]!.quantity, 10);
      assert.equal(engine.state.intents.filter(order => order.status === "resting").length, 3);
      assert.equal(engine.state.paused, true);
      assert.equal(exchangeMutations, 0);
    } finally { await engine.stop(); }
  }
});

test("restart recovery accepts a GTC that filled after its zero-fill submission acknowledgement", () => {
  const p = holding("live", 0);
  const buy = intent({ id: "buy", mode: "live", action: "buy", quantity: 10, price: 100,
    status: "done", timeInForce: "immediate_or_cancel", purpose: "entry", stageId: undefined,
    acknowledgedFilled: 10, appliedQuantityHundredths: 1000, appliedCostMicros: 100_000, appliedFeeMicros: 10_000,
    fillIds: ["buy-fill"], fillRecords: { "buy-fill": { quantityHundredths: 1000, costMicros: 100_000, feeMicros: 10_000, createdAt: at - 1000, appliedSequence: 1 } } });
  const sell = intent({ id: "sell", mode: "live", status: "resting", acknowledgedFilled: 0,
    appliedQuantityHundredths: 100, appliedCostMicros: 20_000, appliedFeeMicros: 1000, remainingQuantity: 1.5,
    fillIds: ["later-fill"], fillRecords: { "later-fill": { quantityHundredths: 100, costMicros: 20_000, feeMicros: 1000, createdAt: at, appliedSequence: 2 } } });
  assert.equal(restoreHoldingFromFills(p, [buy, sell], 9), true);
  assert.equal(p.quantity, 9);
  assert.equal(p.costMicros, 90_000);
  assert.equal(p.entryFeesMicros, 9_000);
  assert.equal(p.initialQuantityHundredths, 1000);
  const original = structuredClone(p);
  sell.acknowledgedFilled = 2;
  assert.equal(restoreHoldingFromFills(p, [buy, sell], 9), false, "An acknowledgement above retrieved fill totals still blocks recovery");
  assert.deepEqual(p, original);
});

test("a fill racing the order snapshot does not cancel a healthy resting GTC", async () => {
  const store = new Store("", true), state = freshState();
  state.mode = "live";
  state.holdings = [holding("live")];
  state.intents = [intent({ mode: "live", orderId: "remote-order", status: "resting", acknowledgedFilled: 0 })];
  store.save(state);
  let snapshots = 0, cancellations = 0;
  const client = {
    async getOrder() {
      snapshots++;
      const fills = snapshots === 1 ? 0 : 1;
      return { id: "remote-order", clientOrderId: "audit-order", ticker: game.marketTicker,
        action: "sell", status: "resting", price: 200, filledQuantity: fills,
        remainingQuantity: 2.5 - fills, initialQuantity: 2.5,
        fillCostMicros: fills * 20_000, feeMicros: fills * 1000, updatedAt: at };
    },
    async getFills() { return [{ id: "racing-fill", orderId: "remote-order", ticker: game.marketTicker,
      action: "sell", quantity: 1, quantityHundredths: 100, price: 200,
      costMicros: 20_000, feeMicros: 1000, createdAt: at }]; },
    async cancelOrder() { cancellations++; return { orderId: "remote-order", reducedBy: 1.5, processedAt: at }; },
  } as unknown as ReturnType<NonNullable<EngineOptions["clientFactory"]>>;
  const engine = new Engine(store, { now: () => at, clientFactory: () => client, offline: true });
  const reconciler = engine as unknown as { resolveIntent(order: Intent): Promise<void> };
  try {
    const saved = engine.state.intents[0]!;
    await reconciler.resolveIntent(saved);
    assert.equal(cancellations, 0, "An old GET order snapshot cannot authorize cancelling a GTC");
    assert.equal(saved.status, "uncertain");
    assert.equal(engine.state.holdings[0]!.quantity, 9);
    await reconciler.resolveIntent(saved);
    assert.equal(cancellations, 0);
    assert.equal(saved.status, "resting");
    assert.equal(saved.remainingQuantity, 1.5);
    assert.equal(engine.state.holdings[0]!.quantity, 9, "A repeated fill ID must not sell the same contract twice");
    assert.equal(engine.state.realized.length, 1);
  } finally { await engine.stop(); }
});

test("an unchanged ladder reconciles once instead of repeatedly polling the full account for each stage", async () => {
  const state = freshState(), p = holding("practice");
  state.holdings = [p];
  let reconciliations = 0, placements = 0, cancellations = 0;
  const manager = new OrderManager({ state, now: () => at, save() {}, matchPaper() {},
    async reconcile() { reconciliations++; return true; },
    async cancel(order) { cancellations++; order.status = "done"; },
    async place(position, market, sell) {
      placements++;
      state.intents.push(intent({ id: `placed-${placements}`, status: "resting", orderId: `placed-${placements}`,
        quantity: sell.quantity, price: sell.price, stageId: sell.stageId, purpose: sell.purpose,
        holdingId: position.id, game: market, remainingQuantity: sell.quantity }));
    },
  });
  const book = { bids: [], asks: [{ price: 100, quantity: .01 }], observedAt: at, valid: true };
  await manager.manage(p, game, book);
  assert.equal(placements, 3);
  const initialReads = reconciliations;
  await manager.manage(p, game, book);
  assert.equal(placements, 3);
  assert.equal(cancellations, 0);
  assert.equal(reconciliations - initialReads, 1,
    "Unchanged orders need one fresh reconciliation; additional account reads are reserved for mutations");
});
