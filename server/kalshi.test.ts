import assert from "node:assert/strict";
import { constants, generateKeyPairSync, verify } from "node:crypto";
import test from "node:test";
import {
  KalshiApiError,
  KalshiClient,
  isValidPrice,
  parseFill,
  parseFixed,
  parseFootballClock,
  parseOrder,
  parseOrderbook,
  parsePublicTrade,
  signingHeaders,
  type SubmitOrderInput,
} from "./kalshi.js";

const now = Date.parse("2026-09-11T23:00:00Z");
const ticker = "KXNCAAFGAME-26SEP11RUTGBC-RUTG";
const eventTicker = "KXNCAAFGAME-26SEP11RUTGBC";
const milestoneId = "23761b48-636d-4069-8d54-efb3329b57b9";
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const privateKeyPem = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();
const credentials = { keyId: "test-key", privateKeyPem, now: () => now };
const ranges = [{ start: 0, end: 10_000, step: 100 }];
const fee = { known: true, type: "quadratic", multiplier: 1, observedAt: now };
const input: SubmitOrderInput = {
  ticker,
  action: "buy",
  quantity: 4,
  price: 900,
  clientOrderId: "scout-test-buy",
  priceRanges: ranges,
  fee,
};
const series = {
  ticker: "KXNCAAFGAME",
  title: "College Football Game",
  category: "Sports",
  product_metadata: { scope: "Game" },
  fee_type: "quadratic_with_maker_fees",
  fee_multiplier: 1,
};
const milestone = {
  id: milestoneId,
  type: "football_game",
  category: "Sports",
  start_date: "2026-09-11T23:30:00Z",
  related_event_tickers: [eventTicker],
  details: { league: "NCAAFB", main_game_event_ticker: eventTicker },
};
const market = {
  ticker,
  event_ticker: eventTicker,
  market_type: "binary",
  strike_type: "structured",
  custom_strike: { football_team: "team-id" },
  yes_sub_title: "Rutgers",
  rules_primary:
    "If Rutgers wins the Rutgers vs Boston College college football game, then the market resolves to Yes.",
  price_ranges: [{ start: "0.0000", end: "1.0000", step: "0.0100" }],
  yes_ask_dollars: "0.0900",
  yes_bid_dollars: "0.0700",
  last_price_dollars: "0.0800",
  updated_time: "2026-09-11T23:00:00Z",
  status: "active",
  result: "",
};
const event = {
  event_ticker: eventTicker,
  series_ticker: "KXNCAAFGAME",
  category: "Sports",
  mutually_exclusive: true,
  title: "Rutgers vs Boston College",
  markets: [market],
};
const clockResponse = (overrides: Record<string, unknown> = {}) => ({
  live_data: {
    milestone_id: milestoneId,
    type: "football_game",
    details: {
      quarter: 1,
      clock: "15:00",
      status: "scheduled",
      last_updated_ts: now / 1000,
      ...overrides,
    },
  },
});
const fill = {
  fill_id: "fill-1",
  order_id: "order-1",
  ticker,
  book_side: "bid",
  count_fp: "0.37",
  yes_price_dollars: "0.0900",
  fee_cost: "0.002123",
  created_time: "2026-09-11T23:00:00Z",
};
function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function mock(
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
): typeof globalThis.fetch {
  return (async (url, init) =>
    handler(new URL(String(url)), init ?? {})) as typeof globalThis.fetch;
}

test("decimal parsing preserves four-place quotes and six-place fees without float rounding", () => {
  assert.equal(parseFixed("0.09", 4), 900);
  assert.equal(parseFixed("0.000001", 6), 1);
  assert.equal(parseFixed("1.230000", 4), 12_300);
  assert.equal(parseFixed("-0.25", 2, true), -25);
  for (const invalid of [
    "0.090001",
    "NaN",
    "1e-4",
    "Infinity",
    "",
    "9007199254740992",
  ])
    assert.throws(() => parseFixed(invalid, 4));
  assert.throws(() => parseFixed("-1", 4));
});
test("orderbook derives YES asks from NO bids and retains fractional depth", () => {
  const book = parseOrderbook(
    {
      orderbook_fp: {
        yes_dollars: [
          ["0.0700", "2.25"],
          ["0.0500", "1.00"],
        ],
        no_dollars: [
          ["0.9100", "0.37"],
          ["0.9000", "10.00"],
        ],
      },
    },
    now,
  );
  assert.deepEqual(book.bids, [
    { price: 700, quantity: 2.25 },
    { price: 500, quantity: 1 },
  ]);
  assert.deepEqual(book.asks, [
    { price: 900, quantity: 0.37 },
    { price: 1000, quantity: 10 },
  ]);
  assert.equal(book.observedAt, now);
});
test("missing, malformed or crossed orderbooks cannot be interpreted as execution liquidity", () => {
  assert.throws(() =>
    parseOrderbook({ orderbook: { yes: [[9, 10]], no: [] } }, now),
  );
  assert.throws(() =>
    parseOrderbook(
      {
        orderbook_fp: {
          yes_dollars: [["0.1100", "1"]],
          no_dollars: [["0.9100", "1"]],
        },
      },
      now,
    ),
  );
  assert.deepEqual(
    parseOrderbook({ orderbook_fp: { yes_dollars: null, no_dollars: [] } }, now)
      .bids,
    [],
  );
});
test("a verified fresh pregame payload establishes clock coverage", () => {
  assert.deepEqual(parseFootballClock(clockResponse(), milestoneId, now), {
    status: "pregame",
    period: 1,
    secondsRemaining: 900,
    observedAt: now,
    sourceUpdatedAt: now,
    reliable: true,
  });
});
test("live quarter two clock and skipped boundary are parsed from actual fields", () => {
  const parsed = parseFootballClock(
    clockResponse({ status: "inprogress", quarter: 2, clock: "01:58" }),
    milestoneId,
    now,
  );
  assert.equal(parsed.status, "in_progress");
  assert.equal(parsed.period, 2);
  assert.equal(parsed.secondsRemaining, 118);
  assert.equal(parsed.reliable, true);
  assert.equal(
    parseFootballClock(
      clockResponse({ status: "closed", quarter: 4, clock: "00:00" }),
      milestoneId,
      now,
    ).status,
    "final",
  );
});
test("clock fails closed on stale, absent, wrong-game, future, malformed or incoherent input", () => {
  for (const details of [
    { last_updated_ts: now / 1000 - 91 },
    { last_updated_ts: undefined },
    { last_updated_ts: now / 1000 + 6 },
    { status: "unknown-status" },
    { status: "scheduled", quarter: 2 },
    { clock: "15:01" },
    { clock: "02:99" },
    { quarter: 0 },
  ])
    assert.equal(
      parseFootballClock(clockResponse(details), milestoneId, now).reliable,
      false,
    );
  assert.equal(
    parseFootballClock(clockResponse(), "different-game", now).reliable,
    false,
  );
  assert.equal(
    parseFootballClock({ quarter: 2, clock: "01:58" }, milestoneId, now)
      .reliable,
    false,
  );
});
test("fill normalization preserves fractional quantity, exact microdollar cost and actual fee", () => {
  const parsed = parseFill(fill);
  assert.equal(parsed.quantity, 0.37);
  assert.equal(parsed.quantityHundredths, 37);
  assert.equal(parsed.costMicros, 33_300);
  assert.equal(parsed.feeMicros, 2_123);
  assert.equal(
    parseFill({ ...fill, book_side: "ask", outcome_side: "no" }).action,
    "sell",
  );
  assert.throws(() => parseFill({ ...fill, fee_cost: undefined }));
});
test("all four deprecated directions normalize to the same YES book without changing fill price", () => {
  for (const [action, side, expected] of [
    ["buy", "yes", "buy"],
    ["sell", "no", "buy"],
    ["buy", "no", "sell"],
    ["sell", "yes", "sell"],
  ]) {
    const parsed = parseFill({ ...fill, book_side: undefined, action, side });
    assert.equal(parsed.action, expected);
    assert.equal(parsed.price, 900);
    assert.equal(parsed.costMicros, 33_300);
  }
  assert.equal(
    parseFill({ ...fill, book_side: "ask", outcome_side: "no" }).action,
    "sell",
  );
  assert.throws(
    () => parseFill({ ...fill, book_side: "ask", outcome_side: "yes" }),
    /inconsistent/,
  );
});
test("order normalization keeps partial fills and actual total costs distinct from status", () => {
  const parsed = parseOrder({
    order_id: "order-1",
    client_order_id: input.clientOrderId,
    ticker,
    book_side: "ask",
    status: "canceled",
    yes_price_dollars: "0.0900",
    fill_count_fp: "0.37",
    remaining_count_fp: "0.00",
    initial_count_fp: "4.00",
    taker_fill_cost_dollars: "0.033300",
    maker_fill_cost_dollars: "0.000000",
    taker_fees_dollars: "0.002123",
    maker_fees_dollars: "0.000000",
    created_time: "2026-09-11T23:00:00Z",
  });
  assert.equal(parsed.status, "canceled");
  assert.equal(parsed.filledQuantity, 0.37);
  assert.equal(parsed.action, "sell");
  assert.equal(parsed.feeMicros, 2_123);
});
test("RSA-PSS SHA256 signs milliseconds, uppercase method, full API path, excluding query", () => {
  const url = new URL(
    "https://external-api.kalshi.com/trade-api/v2/portfolio/orders?limit=5",
  );
  const headers = signingHeaders("id", privateKey, "get", url, now);
  const signature = Buffer.from(headers["KALSHI-ACCESS-SIGNATURE"]!, "base64");
  assert.equal(
    verify(
      "sha256",
      Buffer.from(`${now}GET/trade-api/v2/portfolio/orders`),
      {
        key: publicKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 32,
      },
      signature,
    ),
    true,
  );
  assert.equal(
    verify(
      "sha256",
      Buffer.from(`${now}GET/trade-api/v2/portfolio/orders?limit=5`),
      {
        key: publicKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 32,
      },
      signature,
    ),
    false,
  );
});
test("practice/default client cannot submit or cancel orders even with credentials", async () => {
  let requests = 0;
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    ...credentials,
    fetch: mock(() => {
      requests++;
      return response({});
    }),
  });
  await assert.rejects(client.submitOrder(input), /disabled/);
  await assert.rejects(client.cancelOrder("order-1", ticker), /disabled/);
  assert.equal(requests, 0);
});
test("live IOC order uses current v2 single YES book and fractional reduce-only sell", async () => {
  const requests: { url: URL; init: RequestInit }[] = [];
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    ...credentials,
    liveEnabled: true,
    fetch: mock((url, init) => {
      requests.push({ url, init });
      const body = JSON.parse(String(init.body));
      return response(
        {
          order_id: "order-1",
          client_order_id: body.client_order_id,
          fill_count: "0.37",
          remaining_count: "0.00",
          ts_ms: now,
        },
        201,
      );
    }),
  });
  const result = await client.submitOrder({
    ...input,
    action: "sell",
    quantity: 0.37,
    price: 1800,
  });
  const request = requests[0]!;
  const body = JSON.parse(String(request.init.body));
  assert.equal(request.url.pathname, "/trade-api/v2/portfolio/events/orders");
  assert.equal(body.side, "ask");
  assert.equal(body.reduce_only, true);
  assert.equal(body.count, "0.37");
  assert.equal(body.price, "0.1800");
  assert.equal(body.time_in_force, "immediate_or_cancel");
  assert.equal(body.self_trade_prevention_type, "taker_at_cross");
  assert.equal(body.expiration_time, undefined);
  assert.equal(result.filledQuantity, 0.37);
  assert.equal(result.remainingQuantity, 0);
});
test("purchase limits, quantity precision, verified fee age and market price ladder checked before network", async () => {
  let requests = 0;
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    ...credentials,
    liveEnabled: true,
    fetch: mock(() => {
      requests++;
      return response({});
    }),
  });
  for (const change of [
    { price: 1100 },
    { quantity: 0.005 },
    { price: 999 },
    { ticker: "KXNFLGAME-NO" },
    { fee: undefined },
    { fee: { ...fee, observedAt: now - 60_001 } },
  ]) {
    await assert.rejects(client.submitOrder({ ...input, ...change }));
  }
  assert.equal(requests, 0);
  assert.equal(isValidPrice(900, ranges), true);
  assert.equal(isValidPrice(950, ranges), false);
});

test("GTC exits preserve fractional partial fills and leave the remainder resting with reduce-only", async () => {
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    ...credentials,
    liveEnabled: true,
    fetch: mock((_url, init) => {
      const body = JSON.parse(String(init.body));
      assert.equal(body.time_in_force, "good_till_canceled");
      assert.equal(body.post_only, false);
      assert.equal(body.reduce_only, true);
      assert.equal(body.cancel_order_on_pause, true);
      assert.equal(body.count, "92.50");
      assert.equal(body.expiration_time, undefined);
      return response({ order_id: "resting-1", client_order_id: input.clientOrderId,
        fill_count: "30.37", remaining_count: "62.13", ts_ms: now }, 201);
    }),
  });
  const result = await client.submitOrder({ ...input, action: "sell", quantity: 92.5,
    price: 200, timeInForce: "good_till_canceled", fee: undefined });
  assert.equal(result.filledQuantity, 30.37);
  assert.equal(result.remainingQuantity, 62.13);
});

test("1¢, 2¢, 5¢ and inclusive 10¢ orders accept fractional quantities without bid or volume gates", async () => {
  const accepted: number[] = [];
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    ...credentials,
    liveEnabled: true,
    fetch: mock((_url, init) => {
      const body = JSON.parse(String(init.body));
      accepted.push(Number(body.price));
      assert.equal(body.count, "0.37");
      return response({ order_id: `entry-${body.price}`, client_order_id: input.clientOrderId,
        fill_count: "0.00", remaining_count: "0.00", ts_ms: now }, 201);
    }),
  });
  for (const price of [100, 200, 500, 1000]) await client.submitOrder({ ...input, price, quantity: .37 });
  assert.deepEqual(accepted, [0.01, 0.02, 0.05, 0.10]);
});

test("expiring post-only GTC exits validate their options before dispatch", async () => {
  let requests = 0;
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    ...credentials,
    liveEnabled: true,
    fetch: mock((_url, init) => {
      requests++;
      const body = JSON.parse(String(init.body));
      assert.equal(body.time_in_force, "good_till_canceled");
      assert.equal(body.expiration_time, now / 1000 + 60);
      assert.equal(body.post_only, true);
      return response({ order_id: "expiry-1", client_order_id: input.clientOrderId,
        fill_count: "0.00", remaining_count: "4.00", ts_ms: now }, 201);
    }),
  });
  await client.submitOrder({ ...input, action: "sell", timeInForce: "good_till_canceled",
    postOnly: true, expirationTime: now / 1000 + 60 });
  for (const change of [
    { postOnly: true },
    { expirationTime: now / 1000 + 60 },
    { timeInForce: "good_till_canceled" as const, expirationTime: now / 1000 },
    { timeInForce: "good_till_canceled" as const, expirationTime: NaN },
  ]) await assert.rejects(client.submitOrder({ ...input, action: "sell", ...change }));
  assert.equal(requests, 1);
});

test("partial resting order and cancellation acknowledgement remain separately reconcilable", async () => {
  const raw = {
    order_id: "resting-1", client_order_id: input.clientOrderId, ticker,
    book_side: "ask", status: "resting", yes_price_dollars: "0.0200",
    fill_count_fp: "30.37", remaining_count_fp: "62.13", initial_count_fp: "92.50",
    taker_fill_cost_dollars: "0.100000", maker_fill_cost_dollars: "0.507400",
    taker_fees_dollars: "0.007001", maker_fees_dollars: "0.001003",
    created_time: "2026-09-11T23:00:00Z",
  };
  const order = parseOrder(raw);
  assert.equal(order.filledQuantity, 30.37);
  assert.equal(order.remainingQuantity, 62.13);
  assert.equal(order.fillCostMicros, 607_400);
  assert.equal(order.feeMicros, 8_004);
  const client = new KalshiClient({
    minRequestIntervalMs: 0, ...credentials, liveEnabled: true,
    fetch: mock((url, init) => {
      assert.equal(init.method, "DELETE");
      assert.equal(url.searchParams.get("market_ticker"), ticker);
      assert.equal(url.searchParams.get("subaccount"), "0");
      return response({ order_id: "resting-1", reduced_by: "61.63", ts_ms: now });
    }),
  });
  const canceled = await client.cancelOrder("resting-1", ticker);
  assert.equal(canceled.reducedBy, 61.63,
    "A fill may race with cancellation; reduced quantity is not the old remaining quantity.");
  assert.equal(order.remainingQuantity, 62.13, "Cancel acknowledgement must not fabricate a reconciled order.");
  assert.throws(() => parseOrder({ ...raw, status: "canceled" }), /quantities/);
});

test("public trades preserve true timestamps and never turn market update times into executions", async () => {
  const raw = { trade_id: "public-1", ticker, count_fp: "0.37", yes_price_dollars: "0.1000",
    created_time: "2026-09-11T23:00:00Z", is_block_trade: false };
  assert.equal(parsePublicTrade(raw).createdAt, now);
  assert.equal(parsePublicTrade(raw).quantityHundredths, 37);
  assert.throws(() => parsePublicTrade({ ...raw, created_time: undefined, updated_time: raw.created_time }), /timestamp/);
  let pages = 0;
  const client = new KalshiClient({ minRequestIntervalMs: 0, now: () => now,
    fetch: mock((url, init) => {
      assert.equal(url.pathname, "/trade-api/v2/markets/trades");
      assert.equal(url.searchParams.get("ticker"), ticker);
      assert.equal(url.searchParams.get("min_ts"), String(now / 1000 - 60));
      assert.equal(url.searchParams.get("is_block_trade"), "false");
      assert.equal((init.headers as Record<string, string>)["KALSHI-ACCESS-KEY"], undefined);
      pages++;
      return response({ trades: [{ ...raw, trade_id: `public-${pages}`, is_block_trade: pages === 2 }],
        cursor: pages === 1 ? "page-2" : "" });
    }),
  });
  const trades = await client.getPublicTrades({ ticker, minTs: now / 1000 - 60, maxTs: now / 1000 });
  assert.equal(pages, 2);
  assert.equal(trades.length, 1);
  assert.equal(trades[0]!.price, 1000);
});
test("mutation transport failure is ambiguous and never automatically retried", async () => {
  let requests = 0;
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    ...credentials,
    liveEnabled: true,
    fetch: mock(() => {
      requests++;
      throw new Error("potentially sensitive transport data");
    }),
  });
  await assert.rejects(
    client.submitOrder(input),
    (error: unknown) =>
      error instanceof KalshiApiError &&
      error.ambiguous &&
      !error.message.includes("sensitive"),
  );
  assert.equal(requests, 1);
});
test("HTTP 500 mutation and malformed successful order response require reconciliation", async () => {
  for (const reply of [
    response({}, 500),
    response({ order_id: "something" }, 201),
  ]) {
    const client = new KalshiClient({
      minRequestIntervalMs: 0,
      ...credentials,
      liveEnabled: true,
      fetch: mock(() => reply),
    });
    await assert.rejects(
      client.submitOrder(input),
      (error: unknown) => error instanceof KalshiApiError && error.ambiguous,
    );
  }
});
test("fills pagination reconciles all pages and restricts queries to primary account", async () => {
  let calls = 0;
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    ...credentials,
    fetch: mock((url) => {
      calls++;
      assert.equal(url.searchParams.get("subaccount"), "0");
      return response({
        fills: [{ ...fill, fill_id: `fill-${calls}` }],
        cursor: calls === 1 ? "next-page" : "",
      });
    }),
  });
  assert.equal((await client.getFills({ orderId: "order-1" })).length, 2);
  assert.equal(calls, 2);
});
test("repeated pagination cursor is an error, never a silently incomplete account", async () => {
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    ...credentials,
    fetch: mock(() => response({ fills: [], cursor: "same" })),
  });
  await assert.rejects(client.getFills(), /pagination repeated/);
});
test("discovery verifies correct series, uses milestone kickoff rather than expiry and matches source clock", async () => {
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    now: () => now,
    fetch: mock((url) => {
      if (url.pathname.endsWith("/series/KXNCAAFGAME"))
        return response({ series });
      if (url.pathname.endsWith("/events"))
        return response({
          events: [event],
          milestones: [milestone],
          cursor: "",
        });
      if (url.pathname.endsWith("/events/fee_changes"))
        return response({ event_fee_changes: [], cursor: "" });
      if (url.pathname.includes("/live_data/"))
        return response(clockResponse());
      throw new Error(`Unexpected test request ${url.pathname}`);
    }),
  });
  const { games } = await client.discoverCollegeFootball();
  assert.equal(games.length, 1);
  assert.equal(games[0]!.id, eventTicker);
  assert.equal(games[0]!.marketTicker, ticker);
  assert.equal(games[0]!.kickoffAt, now + 30 * 60_000);
  assert.equal(games[0]!.clock.reliable, true);
  assert.equal(games[0]!.fee.known, true);
  assert.equal(games[0]!.indicativeAsk, 900);
  assert.equal(games[0]!.lastTradePrice, 800);
  assert.equal(games[0]!.lastTradeAt, null, "A market update is not proof of when the last trade occurred.");
});
test("unsupported series and wrong NCAA milestone mapping fail closed", async () => {
  const invalidSeries = new KalshiClient({
    minRequestIntervalMs: 0,
    fetch: mock(() =>
      response({ series: { ...series, title: "College Football Spread" } }),
    ),
  });
  await assert.rejects(
    invalidSeries.discoverCollegeFootball(),
    /could not be verified/,
  );
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    now: () => now,
    fetch: mock((url) => {
      if (url.pathname.endsWith("/series/KXNCAAFGAME"))
        return response({ series });
      if (url.pathname.endsWith("/events"))
        return response({
          events: [event],
          milestones: [
            { ...milestone, details: { ...milestone.details, league: "NFL" } },
          ],
          cursor: "",
        });
      return response({ event_fee_changes: [], cursor: "" });
    }),
  });
  const { games } = await client.discoverCollegeFootball();
  assert.equal(games[0]!.kickoffAt, 0);
  assert.equal(games[0]!.clock.reliable, false);
});
test("event fee override ordering ignores future changes and null clears an override", async () => {
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    now: () => now,
    fetch: mock((url) => {
      if (url.pathname.endsWith("/series/KXNCAAFGAME"))
        return response({ series });
      return response({
        event_fee_changes: [
          {
            event_ticker: eventTicker,
            scheduled_ts: "2026-09-12T00:00:00Z",
            fee_type_override: "unknown_future",
            fee_multiplier_override: 4,
          },
          {
            event_ticker: eventTicker,
            scheduled_ts: "2026-09-11T22:00:00Z",
            fee_type_override: null,
            fee_multiplier_override: null,
          },
          {
            event_ticker: eventTicker,
            scheduled_ts: "2026-09-11T21:00:00Z",
            fee_type_override: "quadratic",
            fee_multiplier_override: 2,
          },
        ],
        cursor: "",
      });
    }),
  });
  const actualFee = await client.getFeeMetadata(eventTicker);
  assert.equal(actualFee.known, true);
  assert.equal(actualFee.multiplier, 1);
  assert.equal(actualFee.type, "quadratic_with_maker_fees");
});
test("unavailable fee metadata stays unknown instead of guessing fee-free entry", async () => {
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    fetch: mock(() => response({}, 503)),
  });
  const actualFee = await client.getFeeMetadata(eventTicker);
  assert.equal(actualFee.known, false);
});
test("settlements retain payout and cost separately without fabricating a sale", async () => {
  const client = new KalshiClient({
    minRequestIntervalMs: 0,
    ...credentials,
    fetch: mock(() =>
      response({
        settlements: [
          {
            ticker,
            event_ticker: eventTicker,
            market_result: "yes",
            yes_count_fp: "0.37",
            no_count_fp: "0.00",
            yes_total_cost_dollars: "0.033300",
            no_total_cost_dollars: "0.000000",
            revenue: 37,
            fee_cost: "0.002123",
            settled_time: "2026-09-12T03:00:00Z",
          },
        ],
      }),
    ),
  });
  const [settlement] = await client.getSettlements();
  assert.equal(settlement!.yesQuantity, 0.37);
  assert.equal(settlement!.revenueMicros, 370_000);
  assert.equal(settlement!.yesCostMicros, 33_300);
  assert.equal(settlement!.payoutPrice, 10_000);
});
test("process throttle spaces clients together, prioritizes queued writes and signs after waiting", async () => {
  const seen: { method: string; at: number; timestamp?: number }[] = [];
  const transport = mock((_url, init) => {
    const at = Date.now();
    const headers = init.headers as Record<string, string>;
    seen.push({
      method: init.method!,
      at,
      timestamp: Number(headers["KALSHI-ACCESS-TIMESTAMP"]),
    });
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body));
      return response(
        {
          order_id: body.client_order_id,
          client_order_id: body.client_order_id,
          fill_count: "0.00",
          remaining_count: "0.00",
          ts_ms: at,
        },
        201,
      );
    }
    return response({ exchange_active: true, trading_active: true });
  });
  // Leave the default throttle enabled for this test; mocked transport never reaches Kalshi.
  const first = new KalshiClient({ fetch: transport });
  const second = new KalshiClient({ fetch: transport });
  const writer = new KalshiClient({
    ...credentials,
    now: Date.now,
    liveEnabled: true,
    fetch: transport,
  });
  await first.getExchangeStatus();
  const queuedAt = Date.now();
  await Promise.all([
    first.getExchangeStatus(),
    second.getExchangeStatus(),
    writer.submitOrder({
      ...input,
      clientOrderId: "priority-a",
      fee: { ...fee, observedAt: queuedAt },
    }),
    writer.submitOrder({
      ...input,
      clientOrderId: "priority-b",
      fee: { ...fee, observedAt: queuedAt },
    }),
  ]);
  assert.equal(seen.length, 5);
  assert.equal(seen[1]!.method, "POST");
  for (let i = 1; i < seen.length; i++)
    assert.ok(
      seen[i]!.at - seen[i - 1]!.at >= 120,
      "dispatches must be spaced across clients",
    );
  const writes = seen.filter((s) => s.method === "POST");
  assert.ok(
    writes[1]!.at - writes[0]!.at >= 245,
    "writes must remain below four per second",
  );
  assert.ok(
    writes[0]!.timestamp! - queuedAt >= 100,
    "authentication is signed after the throttle wait",
  );
});
test("saved order expiring in the shared dispatch queue is rejected before any mutation request", async () => {
  let writes = 0;
  const transport = mock((_url, init) => {
    if (init.method === "POST") writes++;
    return response({ exchange_active: true, trading_active: true });
  });
  const reader = new KalshiClient({ fetch: transport });
  const writer = new KalshiClient({
    ...credentials,
    now: Date.now,
    liveEnabled: true,
    fetch: transport,
  });
  await reader.getExchangeStatus();
  const requestedAt = Date.now();
  await assert.rejects(
    writer.submitOrder({
      ...input,
      fee: { ...fee, observedAt: requestedAt },
      validUntil: requestedAt + 50,
    }),
    (error: unknown) =>
      error instanceof KalshiApiError &&
      error.status === 400 &&
      !error.ambiguous &&
      /expired before submission/.test(error.message),
  );
  assert.ok(
    Date.now() > requestedAt + 50,
    "the expiry was reached while waiting to dispatch",
  );
  assert.equal(writes, 0);
});
