import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, type EngineOptions } from "./engine.ts";
import {
  Store,
  freshState,
  type Holding,
  type Intent,
  type PersistentState,
} from "./store.ts";
import {
  KalshiApiError,
  type KalshiGame,
  type OrderBook,
  type KalshiFill,
  type KalshiOrder,
  type KalshiPosition,
  type KalshiSettlement,
  type SubmitOrderInput,
  type SubmitOrderResult,
} from "./kalshi.ts";
import type { PriceStream } from "./stream.ts";

const NOW = Date.parse("2026-09-12T19:00:00Z");
const makeGame = (id = "1", changes: Partial<KalshiGame> = {}): KalshiGame => ({
  id: `game-${id}`,
  eventTicker: `KXNCAAFGAME-${id}`,
  marketTicker: `KXNCAAFGAME-${id}-TEAM`,
  title: `Team ${id} at Favorite`,
  team: `Team ${id}`,
  kickoffAt: NOW + 30 * 60_000,
  milestoneId: `milestone-${id}`,
  clock: {
    status: "pregame",
    period: 0,
    secondsRemaining: null,
    observedAt: NOW,
    reliable: true,
    sourceUpdatedAt: NOW,
  },
  marketOpen: true,
  priceRanges: [{ start: 0, end: 10_000, step: 1 }],
  fee: { known: true, type: "quadratic", multiplier: 1, observedAt: NOW },
  indicativeAsk: 900,
  indicativeBid: 700,
  result: "",
  rules: "Team wins the football game",
  url: "https://kalshi.com",
  ...changes,
});
const makeBook = (now = NOW): OrderBook => ({
  bids: [{ price: 700, quantity: 1000 }],
  asks: [{ price: 900, quantity: 1000 }],
  observedAt: now,
  valid: true,
});
const makeHolding = (
  g = makeGame(),
  changes: Partial<Holding> = {},
): Holding => ({
  id: "holding-1",
  mode: "practice",
  gameId: g.id,
  ticker: g.marketTicker,
  title: g.title,
  team: g.team,
  quantity: 1,
  costMicros: 80_000,
  entryFeesMicros: 5_000,
  initialAveragePrice: 800,
  initialCostMicros: 80_000,
  initialQuantityHundredths: 100,
  openedAt: NOW - 1000,
  forceClose: false,
  game: g,
  ...changes,
});
const makeIntent = (g = makeGame(), changes: Partial<Intent> = {}): Intent => ({
  id: "fh-test",
  mode: "live",
  ticker: g.marketTicker,
  gameId: g.id,
  holdingId: "holding-1",
  action: "buy",
  quantity: 1,
  price: 900,
  reserved: 1000,
  createdAt: NOW - 1000,
  status: "pending",
  reason: "test",
  fillIds: [],
  game: g,
  ...changes,
});
const fill = (i: Intent, changes: Partial<KalshiFill> = {}): KalshiFill => ({
  id: "fill-1",
  orderId: i.orderId || "order-1",
  ticker: i.ticker,
  action: i.action,
  quantity: 0.25,
  quantityHundredths: 25,
  price: 900,
  costMicros: 22_500,
  feeMicros: 1500,
  createdAt: NOW,
  ...changes,
});
const order = (i: Intent, changes: Partial<KalshiOrder> = {}): KalshiOrder => ({
  id: i.orderId || "order-1",
  clientOrderId: i.id,
  ticker: i.ticker,
  action: i.action,
  status: "canceled",
  price: i.price,
  filledQuantity: 0,
  remainingQuantity: 0,
  initialQuantity: i.quantity,
  fillCostMicros: 0,
  feeMicros: 0,
  updatedAt: NOW,
  ...changes,
});
type Client = ReturnType<NonNullable<EngineOptions["clientFactory"]>>;
class MockKalshi implements Client {
  games: KalshiGame[] = [makeGame()];
  books = new Map<string, OrderBook>();
  orders: KalshiOrder[] = [];
  fills: KalshiFill[] = [];
  positions: KalshiPosition[] = [];
  settlements: KalshiSettlement[] = [];
  submissions: SubmitOrderInput[] = [];
  cancellations: string[] = [];
  calls: string[] = [];
  cash = 250_000;
  discoveryError = false;
  gameError = false;
  bookError = false;
  submit?: (input: SubmitOrderInput) => Promise<SubmitOrderResult>;
  afterBook?: () => void;
  orderError?: Error;
  constructor(readonly time: { now: number }) {}
  async discoverCollegeFootball() {
    this.calls.push("discovery");
    if (this.discoveryError) throw new Error("Discovery failed");
    return { games: this.games, observedAt: this.time.now, warnings: [] };
  }
  async getGame(ticker: string) {
    this.calls.push(`game:${ticker}`);
    if (this.gameError) throw new Error("Clock failed");
    const g = this.games.find((g) => g.marketTicker === ticker);
    if (!g) throw new Error("Missing game");
    return g;
  }
  async getOrderbook(ticker: string) {
    this.calls.push(`book:${ticker}`);
    if (this.bookError) throw new Error("Book failed");
    const book = this.books.get(ticker) || makeBook(this.time.now);
    this.afterBook?.();
    return book;
  }
  async getOrders(
    params: {
      ticker?: string;
      minTs?: number;
      status?: "resting" | "canceled" | "executed";
    } = {},
  ) {
    return this.orders.filter(
      (o) =>
        (!params.ticker || o.ticker === params.ticker) &&
        (!params.status || o.status === params.status),
    );
  }
  async getOrder(id: string) {
    if (this.orderError) throw this.orderError;
    const o = this.orders.find((o) => o.id === id);
    if (!o) throw new KalshiApiError("Missing order", 404);
    return o;
  }
  async getFills(
    params: { ticker?: string; orderId?: string; minTs?: number } = {},
  ) {
    return this.fills.filter(
      (f) =>
        (!params.ticker || f.ticker === params.ticker) &&
        (!params.orderId || f.orderId === params.orderId),
    );
  }
  async getPositions() {
    return this.positions;
  }
  async getBalance() {
    return {
      balance: this.cash,
      balanceMicros: this.cash * 100,
      portfolioValue: 0,
      updatedAt: this.time.now,
    };
  }
  async getExchangeStatus() {
    return { exchangeActive: true, tradingActive: true };
  }
  async getSettlements() {
    return this.settlements;
  }
  async submitOrder(input: SubmitOrderInput) {
    this.calls.push(`submit:${input.ticker}`);
    this.submissions.push(input);
    if (this.submit) return this.submit(input);
    const i = makeIntent(
      this.games.find((g) => g.marketTicker === input.ticker),
      {
        id: input.clientOrderId,
        quantity: input.quantity,
        price: input.price,
        action: input.action,
        ticker: input.ticker,
      },
    );
    const o = order(i, { id: `order-${this.submissions.length}` });
    this.orders.push(o);
    return {
      orderId: o.id,
      clientOrderId: input.clientOrderId,
      filledQuantity: 0,
      remainingQuantity: 0,
      processedAt: this.time.now,
      averageFillPrice: null,
      averageFeePaid: null,
    };
  }
  async cancelOrder(id: string) {
    this.cancellations.push(id);
    return { orderId: id, reducedBy: 0, processedAt: this.time.now };
  }
}
function fixture(
  t: TestContext,
  options: {
    live?: boolean;
    state?: PersistentState;
    games?: KalshiGame[];
    stream?: MockStream;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "scout-engine-test-"));
  const store = new Store(dir, true);
  const time = { now: NOW };
  const mock = new MockKalshi(time);
  if (options.games) mock.games = options.games;
  const state = options.state || freshState();
  state.settings.timezone = "UTC";
  if (options.live) state.mode = "live";
  store.save(state);
  if (options.live)
    writeFileSync(
      join(dir, "connection.json"),
      JSON.stringify({
        keyId: "test-key",
        privateKeyPath: join(dir, "unused.pem"),
      }),
    );
  const liveFlags: boolean[] = [];
  const engineOptions: EngineOptions = {
    now: () => time.now,
    clientFactory: (_credentials, live) => {
      liveFlags.push(live);
      return mock;
    },
    ...(options.stream ? { priceStreamFactory: (_c: unknown, onBook: (ticker: string) => void) => {
      options.stream!.onBook = onBook;
      return options.stream!;
    } } : {}),
  };
  const engine = new Engine(store, engineOptions);
  engine.state.paused = false;
  t.after(async () => {
    await engine.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { engine, store, mock, time, engineOptions, liveFlags };
}

class MockStream implements PriceStream {
  books = new Map<string, OrderBook>();
  markets: string[] = [];
  onBook?: (ticker: string) => void;
  connected = true;
  setMarkets(tickers: string[]) { this.markets = tickers; }
  getBook(ticker: string) { return this.connected ? this.books.get(ticker) ?? null : null; }
  getStatus() { return {
    state: this.connected ? "live" as const : "reconnecting" as const,
    message: this.connected ? "Streaming prices" : "Using ordinary price checks while reconnecting.",
    subscribedMarkets: this.markets.length, readyMarkets: this.connected ? this.books.size : 0,
    lastMessageAt: NOW, reconnects: 0,
  }; }
  emit(ticker: string, book: OrderBook) { this.books.set(ticker, book); this.onBook?.(ticker); }
  stop() { this.connected = false; }
}

test("practice mode uses real-looking data but never calls submit or cancel", async (t) => {
  const { engine, mock, liveFlags } = fixture(t);
  await engine.tick();
  assert.equal(mock.submissions.length, 0);
  assert.equal(mock.cancellations.length, 0);
  assert.deepEqual(liveFlags, [false, false]);
  assert.equal(engine.state.holdings.length, 1);
  assert.equal(engine.state.holdings[0]!.quantity, 50);
  assert.equal(engine.state.intents[0]!.status, "done");
  assert.equal(engine.state.intents[0]!.reserved, 0);
  assert.equal(
    engine.state.holdings[0]!.costMicros +
      engine.state.holdings[0]!.entryFeesMicros,
    5_000_000,
  );
});

test("streaming prices trigger a paused holding's exit before the next polling scan", async (t) => {
  const stream = new MockStream(), state = freshState(), g = makeGame();
  state.holdings = [makeHolding(g, { quantity: 2, costMicros: 160_000, entryFeesMicros: 10_000, initialCostMicros: 160_000, initialQuantityHundredths: 200 })];
  const { engine, mock } = fixture(t, { state, stream });
  engine.requestPause();
  await engine.exclusive(() => engine.tick());
  const scans = mock.calls.length;
  stream.emit(g.marketTicker, { ...makeBook(), bids: [{ price: 1600, quantity: 0.5 }], asks: [{ price: 1800, quantity: 20 }] });
  await new Promise(resolve => setTimeout(resolve, 125));
  await engine.exclusive(() => {});
  assert.equal(engine.state.holdings[0]!.quantity, 1.5);
  assert.equal(mock.calls.length, scans, "price event must not start another full discovery or clock scan");
  assert.equal(mock.submissions.length, 0);
  assert.equal(engine.snapshot().performance.partialExitPositions, 1);
  assert.equal(engine.snapshot().performance.liquidation.unpricedQuantity, 1.5);
  stream.emit(g.marketTicker, { ...makeBook(), bids: [{ price: 1600, quantity: 0.5 }], asks: [{ price: 1900, quantity: 30 }] });
  await new Promise(resolve => setTimeout(resolve, 125));
  await engine.exclusive(() => {});
  assert.equal(engine.state.holdings[0]!.quantity, 1.5, "another update must not reuse consumed practice buyers");
  stream.emit(g.marketTicker, { ...makeBook(), bids: [{ price: 1600, quantity: 2 }], asks: [{ price: 1900, quantity: 30 }] });
  await new Promise(resolve => setTimeout(resolve, 125));
  await engine.exclusive(() => {});
  assert.equal(engine.state.holdings[0]!.quantity, 0);
});

test("a stream that loses coherence cannot sell from its cached price; REST recovers", async (t) => {
  const stream = new MockStream(), g = makeGame(), state = freshState();
  state.holdings = [makeHolding(g)];
  const { engine, mock } = fixture(t, { state, stream });
  engine.requestPause();
  await engine.exclusive(() => engine.tick());
  stream.emit(g.marketTicker, { ...makeBook(), bids: [{ price: 1600, quantity: 10 }], asks: [{ price: 1800, quantity: 10 }] });
  stream.connected = false;
  await new Promise(resolve => setTimeout(resolve, 125));
  await engine.exclusive(() => {});
  assert.equal(engine.state.holdings[0]!.quantity, 1);
  assert.equal(engine.snapshot().health.feed.state, "reconnecting");
  mock.books.set(g.marketTicker, { ...makeBook(), bids: [{ price: 1600, quantity: 10 }], asks: [{ price: 1800, quantity: 10 }] });
  await engine.exclusive(() => engine.tick());
  assert.equal(engine.state.holdings[0]!.quantity, 0);
});

test("slow game discovery does not hold the engine lock while a streamed exit arrives", async (t) => {
  const stream = new MockStream(), g = makeGame(), state = freshState();
  state.holdings = [makeHolding(g)];
  const { engine, mock } = fixture(t, { state, stream });
  engine.requestPause();
  let release!: () => void;
  mock.discoverCollegeFootball = () => new Promise(resolve => {
    release = () => resolve({ games: [g], observedAt: NOW, warnings: [] });
  });
  try {
    await engine.exclusive(() => engine.tick());
    stream.emit(g.marketTicker, { ...makeBook(), bids: [{ price: 1600, quantity: 10 }], asks: [{ price: 1800, quantity: 10 }] });
    await new Promise(resolve => setTimeout(resolve, 125));
    await engine.exclusive(() => {});
    assert.equal(engine.state.holdings[0]!.quantity, 0);
  } finally { release(); }
});

test("streamed live orders retain a short dispatch deadline and a connection recheck", async (t) => {
  const stream = new MockStream(), g = makeGame(), state = freshState();
  state.mode = "live";
  state.holdings = [makeHolding(g, { mode: "live" })];
  const { engine, mock } = fixture(t, { state, stream, live: true });
  mock.positions = [{ ticker: g.marketTicker, quantity: 1, quantityHundredths: 100, updatedAt: NOW }];
  stream.books.set(g.marketTicker, { ...makeBook(), bids: [{ price: 1600, quantity: 10 }], asks: [{ price: 1800, quantity: 10 }] });
  engine.requestPause();
  mock.submit = async input => {
    assert.equal(input.validUntil, NOW + 2000);
    assert.equal(input.validateBeforeSubmit?.(), true);
    stream.connected = false;
    assert.equal(input.validateBeforeSubmit?.(), false);
    throw new KalshiApiError("Price stream invalidated before dispatch", 400);
  };
  await engine.exclusive(() => engine.tick());
  assert.equal(mock.submissions.length, 1);
  assert.equal(engine.state.holdings[0]!.quantity, 1);
  assert.equal(engine.state.intents[0]!.status, "done");
});

test("cash balance is enforced and at most one live order uses an account snapshot", async (t) => {
  const a = fixture(t, { live: true, games: [makeGame("1"), makeGame("2")] });
  a.mock.cash = 49_999;
  await a.engine.tick();
  assert.equal(a.mock.submissions.length, 0);
  a.mock.cash = 50_000;
  await a.engine.tick();
  assert.equal(a.mock.submissions.length, 1);
  assert.equal(
    a.engine.state.intents.filter((i) => i.action === "buy").length,
    1,
  );
});

test("pause request takes effect across an outstanding market fetch before purchases", async (t) => {
  const { engine, mock } = fixture(t, { live: true });
  mock.afterBook = () => engine.requestPause();
  await engine.tick();
  assert.equal(engine.state.paused, true);
  assert.equal(mock.submissions.length, 0);
});

test("holdings refresh and exit even when discovery fails", async (t) => {
  const g = makeGame();
  const state = freshState();
  state.holdings = [makeHolding(g, { forceClose: true })];
  const { engine, mock } = fixture(t, { state });
  mock.discoveryError = true;
  await engine.tick();
  assert.equal(engine.state.holdings[0]!.quantity, 0);
  assert.equal(engine.state.intents[0]!.action, "sell");
  assert.equal(mock.submissions.length, 0);
  assert.match(engine.snapshot().health.error!, /discovery is unavailable/i);
});

test("clock failure can exit on a fresh book, while a missing book never invents fills", async (t) => {
  const state = freshState();
  state.holdings = [makeHolding()];
  const a = fixture(t, { state });
  a.mock.gameError = true;
  await a.engine.tick();
  assert.equal(a.engine.state.holdings[0]!.quantity, 0);
  const state2 = freshState();
  state2.holdings = [makeHolding(undefined, { forceClose: true })];
  const b = fixture(t, { state: state2 });
  b.mock.bookError = true;
  await b.engine.tick();
  assert.equal(b.engine.state.holdings[0]!.quantity, 1);
  assert.equal(b.engine.state.intents.length, 0);
});

test("recovered practice intents retain committed fills and cannot replay purchases", async (t) => {
  const state = freshState();
  state.holdings = [
    makeHolding(undefined, {
      quantity: 0.25,
      costMicros: 20_000,
      entryFeesMicros: 1_000,
      initialCostMicros: 20_000,
      initialQuantityHundredths: 25,
    }),
  ];
  state.intents = [
    makeIntent(undefined, {
      mode: "practice",
      quantity: 50,
      status: "pending",
      reserved: 50_000,
      fillIds: ["existing"],
    }),
  ];
  state.entered = ["practice:game-1"];
  const { engine, mock } = fixture(t, { state });
  assert.equal(engine.state.intents[0]!.status, "done");
  assert.equal(engine.state.intents[0]!.reserved, 0);
  await engine.tick();
  assert.equal(engine.state.holdings[0]!.quantity, 0.25);
  assert.equal(engine.state.intents.length, 1);
  assert.equal(mock.submissions.length, 0);
});

test("ambiguous submission survives restart with its reservation and no duplicate POST", async (t) => {
  const { engine, mock, store, engineOptions } = fixture(t, { live: true });
  mock.submit = async () => {
    throw new KalshiApiError("Connection lost", null, true);
  };
  await engine.tick();
  const saved = engine.state.intents[0]!;
  assert.equal(saved.status, "uncertain");
  assert.equal(saved.reserved, 50_000);
  const restarted = new Engine(store, engineOptions);
  await restarted.tick();
  assert.equal(restarted.state.paused, true);
  assert.equal(restarted.state.intents[0]!.reserved, 50_000);
  assert.equal(mock.submissions.length, 1);
});

test("a GET failure after acknowledged POST cannot release the buy reservation", async (t) => {
  const { engine, mock } = fixture(t, { live: true });
  mock.orderError = new KalshiApiError("Order detail not visible yet", 404);
  await engine.tick();
  assert.equal(mock.submissions.length, 1);
  assert.equal(engine.state.intents[0]!.status, "uncertain");
  assert.equal(engine.state.intents[0]!.reserved, 50_000);
});

test("POST filled acknowledgement prevents stale zero GET responses releasing reservations", async (t) => {
  const { engine, mock } = fixture(t, { live: true });
  mock.submit = async (input) => {
    const i = makeIntent(undefined, {
      id: input.clientOrderId,
      quantity: input.quantity,
      price: input.price,
    });
    mock.orders = [order(i)];
    return {
      orderId: "order-1",
      clientOrderId: input.clientOrderId,
      filledQuantity: 0.25,
      remainingQuantity: 0,
      processedAt: NOW,
      averageFillPrice: "0.0900",
      averageFeePaid: null,
    };
  };
  await engine.tick();
  const i = engine.state.intents[0]!;
  assert.equal(i.acknowledgedFilled, 0.25);
  assert.equal(i.status, "uncertain");
  assert.equal(i.reserved, 50_000);
  const f = fill(i);
  mock.fills = [f];
  mock.orders = [
    order(i, {
      filledQuantity: 0.25,
      fillCostMicros: f.costMicros,
      feeMicros: f.feeMicros,
    }),
  ];
  mock.positions = [
    {
      ticker: i.ticker,
      quantity: 0.25,
      quantityHundredths: 25,
      updatedAt: NOW,
    },
  ];
  await engine.tick();
  assert.equal(i.status, "done");
  assert.equal(i.reserved, 0);
  assert.equal(engine.state.holdings[0]!.quantity, 0.25);
  assert.equal(mock.submissions.length, 1);
});

test("overlapping fill pages deduplicate; fee confirmation adjusts exact accounting once", async (t) => {
  const state = freshState();
  const i = makeIntent(undefined, {
    orderId: "order-1",
    acknowledgedFilled: 0.25,
  });
  state.intents = [i];
  state.entered = ["live:game-1"];
  const { engine, mock } = fixture(t, { live: true, state });
  const f = fill(i);
  mock.fills = [f, { ...f }];
  mock.orders = [
    order(i, {
      filledQuantity: 0.25,
      fillCostMicros: f.costMicros,
      feeMicros: 1600,
    }),
  ];
  mock.positions = [
    {
      ticker: i.ticker,
      quantity: 0.25,
      quantityHundredths: 25,
      updatedAt: NOW,
    },
  ];
  await engine.tick();
  assert.equal(engine.state.intents[0]!.status, "uncertain");
  assert.equal(engine.state.holdings[0]!.quantity, 0.25);
  assert.equal(engine.state.holdings[0]!.entryFeesMicros, 1500);
  mock.fills = [{ ...f, feeMicros: 1600 }];
  await engine.tick();
  assert.equal(engine.state.intents[0]!.status, "done");
  assert.equal(engine.state.holdings[0]!.entryFeesMicros, 1600);
  await engine.tick();
  assert.equal(engine.state.holdings[0]!.quantity, 0.25);
  assert.equal(engine.state.holdings[0]!.entryFeesMicros, 1600);
});

test("inconsistent order notional totals leave reservations unresolved", async (t) => {
  const state = freshState();
  const i = makeIntent(undefined, { orderId: "order-1" });
  state.intents = [i];
  state.entered = ["live:game-1"];
  const { engine, mock } = fixture(t, { live: true, state });
  const f = fill(i);
  mock.fills = [f];
  mock.orders = [
    order(i, {
      filledQuantity: 0.25,
      fillCostMicros: f.costMicros + 1,
      feeMicros: f.feeMicros,
    }),
  ];
  mock.positions = [
    {
      ticker: i.ticker,
      quantity: 0.25,
      quantityHundredths: 25,
      updatedAt: NOW,
    },
  ];
  await engine.tick();
  assert.equal(engine.state.intents[0]!.status, "uncertain");
  assert.equal(engine.state.intents[0]!.reserved, 1000);
  assert.equal(mock.submissions.length, 0);
});

test("fractional fills and partial exits conserve every cost and fee micro", (t) => {
  const { engine } = fixture(t);
  const buy = makeIntent(undefined, {
    mode: "practice",
    quantity: 1,
    price: 901,
  });
  engine.state.intents.push(buy);
  const first = fill(buy, { price: 901, costMicros: 22_525 });
  const second = fill(buy, {
    id: "fill-2",
    quantity: 0.75,
    quantityHundredths: 75,
    price: 899,
    costMicros: 67_425,
    feeMicros: 4500,
  });
  engine.applyFills(buy, [first, second]);
  engine.applyFills(buy, [first, second]);
  const p = engine.state.holdings[0]!;
  assert.equal(p.quantity, 1);
  assert.equal(p.costMicros, 89_950);
  assert.equal(p.entryFeesMicros, 6000);
  assert.equal(p.initialAveragePrice, 899.5);
  const sell1 = makeIntent(undefined, {
    id: "sell-1",
    mode: "practice",
    action: "sell",
    quantity: 0.25,
    price: 1800,
  });
  engine.state.intents.push(sell1);
  engine.applyFills(sell1, [
    fill(sell1, {
      id: "sell-fill-1",
      price: 1800,
      costMicros: 45_000,
      feeMicros: 2500,
    }),
  ]);
  assert.equal(p.quantity, 0.75);
  assert.equal(p.costMicros, 67_463);
  assert.equal(p.initialCostMicros, 89_950);
  assert.equal(p.initialQuantityHundredths, 100);
  const sell2 = makeIntent(undefined, {
    id: "sell-2",
    mode: "practice",
    action: "sell",
    quantity: 0.75,
    price: 1800,
  });
  engine.state.intents.push(sell2);
  engine.applyFills(sell2, [
    fill(sell2, {
      id: "sell-fill-2",
      quantity: 0.75,
      quantityHundredths: 75,
      price: 1800,
      costMicros: 135_000,
      feeMicros: 7500,
    }),
  ]);
  assert.equal(p.quantity, 0);
  assert.equal(p.costMicros, 0);
  assert.equal(p.entryFeesMicros, 0);
  assert.equal(
    engine.state.realized.reduce((s, r) => s + r.micros, 0),
    74_050,
  );
  assert.throws(() =>
    engine.applyFills(sell2, [
      fill(sell2, {
        id: "oversell",
        quantity: 0.01,
        quantityHundredths: 1,
        price: 1800,
        costMicros: 1800,
        feeMicros: 1,
      }),
    ]),
  );
});

test("tiny residual uses original exact purchase ratio for its profit target", async (t) => {
  const state = freshState();
  state.holdings = [
    makeHolding(undefined, {
      quantity: 0.01,
      costMicros: 901,
      entryFeesMicros: 50,
      initialAveragePrice: 270_100 / 300,
      initialCostMicros: 270_100,
      initialQuantityHundredths: 300,
    }),
  ];
  state.entered = ["practice:game-1"];
  const { engine, mock } = fixture(t, { state });
  mock.books.set(makeGame().marketTicker, {
    ...makeBook(),
    bids: [{ price: 1801, quantity: 0.01 }],
  });
  await engine.tick();
  assert.equal(engine.state.holdings[0]!.quantity, 0);
  assert.equal(engine.state.intents[0]!.action, "sell");
});

test("profit limit must be profitable even if all visible high bids disappear", async (t) => {
  const state = freshState();
  state.holdings = [
    makeHolding(undefined, {
      quantity: 2,
      costMicros: 160_000,
      entryFeesMicros: 150_000,
      initialCostMicros: 160_000,
      initialQuantityHundredths: 200,
    }),
  ];
  state.entered = ["practice:game-1"];
  const { engine, mock } = fixture(t, { state });
  mock.books.set(makeGame().marketTicker, {
    ...makeBook(),
    bids: [
      { price: 3000, quantity: 1 },
      { price: 1600, quantity: 1 },
    ],
  });
  await engine.tick();
  assert.equal(engine.state.holdings[0]!.quantity, 2);
  assert.equal(engine.state.intents.length, 0);
  assert.match(engine.state.holdings[0]!.exitReason!, /sale limit/);
});

test("only confirmed settled markets produce practice settlements, including scalar payouts", async (t) => {
  const g = makeGame("1", { marketOpen: false, result: "yes" });
  const state = freshState();
  state.holdings = [makeHolding(g)];
  state.entered = ["practice:game-1"];
  const { engine, mock } = fixture(t, { state, games: [g] });
  await engine.tick();
  assert.equal(engine.state.holdings[0]!.quantity, 1);
  mock.games = [
    { ...g, result: "scalar", settlementPrice: 5000, settledAt: NOW },
  ];
  await engine.tick();
  assert.equal(engine.state.holdings[0]!.quantity, 0);
  assert.equal(engine.state.realized[0]!.micros, 415_000);
});

test("external positions and resting orders are excluded without modifying them", async (t) => {
  const g = makeGame();
  const { engine, mock } = fixture(t, { live: true });
  mock.positions = [
    {
      ticker: g.marketTicker,
      quantity: 2,
      quantityHundredths: 200,
      updatedAt: NOW,
    },
  ];
  await engine.tick();
  assert.equal(mock.submissions.length, 0);
  mock.positions = [];
  mock.orders = [
    order(makeIntent(), {
      id: "external",
      clientOrderId: "someone-else",
      status: "resting",
    }),
  ];
  await engine.tick();
  assert.equal(mock.submissions.length, 0);
  assert.equal(mock.cancellations.length, 0);
});

test("an external change to a Scout holding pauses its orders", async (t) => {
  const state = freshState();
  state.holdings = [makeHolding(undefined, { mode: "live", forceClose: true })];
  state.entered = ["live:game-1"];
  const { engine, mock } = fixture(t, { live: true, state });
  mock.positions = [
    {
      ticker: makeGame().marketTicker,
      quantity: 2,
      quantityHundredths: 200,
      updatedAt: NOW,
    },
  ];
  await engine.tick();
  assert.equal(mock.submissions.length, 0);
  assert.equal(engine.state.holdings[0]!.quantity, 1);
  assert.equal(
    engine.snapshot().gates.find((g) => g.label === "Orders reconciled")!.ok,
    false,
  );
});

test("prices that become stale during asynchronous refresh cannot produce orders", async (t) => {
  const { engine, mock, time } = fixture(t, { live: true });
  mock.afterBook = () => {
    time.now += 31_000;
  };
  await engine.tick();
  assert.equal(mock.submissions.length, 0);
  assert.match(engine.snapshot().games[0]!.reason, /fresh market prices/);
});

test("holding exits precede candidate requests and large slates rotate bounded groups", async (t) => {
  const held = makeGame("held");
  const state = freshState();
  state.holdings = [makeHolding(held, { mode: "live", forceClose: true })];
  state.entered = ["live:game-held"];
  const games = [
    held,
    ...Array.from({ length: 30 }, (_, i) =>
      makeGame(String(i).padStart(2, "0")),
    ),
  ];
  const { engine, mock } = fixture(t, { live: true, state, games });
  mock.positions = [
    {
      ticker: held.marketTicker,
      quantity: 1,
      quantityHundredths: 100,
      updatedAt: NOW,
    },
  ];
  await engine.tick();
  assert.ok(
    mock.calls.indexOf(`submit:${held.marketTicker}`) <
      mock.calls.indexOf(`game:${games[1]!.marketTicker}`),
  );
  const initial = new Set(mock.calls.filter((c) => c.startsWith("game:")));
  assert.equal(initial.size, 13);
  mock.calls = [];
  await engine.tick();
  const later = new Set(mock.calls.filter((c) => c.startsWith("game:")));
  assert.ok([...later].some((call) => !initial.has(call)));
  assert.ok(later.size <= 13);
});

test("daily loss stop stays latched through a recovery, larger limit, and restart; resets next day", async (t) => {
  const state = freshState();
  state.realized = [{ at: NOW, mode: "practice", micros: -10_000_000 }];
  const { engine, store, engineOptions, mock, time } = fixture(t, { state });
  await engine.tick();
  assert.equal(engine.state.intents.length, 0);
  assert.equal(engine.state.lossStoppedOn?.practice, "2026-09-12");
  engine.state.realized.push({ at: NOW, mode: "practice", micros: 20_000_000 });
  engine.setSettings({ ...engine.state.settings, dailyLoss: 200_000 });
  await engine.tick();
  assert.equal(engine.state.intents.length, 0);
  const restarted = new Engine(store, engineOptions);
  restarted.state.paused = false;
  await restarted.tick();
  assert.equal(restarted.state.intents.length, 0);
  time.now += 86_400_000;
  mock.games = [
    makeGame("next", {
      kickoffAt: time.now + 30 * 60_000,
      clock: {
        ...makeGame().clock,
        observedAt: time.now,
        sourceUpdatedAt: time.now,
      },
      fee: { ...makeGame().fee, observedAt: time.now },
    }),
  ];
  await restarted.tick();
  assert.equal(restarted.state.intents.length, 1);
});

test("decision history deduplicates monitored reasons and distant prices are explicitly indicative", async (t) => {
  const distant = makeGame("far", { kickoffAt: NOW + 5 * 60 * 60_000 });
  const { engine, store } = fixture(t, { games: [makeGame(), distant] });
  engine.state.paused = true;
  await engine.tick();
  const count = store.history().filter((h) => h.kind === "decision").length;
  await engine.tick();
  assert.equal(
    store.history().filter((h) => h.kind === "decision").length,
    count,
  );
  assert.equal(count, 1);
  const view = engine
    .snapshot()
    .games.find((g) => g.ticker === distant.marketTicker)!;
  assert.equal(view.ask, 900);
  assert.equal(view.indicative, true);
  assert.match(view.reason, /one hour before/);
});
