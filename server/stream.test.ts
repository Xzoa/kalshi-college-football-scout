import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { constants, generateKeyPairSync, verify } from "node:crypto";
import test from "node:test";
import { KalshiClient, KalshiApiError } from "./kalshi.js";
import { KalshiPriceStream, STREAM_MAX_MARKETS, type StreamSocket } from "./stream.js";

const A = "KXNCAAFGAME-26SEP12AAA-AAA";
const B = "KXNCAAFGAME-26SEP12BBB-BBB";
class FakeSocket extends EventEmitter implements StreamSocket {
  sent: { id: number; cmd: string; params: Record<string, unknown> }[] = [];
  pings: string[] = [];
  terminated = false;
  send(text: string) { this.sent.push(JSON.parse(text)); }
  ping(text: string) { this.pings.push(text); }
  terminate() { this.terminated = true; this.emit("close"); }
  message(message: unknown) { this.emit("message", Buffer.from(JSON.stringify(message))); }
  pong(text = this.pings.at(-1)!) { this.emit("pong", Buffer.from(text)); }
}
async function harness(credentials = true) {
  let now = Date.parse("2026-09-12T12:00:00Z");
  let sequence = 0;
  const timers: { at: number; sequence: number; run: () => void; canceled: boolean }[] = [];
  const sockets: FakeSocket[] = [];
  const headers: Record<string, string>[] = [];
  let authentications = 0;
  const callbacks: string[] = [];
  let statuses = 0;
  const feed = new KalshiPriceStream({
    client: {
      hasCredentials: credentials,
      websocketAuthentication: async () => {
        authentications++;
        return { url: "wss://example.invalid/trade-api/ws/v2", headers: { signature: String(now) } };
      },
    },
    createSocket: (_url, signed) => { const socket = new FakeSocket(); sockets.push(socket); headers.push(signed); return socket; },
    now: () => now,
    random: () => 1,
    onBook: ticker => callbacks.push(ticker),
    onStatus: () => statuses++,
    schedule: (run, delay) => {
      const timer = { at: now + delay, sequence: sequence++, run, canceled: false };
      timers.push(timer);
      return () => { timer.canceled = true; };
    },
  });
  const advance = async (milliseconds: number) => {
    const end = now + milliseconds;
    for (;;) {
      const next = timers.filter(t => !t.canceled && t.at <= end).sort((a, b) => a.at - b.at || a.sequence - b.sequence)[0];
      if (!next) break;
      next.canceled = true; now = next.at; next.run(); await Promise.resolve();
    }
    now = end;
    await Promise.resolve();
  };
  const subscribe = (socket = sockets.at(-1)!, tickers = [A], sid = 7) => {
    socket.emit("open");
    socket.pong();
    socket.message({ id: socket.sent.at(-1)!.id, type: "subscribed", msg: { channel: "orderbook_delta", sid } });
    tickers.forEach((ticker, index) => snapshot(socket, ticker, index + 2, sid));
  };
  const snapshot = (socket = sockets.at(-1)!, ticker = A, seq = 2, sid = 7, overrides = {}) => socket.message({
    type: "orderbook_snapshot", sid, seq,
    msg: { market_ticker: ticker, yes_dollars_fp: [["0.0800", "10.25"]], no_dollars_fp: [["0.9000", "20.00"]], ...overrides },
  });
  const delta = (overrides = {}, seq = 3, socket = sockets.at(-1)!, sid = 7) => socket.message({
    type: "orderbook_delta", sid, seq,
    msg: { market_ticker: A, price_dollars: "0.0800", delta_fp: "-0.25", side: "yes", ts_ms: now, ...overrides },
  });
  return { feed, sockets, headers, callbacks, advance, subscribe, snapshot, delta,
    now: () => now, jump: (milliseconds: number) => { now += milliseconds; },
    authCount: () => authentications, statuses: () => statuses };
}

test("without credentials streaming stays disabled and never connects", async () => {
  const h = await harness(false);
  h.feed.setMarkets([A]); await h.advance(60_000);
  assert.equal(h.authCount(), 0);
  assert.equal(h.feed.getStatus().state, "disabled");
  assert.equal(h.feed.getBook(A), null);
});
test("fixed-point snapshots and signed fractional deltas maintain exact YES bids and inverse NO asks", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0); h.subscribe();
  assert.deepEqual(h.feed.getBook(A)?.bids, [{ price: 800, quantity: 10.25 }]);
  assert.deepEqual(h.feed.getBook(A)?.asks, [{ price: 1000, quantity: 20 }]);
  h.delta(); h.delta({ price_dollars: "0.9250", delta_fp: "0.01", side: "no" }, 4);
  // This crossed quote invalidates the entire connection rather than manufacturing a fill.
  assert.equal(h.feed.getBook(A), null);
  assert.equal(h.feed.getStatus().state, "reconnecting");
  h.feed.stop();
});
test("fractional levels add and remove without floating point drift", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0); h.subscribe();
  for (let n = 0; n < 25; n++) h.delta({ delta_fp: "-0.01" }, n + 3);
  assert.deepEqual(h.feed.getBook(A)?.bids, [{ price: 800, quantity: 10 }]);
  h.delta({ delta_fp: "-10.00" }, 28);
  assert.deepEqual(h.feed.getBook(A)?.bids, []);
  h.delta({ price_dollars: "0.0999", delta_fp: "0.33", side: "yes" }, 29);
  assert.deepEqual(h.feed.getBook(A)?.bids, [{ price: 999, quantity: 0.33 }]);
  h.feed.stop();
});
test("sequence is shared across every market in a subscription", async () => {
  const h = await harness(); h.feed.setMarkets([A, B]); await h.advance(0); h.subscribe(undefined, [A, B]);
  h.delta({}, 4);
  h.delta({ market_ticker: B }, 5);
  assert.equal(h.feed.getBook(A)?.bids[0].quantity, 10);
  assert.equal(h.feed.getBook(B)?.bids[0].quantity, 10);
  h.feed.stop();
});
for (const [name, mutate] of [
  ["sequence gap", (h: Awaited<ReturnType<typeof harness>>) => h.delta({}, 4)],
  ["duplicate sequence", (h: Awaited<ReturnType<typeof harness>>) => { h.delta(); h.delta(); }],
  ["negative level", (h: Awaited<ReturnType<typeof harness>>) => h.delta({ delta_fp: "-10.26" })],
  ["unsupported quantity precision", (h: Awaited<ReturnType<typeof harness>>) => h.delta({ delta_fp: "0.001" })],
  ["missing source timestamp", (h: Awaited<ReturnType<typeof harness>>) => h.delta({ ts_ms: undefined })],
  ["old source timestamp", (h: Awaited<ReturnType<typeof harness>>) => h.delta({ ts_ms: h.now() - 5001 })],
  ["future source timestamp", (h: Awaited<ReturnType<typeof harness>>) => h.delta({ ts_ms: h.now() + 1001 })],
  ["unknown market", (h: Awaited<ReturnType<typeof harness>>) => h.delta({ market_ticker: B })],
  ["unknown side", (h: Awaited<ReturnType<typeof harness>>) => h.delta({ side: "bid" })],
  ["server rejection", (h: Awaited<ReturnType<typeof harness>>) => h.sockets[0].message({ type: "error", msg: { code: 7 } })],
] as const) {
  test(`${name} invalidates books immediately and reconnects`, async () => {
    const h = await harness(); h.feed.setMarkets([A]); await h.advance(0); h.subscribe();
    mutate(h);
    assert.equal(h.feed.getBook(A), null);
    assert.equal(h.feed.getStatus().state, "reconnecting");
    assert.equal(h.sockets[0].terminated, true);
    h.feed.stop();
  });
}
test("snapshots must precede deltas and cannot silently replace a valid book", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0);
  const socket = h.sockets[0]; socket.emit("open"); socket.pong();
  socket.message({ id: 1, type: "subscribed", msg: { channel: "orderbook_delta", sid: 7 } });
  h.delta({}, 2); assert.equal(h.feed.getBook(A), null);
  await h.advance(1000); h.subscribe(); h.snapshot();
  assert.equal(h.feed.getBook(A), null);
  h.feed.stop();
});
test("an initial book needs a matching timely client pong before use", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0);
  const socket = h.sockets[0]; socket.emit("open");
  socket.message({ id: 1, type: "subscribed", msg: { channel: "orderbook_delta", sid: 7 } }); h.snapshot();
  assert.equal(h.feed.getBook(A), null);
  socket.pong("heartbeat"); assert.equal(h.feed.getBook(A), null);
  socket.pong(); assert.ok(h.feed.getBook(A));
  h.feed.stop();
});
test("matching pongs preserve a quiet coherent book but do not emit repeated price callbacks", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0); h.subscribe();
  const first = h.feed.getBook(A)!.observedAt; const callbacks = h.callbacks.length;
  for (let n = 0; n < 5; n++) { await h.advance(2000); h.sockets[0].pong(); }
  assert.equal(h.feed.getBook(A)!.observedAt, first + 10_000);
  assert.equal(h.callbacks.length, callbacks);
  h.feed.stop();
});
test("unmatched heartbeat cannot preserve health and timeout cannot expose a stale book", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0); h.subscribe();
  await h.advance(2000); h.sockets[0].pong("unsolicited"); await h.advance(3100);
  assert.equal(h.feed.getBook(A), null); // even before the next watchdog tick
  await h.advance(900); assert.equal(h.feed.getStatus().state, "reconnecting");
  h.feed.stop();
});
test("sleep/event-loop delay invalidates even when a queued pong arrives", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0); h.subscribe();
  await h.advance(2000); h.jump(7000);
  assert.equal(h.feed.getBook(A), null);
  h.sockets[0].pong(); assert.equal(h.feed.getStatus().state, "reconnecting");
  h.feed.stop();
});
test("disconnect invalidates all books; reconnect signs afresh and ignores late old-socket messages", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0); h.subscribe();
  const old = h.sockets[0]; old.emit("close");
  assert.equal(h.feed.getBook(A), null);
  await h.advance(1000);
  assert.equal(h.authCount(), 2); assert.notEqual(h.headers[0].signature, h.headers[1].signature);
  h.subscribe(); const before = h.feed.getBook(A);
  h.delta({ delta_fp: "99999" }, 3, old);
  assert.deepEqual(h.feed.getBook(A), before); h.feed.stop();
});
test("subscription changes debounce, clear access, require new snapshots, and ignore retired sid traffic", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0); h.subscribe();
  const socket = h.sockets[0];
  h.feed.setMarkets([B]); h.feed.setMarkets([A, B]);
  assert.equal(h.feed.getBook(A), null);
  h.delta(); // old subscription remains sequential while its replacement is pending
  await h.advance(2000); socket.pong();
  assert.deepEqual(socket.sent.map(s => s.cmd), ["subscribe", "unsubscribe", "subscribe"]);
  assert.equal(h.feed.getBook(A), null);
  socket.message({ id: socket.sent.at(-1)!.id, type: "subscribed", msg: { channel: "orderbook_delta", sid: 8 } });
  h.snapshot(socket, A, 2, 8); h.snapshot(socket, B, 3, 8);
  assert.ok(h.feed.getBook(B));
  h.delta({}, 999, socket, 7); assert.ok(h.feed.getBook(A));
  h.feed.setMarkets([B, A]); await h.advance(300); assert.equal(socket.sent.length, 3);
  h.feed.stop();
});
test("bounded exponential backoff and stop prevent connection storms", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0);
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    const count = h.sockets.length;
    h.sockets.at(-1)!.emit("error", new Error("secret must not appear in status"));
    assert.doesNotMatch(h.feed.getStatus().message, /secret/);
    await h.advance(delay - 1); assert.equal(h.sockets.length, count);
    await h.advance(1); assert.equal(h.sockets.length, count + 1);
  }
  h.feed.stop(); const count = h.sockets.length; await h.advance(300_000);
  h.feed.setMarkets([B]); assert.equal(h.sockets.length, count);
});
test("market count and ticker limits reject unbounded subscriptions", async () => {
  const h = await harness();
  assert.throws(() => h.feed.setMarkets(Array.from({ length: STREAM_MAX_MARKETS + 1 }, (_, n) => `MARKET-${n}`)));
  assert.throws(() => h.feed.setMarkets(["bad\nheader"]));
  h.feed.setMarkets([A]); await h.advance(0); h.subscribe(); h.feed.setMarkets([]);
  assert.equal(h.feed.getStatus().state, "idle"); assert.equal(h.feed.getBook(A), null); h.feed.stop();
});
test("missing snapshots time out even with healthy heartbeat pongs", async () => {
  const h = await harness(); h.feed.setMarkets([A, B]); await h.advance(0);
  const socket = h.sockets[0]; socket.emit("open"); socket.pong();
  socket.message({ id: 1, type: "subscribed", msg: { channel: "orderbook_delta", sid: 7 } });
  h.snapshot(socket, A);
  for (let n = 0; n < 5; n++) { await h.advance(2000); socket.pong(); }
  await h.advance(1000);
  assert.equal(h.feed.getStatus().state, "reconnecting");
  assert.equal(h.feed.getBook(A), null); h.feed.stop();
});
test("a changed watchlist cannot keep an unacknowledged subscription alive indefinitely", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0);
  const socket = h.sockets[0]; socket.emit("open"); socket.pong();
  h.feed.setMarkets([B]);
  for (let n = 0; n < 5; n++) { await h.advance(2000); socket.pong(); }
  assert.equal(socket.sent.length, 1); // never overlap subscribe requests
  await h.advance(1000); assert.equal(h.feed.getStatus().state, "reconnecting"); h.feed.stop();
});
test("malformed frames and duplicate snapshot levels fail closed", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0); h.subscribe();
  h.sockets[0].emit("message", Buffer.from("{not-json"));
  assert.equal(h.feed.getBook(A), null);
  await h.advance(1000);
  const socket = h.sockets[1]; socket.emit("open"); socket.pong();
  socket.message({ id: socket.sent.at(-1)!.id, type: "subscribed", msg: { channel: "orderbook_delta", sid: 7 } });
  h.snapshot(socket, A, 2, 7, { yes_dollars_fp: [["0.0800", "1.00"], ["0.0800", "2.00"]] });
  assert.equal(h.feed.getBook(A), null); h.feed.stop();
});
test("returned books are copies and backward source timestamps cannot overwrite coherent prices", async () => {
  const h = await harness(); h.feed.setMarkets([A]); await h.advance(0); h.subscribe();
  h.feed.getBook(A)!.bids[0].quantity = 999;
  assert.equal(h.feed.getBook(A)!.bids[0].quantity, 10.25);
  h.delta();
  h.delta({ ts_ms: h.now() - 1 }, 4);
  assert.equal(h.feed.getBook(A), null); h.feed.stop();
});

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
test("WebSocket handshake uses fresh RSA-PSS headers for the fixed official path and environment", async () => {
  let now = 1_800_000_000_000;
  const client = new KalshiClient({ keyId: "test", privateKeyPem: pem, now: () => now, environment: "demo" });
  const first = await client.websocketAuthentication(); now += 1000;
  const second = await client.websocketAuthentication();
  assert.equal(first.url, "wss://external-api-ws.demo.kalshi.co/trade-api/ws/v2");
  assert.notEqual(first.headers["KALSHI-ACCESS-TIMESTAMP"], second.headers["KALSHI-ACCESS-TIMESTAMP"]);
  assert.ok(verify("sha256", Buffer.from(second.headers["KALSHI-ACCESS-TIMESTAMP"] + "GET/trade-api/ws/v2"), {
    key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
  }, Buffer.from(second.headers["KALSHI-ACCESS-SIGNATURE"], "base64")));
  await assert.rejects(new KalshiClient().websocketAuthentication(), /not configured/);
});
test("last-moment validation blocks a send invalidated during asynchronous authentication", async () => {
  const now = Date.now(); let coherent = true; let requests = 0;
  const client = new KalshiClient({ keyId: "test", privateKeyPem: pem, liveEnabled: true, now: () => now,
    minRequestIntervalMs: 0, fetch: async () => { requests++; throw new Error("Must not submit"); } });
  const order = client.submitOrder({ ticker: A, action: "buy", quantity: 1, price: 800,
    clientOrderId: "scout-test", priceRanges: [{ start: 0, end: 10_000, step: 100 }],
    fee: { known: true, type: "quadratic", multiplier: 1, observedAt: now }, validateBeforeSubmit: () => coherent });
  coherent = false;
  await assert.rejects(order, (error: unknown) => error instanceof KalshiApiError && error.status === 400 && !error.ambiguous);
  assert.equal(requests, 0);
});
