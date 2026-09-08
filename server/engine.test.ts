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
import { parseStrategyConfig } from "./strategy-config.ts";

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
    return this.acceptOrder(input);
  }
  acceptOrder(input: SubmitOrderInput): SubmitOrderResult {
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
    const resting = input.timeInForce === "good_till_canceled";
    const o = order(i, { id: `order-${this.submissions.length}`, status: resting ? "resting" : "canceled", remainingQuantity: resting ? input.quantity : 0 });
    this.orders.push(o);
    return {
      orderId: o.id,
      clientOrderId: input.clientOrderId,
      filledQuantity: 0,
      remainingQuantity: o.remainingQuantity,
      processedAt: this.time.now,
      averageFillPrice: null,
      averageFeePaid: null,
    };
  }
  async cancelOrder(id: string) {
    this.cancellations.push(id);
    const remote = this.orders.find(order => order.id === id);
    const reducedBy = remote?.remainingQuantity ?? 0;
    if (remote) { remote.status = "canceled"; remote.remainingQuantity = 0; remote.updatedAt = this.time.now; }
    return { orderId: id, reducedBy, processedAt: this.time.now };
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
  assert.equal(engine.state.holdings[0]!.quantity, 1.5, "extra buyers below the next target do not sell the runner or later stages");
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
  assert.equal(engine.state.holdings[0]!.quantity, 0.75);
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
    assert.equal(engine.state.holdings[0]!.quantity, 0.75);
  } finally { release(); }
});

test("resting live targets have a bounded dispatch deadline without depending on a current buyer", async (t) => {
  const stream = new MockStream(), g = makeGame(), state = freshState();
  state.mode = "live";
  state.holdings = [makeHolding(g, { mode: "live" })];
  const { engine, mock } = fixture(t, { state, stream, live: true });
  mock.positions = [{ ticker: g.marketTicker, quantity: 1, quantityHundredths: 100, updatedAt: NOW }];
  stream.books.set(g.marketTicker, { ...makeBook(), bids: [{ price: 1600, quantity: 10 }], asks: [{ price: 1800, quantity: 10 }] });
  engine.requestPause();
  mock.submit = async input => {
    assert.equal(input.validUntil, NOW + 30_000);
    assert.equal(input.timeInForce, "good_till_canceled");
    assert.equal(input.validateBeforeSubmit?.(), true);
    stream.connected = false;
    assert.equal(input.validateBeforeSubmit?.(), true, "a configured resting target does not need an executable bid");
    throw new KalshiApiError("Verified order rejection", 400);
  };
  await engine.exclusive(() => engine.tick());
  assert.equal(mock.submissions.length, 3);
  assert.equal(engine.state.holdings[0]!.quantity, 1);
  assert.ok(engine.state.intents.every(intent => intent.status === "done"));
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

test("clock failure retains configured targets and a missing book never invents fills", async (t) => {
  const state = freshState();
  state.holdings = [makeHolding()];
  const a = fixture(t, { state });
  a.mock.gameError = true;
  await a.engine.tick();
  assert.equal(a.engine.state.holdings[0]!.quantity, 1);
  assert.equal(a.engine.state.intents.filter(i => i.status === "resting").length, 3);
  const state2 = freshState();
  state2.holdings = [makeHolding(undefined, { forceClose: true })];
  const b = fixture(t, { state: state2 });
  b.mock.bookError = true;
  await b.engine.tick();
  assert.equal(b.engine.state.holdings[0]!.quantity, 1);
  assert.equal(b.engine.state.intents.length, 1);
  assert.equal(b.engine.state.intents[0]!.status, "resting");
  assert.equal(b.engine.state.intents[0]!.appliedQuantityHundredths ?? 0, 0);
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
  assert.equal(engine.state.intents.filter(i => i.action === "buy").length, 1);
  assert.equal(engine.state.intents.filter(i => i.action === "sell" && i.status === "resting").length, 3);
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
    if (input.action === "sell") return mock.acceptOrder(input);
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
  assert.equal(mock.submissions.filter(input => input.action === "buy").length, 1);
  assert.equal(mock.submissions.filter(input => input.action === "sell").length, 3);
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

test("configured target fills are accounted after fees and unfilled stages remain resting", async (t) => {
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
  assert.equal(engine.state.holdings[0]!.quantity, 1);
  assert.equal(engine.state.intents.length, 3);
  assert.equal(engine.state.intents.reduce((sum, intent) => sum + (intent.appliedQuantityHundredths ?? 0), 0), 100);
  const proceeds = engine.state.intents.reduce((sum, intent) => sum + (intent.appliedCostMicros ?? 0) - (intent.appliedFeeMicros ?? 0), 0);
  assert.equal(engine.state.realized.reduce((sum, row) => sum + row.micros, 0), proceeds - 80_000 - 75_000);
  assert.equal(engine.state.holdings[0]!.entryFeesMicros, 75_000);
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
  assert.equal(restarted.state.intents.filter(i => i.action === "buy").length, 1);
  assert.equal(restarted.state.intents.filter(i => i.action === "sell" && i.status === "resting").length, 3);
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
  assert.match(view.reason, /60 minutes before/);
});

test("scalable practice entries include 1, 2, 5 and 10 cents with no bid and .01 contract depth", async (t) => {
  for (const price of [100, 200, 500, 1000]) {
    const g = makeGame(String(price), { indicativeAsk: price, indicativeBid: null, priceRanges: [{ start: 0, end: 10_000, step: 100 }] });
    const f = fixture(t, { games: [g] });
    f.mock.books.set(g.marketTicker, { bids: [], asks: [{ price, quantity: 0.01 }], observedAt: NOW, valid: true });
    await f.engine.tick();
    assert.equal(f.engine.state.holdings.length, 1, `${price / 100}¢ must not be filtered for absent liquidity`);
    assert.equal(f.engine.state.holdings[0]!.quantity, 0.01);
    assert.equal(f.engine.state.holdings[0]!.journal!.entryQuote!.bestBid, null);
    assert.equal(f.engine.state.holdings[0]!.journal!.entryQuote!.bestAsk, price);
    assert.equal(f.engine.state.intents.filter(i => i.action === "sell").length, 1);
    assert.equal(f.mock.submissions.length, 0);
  }
});

test("strategy position-dollar caps tighten but never raise the saved risk allowance", async (t) => {
  for (const cap of [1, 10]) {
    const state = freshState();
    state.strategy = parseStrategyConfig({ max_position_cost: cap });
    const g = makeGame("1", { indicativeAsk: 100, indicativeBid: null });
    const f = fixture(t, { state, games: [g] });
    f.mock.books.set(g.marketTicker, { bids: [], asks: [{ price: 100, quantity: 1000 }], observedAt: NOW, valid: true });
    await f.engine.tick();
    const holding = f.engine.state.holdings[0]!;
    assert.equal(holding.costMicros + holding.entryFeesMicros, Math.min(cap, 5) * 1_000_000);
    assert.equal(f.engine.state.settings.perGame, 50_000);
  }
});

test("a configured simultaneous-position cap still applies while prior exits are resting", async (t) => {
  const state = freshState(); state.strategy = parseStrategyConfig({ max_simultaneous_positions: 1 });
  const f = fixture(t, { state, games: [makeGame("1"), makeGame("2")] });
  await f.engine.tick();
  await f.engine.tick();
  assert.equal(f.engine.state.holdings.length, 1);
  assert.equal(f.engine.state.intents.filter(i => i.action === "buy").length, 1);
  assert.equal(f.engine.state.intents.filter(i => i.action === "sell" && i.status === "resting").length, 3);
});

test("live partial entry of 370 from 1000 immediately creates actual-fill resting targets and survives restart", async (t) => {
  const g = makeGame("1", { indicativeAsk: 100, indicativeBid: null, priceRanges: [{ start: 0, end: 10_000, step: 100 }] });
  const state = freshState();
  const buy = makeIntent(g, { orderId: "entry-order", quantity: 1000, price: 100, reserved: 200_000, purpose: "entry", timeInForce: "immediate_or_cancel" });
  state.intents = [buy]; state.entered = [`live:${g.id}`];
  const f = fixture(t, { state, live: true, games: [g] });
  const confirmed = fill(buy, { id: "entry-fill", orderId: "entry-order", price: 100, quantity: 370, quantityHundredths: 37_000, costMicros: 3_700_000, feeMicros: 37_000 });
  f.mock.fills = [confirmed];
  f.mock.orders = [order(buy, { id: "entry-order", filledQuantity: 370, fillCostMicros: confirmed.costMicros, feeMicros: confirmed.feeMicros })];
  f.mock.positions = [{ ticker: g.marketTicker, quantity: 370, quantityHundredths: 37_000, updatedAt: NOW }];
  f.mock.books.set(g.marketTicker, { bids: [], asks: [{ price: 100, quantity: 0.01 }], observedAt: NOW, valid: true });
  await f.engine.tick();
  const p = f.engine.state.holdings[0]!;
  assert.equal(p.quantity, 370);
  assert.equal(p.journal!.requestedQuantityHundredths, 100_000);
  assert.deepEqual(f.mock.submissions.map(input => [input.action, input.quantity, input.price, input.timeInForce]), [
    ["sell", 92.5, 200, "good_till_canceled"], ["sell", 129.5, 300, "good_till_canceled"], ["sell", 92.5, 400, "good_till_canceled"],
  ]);
  assert.equal(f.mock.cancellations.length, 0);
  const ids = f.engine.state.intents.filter(i => i.action === "sell").map(i => i.orderId);
  const first = f.engine.state.intents.find(i => i.stageId === "level-1")!;
  const sold = fill(first, { id: "partial-target", orderId: first.orderId!, action: "sell", price: 200, quantity: 37,
    quantityHundredths: 3700, costMicros: 740_000, feeMicros: 7400 });
  f.mock.fills.push(sold);
  const remote = f.mock.orders.find(o => o.id === first.orderId)!;
  Object.assign(remote, { filledQuantity: 37, remainingQuantity: 55.5, fillCostMicros: 740_000, feeMicros: 7400 });
  f.mock.positions[0] = { ticker: g.marketTicker, quantity: 333, quantityHundredths: 33_300, updatedAt: NOW };
  await f.engine.tick();
  assert.equal(p.quantity, 333);
  assert.equal(first.remainingQuantity, 55.5);
  assert.equal(first.appliedQuantityHundredths, 3700);
  const restarted = new Engine(f.store, f.engineOptions);
  await restarted.tick();
  assert.equal(restarted.state.paused, true);
  assert.equal(restarted.state.holdings[0]!.quantity, 333);
  assert.deepEqual(restarted.state.intents.filter(i => i.action === "sell").map(i => i.orderId), ids);
  assert.equal(f.mock.submissions.length, 3);
  assert.equal(f.mock.cancellations.length, 0);
});

test("paper rapid 1-to-10-cent move shares executable depth across levels and through restart", async (t) => {
  const g = makeGame("1", { indicativeAsk: 100, indicativeBid: null, priceRanges: [{ start: 0, end: 10_000, step: 100 }] });
  const state = freshState(); state.entered = [`practice:${g.id}`];
  state.holdings = [makeHolding(g, { quantity: 100, costMicros: 1_000_000, entryFeesMicros: 0,
    initialCostMicros: 1_000_000, initialQuantityHundredths: 10_000, initialAveragePrice: 100 })];
  const f = fixture(t, { state, games: [g] }); f.engine.requestPause();
  f.mock.books.set(g.marketTicker, { bids: [], asks: [{ price: 100, quantity: 0.01 }], observedAt: NOW, valid: true });
  await f.engine.tick();
  assert.equal(f.engine.state.intents.filter(i => i.status === "resting").length, 3);
  f.mock.games[0] = { ...g, kickoffAt: NOW - 60_000,
    clock: { ...g.clock, status: "in_progress", period: 1, secondsRemaining: 840 } };
  const surge = { bids: [{ price: 1000, quantity: 50 }], asks: [{ price: 1100, quantity: 1000 }], observedAt: NOW, valid: true };
  f.mock.books.set(g.marketTicker, surge);
  await f.engine.tick();
  assert.equal(f.engine.state.holdings[0]!.quantity, 50);
  assert.deepEqual(f.engine.state.intents.map(i => i.appliedQuantityHundredths ?? 0), [2500, 2500, 0]);
  assert.equal(f.engine.state.holdings[0]!.journal!.firstHalf.highestBid, 1000);
  assert.equal(f.engine.state.holdings[0]!.journal!.firstHalf.highestTradePrice, null, "a displayed bid is not a trade print");
  await f.engine.tick();
  assert.equal(f.engine.state.holdings[0]!.quantity, 50, "unchanged displayed depth cannot be consumed twice");
  const restarted = new Engine(f.store, f.engineOptions);
  await restarted.tick();
  assert.equal(restarted.state.holdings[0]!.quantity, 50, "a restart must preserve consumed paper liquidity");
  assert.equal(restarted.state.intents.length, 3);
  f.mock.books.set(g.marketTicker, { ...surge, bids: [{ price: 1000, quantity: 70 }] });
  await restarted.tick();
  assert.equal(restarted.state.holdings[0]!.quantity, 30);
  assert.deepEqual(restarted.state.intents.map(i => i.appliedQuantityHundredths ?? 0), [2500, 3500, 1000]);
  assert.equal(f.mock.submissions.length, 0);
});

test("paper halftime cancels profit orders, tracks a partial liquidation, and keeps the unfilled remainder", async (t) => {
  const g = makeGame("1", { indicativeAsk: 100, indicativeBid: null, priceRanges: [{ start: 0, end: 10_000, step: 100 }] });
  const state = freshState(); state.entered = [`practice:${g.id}`];
  state.holdings = [makeHolding(g, { quantity: 100, costMicros: 1_000_000, entryFeesMicros: 0,
    initialCostMicros: 1_000_000, initialQuantityHundredths: 10_000, initialAveragePrice: 100 })];
  const f = fixture(t, { state, games: [g] }); f.engine.requestPause();
  f.mock.books.set(g.marketTicker, { bids: [], asks: [{ price: 100, quantity: 0.01 }], observedAt: NOW, valid: true });
  await f.engine.tick();
  f.mock.games[0] = { ...g, clock: { ...g.clock, status: "halftime", period: 2, secondsRemaining: 0 } };
  f.mock.books.set(g.marketTicker, { bids: [{ price: 100, quantity: 3.7 }], asks: [{ price: 200, quantity: 0.01 }], observedAt: NOW, valid: true });
  await f.engine.tick();
  const p = f.engine.state.holdings[0]!, half = f.engine.state.intents.find(i => i.purpose === "halftime")!;
  assert.equal(p.quantity, 96.3);
  assert.ok(f.engine.state.intents.filter(i => i.purpose === "target").every(i => i.status === "done"));
  assert.equal(half.quantity, 100);
  assert.equal(half.appliedQuantityHundredths, 370);
  assert.equal(half.remainingQuantity, 96.3);
  assert.equal(half.status, "resting");
  assert.equal(p.journal!.halftime.attempts.length, 1);
  assert.equal(p.journal!.halftime.attempts[0]!.outcome, "partial");
  f.mock.books.set(g.marketTicker, { bids: [], asks: [{ price: 200, quantity: 0.01 }], observedAt: NOW, valid: true });
  await f.engine.tick();
  assert.equal(p.quantity, 96.3);
  assert.equal(f.engine.state.intents.filter(i => i.purpose === "halftime").length, 1);
  assert.equal(f.mock.submissions.length, 0);
  assert.equal(f.mock.cancellations.length, 0);
});

test("live cancellation confirmation applies a racing fill before halftime liquidation", async (t) => {
  const g = makeGame("1", { indicativeAsk: 100, indicativeBid: null, priceRanges: [{ start: 0, end: 10_000, step: 100 }] });
  const state = freshState(); state.entered = [`live:${g.id}`];
  state.holdings = [makeHolding(g, { mode: "live", quantity: 10, costMicros: 100_000, entryFeesMicros: 0,
    initialCostMicros: 100_000, initialQuantityHundredths: 1000, initialAveragePrice: 100 })];
  const f = fixture(t, { state, live: true, games: [g] }); f.engine.requestPause();
  f.mock.positions = [{ ticker: g.marketTicker, quantity: 10, quantityHundredths: 1000, updatedAt: NOW }];
  f.mock.books.set(g.marketTicker, { bids: [], asks: [{ price: 100, quantity: 0.01 }], observedAt: NOW, valid: true });
  await f.engine.tick();
  const target = f.engine.state.intents.find(i => i.stageId === "level-1")!;
  const normalCancel = f.mock.cancelOrder.bind(f.mock);
  f.mock.cancelOrder = async id => {
    if (id === target.orderId) {
      const fillRecord = fill(target, { id: "raced-fill", orderId: id, action: "sell", quantity: 1, quantityHundredths: 100,
        price: 200, costMicros: 20_000, feeMicros: 200 });
      f.mock.fills.push(fillRecord);
      const remote = f.mock.orders.find(order => order.id === id)!;
      Object.assign(remote, { filledQuantity: 1, remainingQuantity: 1.5, fillCostMicros: 20_000, feeMicros: 200 });
      f.mock.positions[0] = { ticker: g.marketTicker, quantity: 9, quantityHundredths: 900, updatedAt: NOW };
    }
    return normalCancel(id);
  };
  f.mock.games[0] = { ...g, clock: { ...g.clock, status: "halftime", period: 2, secondsRemaining: 0 } };
  await f.engine.tick();
  assert.equal(target.status, "done");
  assert.equal(target.appliedQuantityHundredths, 100);
  assert.equal(f.engine.state.holdings[0]!.quantity, 9);
  assert.equal(f.mock.cancellations.length, 3);
  assert.equal(f.mock.submissions.at(-1)!.quantity, 9);
  assert.equal(f.mock.submissions.at(-1)!.timeInForce, "good_till_canceled");
  assert.ok(f.engine.state.intents.filter(i => i.purpose === "target").every(i => i.status === "done"));
  assert.equal(f.engine.state.intents.find(i => i.purpose === "halftime")!.status, "resting");
});

test("exchange positions and working orders recover an incorrectly closed local holding", async (t) => {
  const g = makeGame("1", { indicativeAsk: 100, indicativeBid: null });
  const state = freshState(), buy = makeIntent(g, { quantity: 10, price: 100, orderId: "buy-order", purpose: "entry" });
  state.intents = [buy]; state.entered = [`live:${g.id}`];
  const f = fixture(t, { state, live: true, games: [g] }); f.engine.requestPause();
  const entryFill = fill(buy, { id: "entry-confirmed", orderId: "buy-order", quantity: 10, quantityHundredths: 1000,
    price: 100, costMicros: 100_000, feeMicros: 1000 });
  f.mock.fills = [entryFill];
  f.mock.orders = [order(buy, { id: "buy-order", status: "executed", filledQuantity: 10, fillCostMicros: 100_000, feeMicros: 1000 })];
  f.mock.positions = [{ ticker: g.marketTicker, quantity: 10, quantityHundredths: 1000, updatedAt: NOW }];
  f.mock.books.set(g.marketTicker, { bids: [], asks: [{ price: 100, quantity: 0.01 }], observedAt: NOW, valid: true });
  await f.engine.tick();
  const ids = f.engine.state.intents.filter(i => i.action === "sell").map(i => i.orderId);
  const p = f.engine.state.holdings[0]!;
  p.quantity = 0; p.costMicros = 0; p.entryFeesMicros = 0;
  for (const i of f.engine.state.intents.filter(i => i.action === "sell")) i.status = "done";
  f.store.save(f.engine.state);
  const restarted = new Engine(f.store, f.engineOptions);
  await restarted.tick();
  assert.equal(restarted.state.holdings[0]!.quantity, 10);
  assert.equal(restarted.state.holdings[0]!.costMicros, 100_000);
  assert.equal(restarted.state.holdings[0]!.entryFeesMicros, 1000);
  assert.deepEqual(restarted.state.intents.filter(i => i.action === "sell" && i.status === "resting").map(i => i.orderId), ids);
  assert.equal(f.mock.submissions.length, 3);
});
