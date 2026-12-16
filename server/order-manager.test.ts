import test from "node:test";
import assert from "node:assert/strict";
import { OrderManager, type ManagedSell, type OrderManagerPorts } from "./order-manager.ts";
import { freshState, type Holding, type Intent } from "./store.ts";
import { parseStrategyConfig, type StrategyConfig } from "./strategy-config.ts";
import { quantityHundredths } from "./strategy.ts";
import type { KalshiGame, OrderBook } from "./kalshi.ts";

const NOW = 1_800_000_000_000;
function fixture(changes: Partial<StrategyConfig> = {}, quantity = 10) {
  const cfg = parseStrategyConfig(changes), state = freshState();
  state.strategy = cfg;
  const time = { now: NOW };
  const game: KalshiGame = {
    id: "game", eventTicker: "KXNCAAFGAME-GAME", marketTicker: "KXNCAAFGAME-GAME-TEAM",
    title: "Underdog at Favorite", team: "Underdog", kickoffAt: NOW - 60_000, milestoneId: "milestone",
    clock: { status: "in_progress", period: 1, secondsRemaining: 850, observedAt: NOW, reliable: true, sourceUpdatedAt: NOW },
    marketOpen: true, priceRanges: [{ start: 0, end: 10_000, step: 100 }],
    fee: { known: true, type: "quadratic", multiplier: 1, observedAt: NOW },
    indicativeAsk: 100, indicativeBid: null, result: "", rules: "Winner", url: "https://kalshi.com",
  };
  const holding: Holding = {
    id: "holding", mode: "practice", gameId: game.id, ticker: game.marketTicker,
    title: game.title, team: game.team, quantity, costMicros: quantityHundredths(quantity) * 100,
    entryFeesMicros: 0, initialAveragePrice: 100, initialCostMicros: quantityHundredths(quantity) * 100,
    initialQuantityHundredths: quantityHundredths(quantity), openedAt: NOW - 1000, forceClose: false, strategy: cfg, game,
  };
  state.holdings = [holding];
  const placed: ManagedSell[] = [], canceled: string[] = [], events: string[] = [];
  let serial = 0;
  const active = () => state.intents.filter(i => i.status !== "done");
  const reserved = () => active().reduce((sum, i) => sum + quantityHundredths(i.quantity) - (i.appliedQuantityHundredths ?? 0), 0);
  const ports: OrderManagerPorts = {
    state, now: () => time.now, save() {},
    async reconcile() { events.push("reconcile"); return true; },
    async cancel(intent) { events.push("cancel"); canceled.push(intent.id); intent.status = "done"; intent.remainingQuantity = 0; },
    async place(p, g, sell) {
      assert.equal(events.at(-1), "reconcile", "every placement needs a fresh reconciliation");
      assert.ok(reserved() + quantityHundredths(sell.quantity) <= quantityHundredths(p.quantity), "sell reservations cannot exceed held contracts");
      events.push("place"); placed.push(sell);
      const intent: Intent = {
        id: `intent-${++serial}`, mode: p.mode, ticker: p.ticker, gameId: p.gameId, holdingId: p.id,
        action: "sell", quantity: sell.quantity, price: sell.price, reserved: 0, createdAt: time.now,
        status: "resting", timeInForce: "good_till_canceled", purpose: sell.purpose, stageId: sell.stageId,
        orderId: `order-${serial}`, reason: sell.reason, fillIds: [], remainingQuantity: sell.quantity, game: g,
      };
      state.intents.push(intent);
    },
    matchPaper() {},
  };
  const manager = new OrderManager(ports);
  const book = (bid: number | null = null): OrderBook => ({ asks: [{ price: 100, quantity: 0.01 }],
    bids: bid === null ? [] : [{ price: bid, quantity: 0.01 }], observedAt: time.now, valid: true });
  const advance = (seconds = 60) => { time.now += seconds * 1000; game.clock.observedAt = time.now; game.clock.sourceUpdatedAt = time.now; };
  return { cfg, state, game, holding, time, placed, canceled, events, ports, manager, book, active, reserved, advance };
}

test("370 actual contracts generate 314.5 resting contracts plus a 55.5 runner, never the requested 1000", async () => {
  const f = fixture({}, 370);
  f.state.intents.push({ id: "entry", mode: "practice", ticker: f.holding.ticker, gameId: f.game.id, holdingId: f.holding.id,
    action: "buy", quantity: 1000, price: 100, reserved: 0, status: "done", createdAt: NOW - 1000, reason: "entry",
    fillIds: ["partial"], appliedQuantityHundredths: 37_000, game: f.game });
  await f.manager.manage(f.holding, f.game, f.book());
  assert.deepEqual(f.placed.map(order => order.quantity), [92.5, 129.5, 92.5]);
  assert.equal(f.reserved(), 31_450);
  await f.manager.manage(f.holding, f.game, f.book());
  assert.equal(f.placed.length, 3, "another pass must not duplicate resting exits");
});

test("a tiny .01-contract position has exactly one allocated resting order", async () => {
  const f = fixture({}, 0.01);
  await f.manager.manage(f.holding, f.game, f.book());
  assert.deepEqual(f.placed.map(order => [order.stageId, order.quantity]), [["level-2", 0.01]]);
  assert.equal(f.reserved(), 1);
});

test("failed position/order/fill reconciliation blocks every placement and cancellation", async () => {
  const f = fixture();
  f.ports.reconcile = async () => false;
  await f.manager.manage(f.holding, f.game, f.book(1000));
  assert.equal(f.placed.length, 0);
  assert.equal(f.canceled.length, 0);
});

test("a partial exit reserves only the unfilled contracts on subsequent passes", async () => {
  const f = fixture();
  await f.manager.manage(f.holding, f.game, f.book());
  const first = f.active()[0]!;
  first.appliedQuantityHundredths = 100;
  first.remainingQuantity = 1.5;
  f.holding.quantity = 9;
  await f.manager.manage(f.holding, f.game, f.book());
  assert.equal(f.placed.length, 3);
  assert.equal(f.reserved(), 750);
  assert.equal(first.remainingQuantity, 1.5);
});

test("recovered resting exits are reused without new order IDs or duplicate allocation", async () => {
  const f = fixture();
  await f.manager.manage(f.holding, f.game, f.book());
  const ids = f.active().map(order => order.id);
  const recovered = new OrderManager(f.ports);
  await recovered.manage(f.holding, f.game, f.book(1000));
  assert.deepEqual(f.active().map(order => order.id), ids);
  assert.equal(f.placed.length, 3);
});

test("ordinary repricing waits, moves targets upward, and does not lower them on later ticks", async () => {
  const f = fixture({ repricing_enabled: true });
  await f.manager.manage(f.holding, f.game, f.book());
  f.advance(14);
  await f.manager.manage(f.holding, f.game, f.book(1000));
  assert.equal(f.canceled.length, 0);
  f.advance(16);
  await f.manager.manage(f.holding, f.game, f.book(1000));
  assert.equal(f.canceled.length, 3);
  const prices = f.active().map(order => order.price);
  assert.ok(prices.every(price => price === 800));
  f.advance();
  await f.manager.manage(f.holding, f.game, f.book(500));
  assert.equal(f.canceled.length, 3, "ordinary repricing must not chase a price down");
  assert.deepEqual(f.active().map(order => order.price), prices);
});

test("a fill racing cancellation reduces that stage's replacement quantity", async () => {
  const f = fixture({ repricing_enabled: true });
  await f.manager.manage(f.holding, f.game, f.book());
  const first = f.active()[0]!, normalCancel = f.ports.cancel;
  f.ports.cancel = async intent => {
    if (intent.id === first.id) {
      intent.appliedQuantityHundredths = 100;
      f.holding.quantity = 9;
    }
    await normalCancel(intent);
  };
  f.advance();
  await f.manager.manage(f.holding, f.game, f.book(1000));
  const replacement = f.active().find(intent => intent.stageId === "level-1")!;
  assert.equal(replacement.quantity, 1.5);
  assert.equal(replacement.quantity * 100 + first.appliedQuantityHundredths!, 250);
  assert.ok(f.reserved() <= quantityHundredths(f.holding.quantity));
});

test("a cancellation acknowledgement that has not reconciled never frees sell capacity", async () => {
  const f = fixture({ repricing_enabled: true });
  await f.manager.manage(f.holding, f.game, f.book());
  f.ports.cancel = async intent => { intent.cancelRequestedAt = f.time.now; intent.status = "uncertain"; };
  f.advance();
  await f.manager.manage(f.holding, f.game, f.book(1000));
  assert.equal(f.placed.length, 3);
  assert.equal(f.reserved(), 850);
});

test("halftime cancels open targets before a bounded resting remainder, including no-bid markets", async () => {
  const f = fixture();
  await f.manager.manage(f.holding, f.game, f.book());
  f.advance();
  f.game.clock.status = "halftime";
  f.game.clock.period = 2;
  f.game.clock.secondsRemaining = 0;
  await f.manager.manage(f.holding, f.game, f.book());
  assert.equal(f.canceled.length, 3);
  assert.equal(f.active().length, 1);
  assert.equal(f.active()[0]!.purpose, "halftime");
  assert.equal(f.active()[0]!.quantity, 10);
  assert.equal(f.active()[0]!.price, 100);
  assert.equal(f.holding.quantity, 10);
  f.advance();
  await f.manager.manage(f.holding, f.game, f.book());
  assert.equal(f.placed.length, 4, "an unfilled bounded exit stays resting instead of duplicating");
});

test("halftime racing target fill exits only the reconciled remainder", async () => {
  const f = fixture();
  await f.manager.manage(f.holding, f.game, f.book());
  const first = f.active()[0]!, normalCancel = f.ports.cancel;
  f.ports.cancel = async intent => {
    if (intent.id === first.id) { intent.appliedQuantityHundredths = 250; f.holding.quantity = 7.5; }
    await normalCancel(intent);
  };
  f.advance(); f.game.clock.status = "halftime";
  await f.manager.manage(f.holding, f.game, f.book());
  assert.equal(f.active()[0]!.quantity, 7.5);
});

test("hold-through-game runner is reserved at halftime and manual close can release it", async () => {
  const f = fixture({ runner_exit_mode: "hold_through_game" });
  await f.manager.manage(f.holding, f.game, f.book());
  f.advance(); f.game.clock.status = "halftime";
  await f.manager.manage(f.holding, f.game, f.book());
  assert.equal(f.active()[0]!.quantity, 8.5);
  f.advance(); f.holding.forceClose = true;
  await f.manager.manage(f.holding, f.game, f.book());
  assert.equal(f.active()[0]!.purpose, "manual");
  assert.equal(f.active()[0]!.quantity, 10);
});

test("halftime leave-open and disabled exit are explicit configuration choices", async () => {
  for (const enabled of [true, false]) {
    const f = fixture({ halftime_exit_enabled: enabled, halftime_exit_mode: "leave_open" });
    await f.manager.manage(f.holding, f.game, f.book());
    f.advance(); f.game.clock.status = "halftime";
    await f.manager.manage(f.holding, f.game, f.book());
    assert.equal(f.holding.quantity, 10);
    assert.equal(f.active().length, enabled ? 0 : 3);
    assert.equal(f.canceled.length, enabled ? 3 : 0);
  }
});

test("runner-only trailing does not lower or cancel unrelated profit stages", async () => {
  const f = fixture({ runner_exit_mode: "trailing", repricing_enabled: true });
  await f.manager.manage(f.holding, f.game, f.book());
  f.advance(30);
  await f.manager.manage(f.holding, f.game, f.book(1000));
  const targetIds = f.active().map(order => order.id);
  assert.ok(f.active().every(order => order.price === 800));
  f.advance(30);
  await f.manager.manage(f.holding, f.game, f.book(500));
  assert.equal(f.canceled.length, 3, "only the original upward replacements should have canceled targets");
  assert.deepEqual(f.active().filter(order => order.purpose === "target").map(order => order.id), targetIds);
  const runner = f.active().find(order => order.purpose === "runner")!;
  assert.equal(runner.quantity, 1.5);
  assert.equal(runner.price, 100);
  assert.equal(f.holding.exitManagement!.runnerTriggered, true);
  assert.equal(f.holding.exitManagement!.trailingTriggered, undefined);
  f.advance();
  await f.manager.manage(f.holding, f.game, f.book());
  assert.equal(f.placed.length, 7, "a missing bid does not abandon or duplicate the triggered runner order");
});

test("halftime modes choose best bid, depth-aware limit, or the configured aggressive floor", async () => {
  const expected = { best_bid: 500, marketable_limit: 200, aggressive_limit: 100 } as const;
  for (const mode of ["best_bid", "marketable_limit", "aggressive_limit"] as const) {
    const f = fixture({ halftime_exit_mode: mode });
    f.game.clock.status = "halftime";
    await f.manager.manage(f.holding, f.game, {
      bids: [{ price: 500, quantity: 2 }, { price: 300, quantity: 3 }, { price: 200, quantity: 10 }],
      asks: [{ price: 600, quantity: 0.01 }], observedAt: f.time.now, valid: true,
    });
    assert.equal(f.active()[0]!.price, expected[mode]);
    assert.equal(f.active()[0]!.quantity, 10);
    assert.equal(f.holding.quantity, 10, "a selected bid does not imply any actual execution");
  }
});

test("a traditional price stop is disabled by default and opt-in stop cancels targets first", async () => {
  for (const enabled of [false, true]) {
    const f = fixture({ stop_loss_enabled: enabled });
    f.holding.initialAveragePrice = 800;
    f.holding.initialCostMicros = 800_000;
    f.holding.costMicros = 800_000;
    await f.manager.manage(f.holding, f.game, f.book());
    f.advance();
    await f.manager.manage(f.holding, f.game, f.book(400));
    assert.equal(f.holding.quantity, 10);
    assert.equal(f.canceled.length, enabled ? 3 : 0);
    assert.equal(f.active().length, enabled ? 1 : 3);
    if (enabled) assert.equal(f.active()[0]!.purpose, "stop_loss");
  }
});
