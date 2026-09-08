import WebSocket from "ws";
import { parseFixed, parsePrice, type KalshiClient, type OrderBook } from "./kalshi.js";

/** Official protocol verified 2026-09-08:
 * https://docs.kalshi.com/websockets/orderbook-updates
 * https://docs.kalshi.com/websockets/connection-keep-alive
 * https://docs.kalshi.com/getting_started/quick_start_websockets
 * A stream is read-only. Orders and account reconciliation remain in the REST adapter.
 */
export interface StreamSocket {
  on(event: "open", listener: () => void): unknown;
  on(event: "message", listener: (data: Buffer) => void): unknown;
  on(event: "pong", listener: (data: Buffer) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  send(data: string): void;
  ping(data: string): void;
  terminate(): void;
}
export interface StreamStatus {
  state: "disabled" | "idle" | "connecting" | "syncing" | "live" | "reconnecting" | "stopped";
  message: string;
  subscribedMarkets: number;
  readyMarkets: number;
  lastMessageAt: number | null;
  reconnects: number;
}
export interface PriceStream {
  setMarkets(tickers: string[]): void;
  getBook(ticker: string): OrderBook | null;
  getStatus(): StreamStatus;
  stop(): void;
}
export interface KalshiPriceStreamOptions {
  client: Pick<KalshiClient, "hasCredentials" | "websocketAuthentication">;
  onBook?: (ticker: string) => void;
  onStatus?: () => void;
  /** Dependencies for deterministic offline tests. */
  createSocket?: (url: string, headers: Record<string, string>) => StreamSocket;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => () => void;
  random?: () => number;
}
interface StoredBook {
  yes: Map<number, number>; // integer hundredths of contracts
  no: Map<number, number>;
  observedAt: number;
  sourceAt: number | null;
}
type Json = Record<string, unknown>;
function record(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid stream message.");
  return value as Json;
}
function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid stream sequence.");
  return value;
}
function levels(value: unknown): Map<number, number> {
  if (value === null) return new Map();
  if (!Array.isArray(value)) throw new Error("Missing fixed-point book.");
  const result = new Map<number, number>();
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 2) throw new Error("Invalid level.");
    const price = parsePrice(item[0]);
    const quantity = parseFixed(item[1], 2);
    if (result.has(price)) throw new Error("Duplicate book level.");
    result.set(price, quantity);
  }
  return result;
}
function asBook(book: StoredBook, observedAt: number): OrderBook {
  const bids = [...book.yes].filter(([p, q]) => p > 0 && p < 10_000 && q > 0)
    .map(([price, q]) => ({ price, quantity: q / 100 })).sort((a, b) => b.price - a.price);
  const asks = [...book.no].filter(([p, q]) => p > 0 && p < 10_000 && q > 0)
    .map(([price, q]) => ({ price: 10_000 - price, quantity: q / 100 })).sort((a, b) => a.price - b.price);
  if (bids[0] && asks[0] && bids[0].price > asks[0].price)
    throw new Error("Crossed stream order book.");
  return { bids, asks, observedAt, valid: true };
}

const HEALTH_MS = 6_000;
const PONG_DEADLINE_MS = 3_000;
const SNAPSHOT_DEADLINE_MS = 10_000;
const SOURCE_MAX_LAG_MS = 5_000;
export const STREAM_MAX_MARKETS = 500;

export class KalshiPriceStream implements PriceStream {
  private readonly now: () => number;
  private readonly schedule: NonNullable<KalshiPriceStreamOptions["schedule"]>;
  private readonly createSocket: NonNullable<KalshiPriceStreamOptions["createSocket"]>;
  private socket: StreamSocket | null = null;
  private desired: string[] = [];
  private subscribed: string[] = [];
  private books = new Map<string, StoredBook>();
  private state: StreamStatus["state"];
  private message: string;
  private generation = 0;
  private command = 0;
  private subscriptionCommand = 0;
  private sid: number | null = null;
  private retiredSids = new Set<number>();
  private sequence: number | null = null;
  private lastMessageAt: number | null = null;
  private lastHealthyPongAt: number | null = null;
  private pendingPing: { token: string; at: number } | null = null;
  private lastSubscriptionAt = -Infinity;
  private connectedAt = 0;
  private lastWatchdogAt = 0;
  private reconnects = 0;
  private failures = 0;
  private retryTimer: (() => void) | null = null;
  private updateTimer: (() => void) | null = null;
  private watchdogTimer: (() => void) | null = null;
  constructor(private readonly options: KalshiPriceStreamOptions) {
    this.now = options.now ?? Date.now;
    this.schedule = options.schedule ?? ((callback, delay) => {
      const timer = setTimeout(callback, delay);
      timer.unref();
      return () => clearTimeout(timer);
    });
    this.createSocket = options.createSocket ?? ((url, headers) => new WebSocket(url, {
      headers, handshakeTimeout: 10_000, maxPayload: 4 * 1024 * 1024,
      perMessageDeflate: false,
    }));
    this.state = options.client.hasCredentials ? "idle" : "disabled";
    this.message = options.client.hasCredentials
      ? "Streaming is ready when games are selected."
      : "Add Kalshi API credentials for streaming. Public price checks remain available.";
  }
  setMarkets(tickers: string[]): void {
    if (this.state === "stopped") return;
    const selected = [...new Set(tickers)];
    if (selected.length > STREAM_MAX_MARKETS || selected.some(t => !/^[A-Z0-9-]{1,150}$/.test(t)))
      throw new Error(`Streaming accepts up to ${STREAM_MAX_MARKETS} valid market tickers.`);
    // Preserve caller priority when selecting markets, but order does not change a subscription.
    selected.sort();
    if (selected.join("\n") === this.desired.join("\n")) return;
    this.desired = selected;
    if (!this.options.client.hasCredentials) return;
    if (!selected.length) {
      this.disconnect();
      this.status("idle", "Streaming is ready when games are selected.");
      return;
    }
    if (!this.socket && !this.retryTimer && this.state !== "connecting") {
      void this.connect();
    } else if (this.socket && this.state !== "connecting") {
      this.status("syncing", "Refreshing the selected games’ price books.");
      this.queueSubscription();
    }
  }
  getBook(ticker: string): OrderBook | null {
    const now = this.now();
    const book = this.books.get(ticker);
    if (!book || now < book.observedAt || !this.socket || this.sid === null || this.sequence === null ||
        this.lastHealthyPongAt === null || now < this.lastHealthyPongAt ||
        now - this.lastHealthyPongAt > HEALTH_MS ||
        now - this.lastWatchdogAt > HEALTH_MS ||
        (this.pendingPing && now - this.pendingPing.at > PONG_DEADLINE_MS) ||
        !this.desired.includes(ticker) || this.updateTimer) return null;
    // A matched, promptly returned client ping proves transport health for an unchanged
    // coherent book. Unsolicited pong/server heartbeat/JSON messages never refresh it.
    return asBook(book, Math.max(book.observedAt, this.lastHealthyPongAt));
  }
  getStatus(): StreamStatus {
    const readyMarkets = this.desired.reduce((n, ticker) => n + Number(this.getBook(ticker) !== null), 0);
    return {
      state: this.state === "live" && !readyMarkets ? "syncing" : this.state,
      message: this.message,
      subscribedMarkets: this.subscribed.length,
      readyMarkets,
      lastMessageAt: this.lastMessageAt,
      reconnects: this.reconnects,
    };
  }
  stop(): void {
    this.disconnect();
    this.desired = [];
    this.status("stopped", "Streaming is stopped.");
  }
  private status(state: StreamStatus["state"], message: string): void {
    const changed = state !== this.state || message !== this.message;
    this.state = state;
    this.message = message;
    if (changed) this.options.onStatus?.();
  }
  private disconnect(): void {
    this.generation++;
    this.retryTimer?.(); this.retryTimer = null;
    this.updateTimer?.(); this.updateTimer = null;
    this.watchdogTimer?.(); this.watchdogTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.books.clear();
    this.subscribed = [];
    this.sid = this.sequence = null;
    this.retiredSids.clear();
    this.lastHealthyPongAt = null;
    this.pendingPing = null;
    socket?.terminate();
  }
  private fail(message: string): void {
    if (this.state === "stopped" || !this.desired.length) return;
    this.disconnect();
    this.failures++;
    this.reconnects++;
    this.status("reconnecting", message + " Using public price checks while reconnecting.");
    const base = Math.min(30_000, 1_000 * 2 ** Math.min(this.failures - 1, 5));
    const random = Math.max(0, Math.min(1, this.options.random?.() ?? Math.random()));
    this.retryTimer = this.schedule(() => {
      this.retryTimer = null;
      void this.connect();
    }, Math.round(base * (0.8 + random * 0.2)));
  }
  private async connect(): Promise<void> {
    if (!this.desired.length || this.state === "stopped" || !this.options.client.hasCredentials) return;
    const generation = ++this.generation;
    this.status("connecting", "Connecting to Kalshi’s streaming prices.");
    try {
      // Fresh signature on every attempt, including after a failed handshake.
      const auth = await this.options.client.websocketAuthentication();
      if (generation !== this.generation || !this.desired.length) return;
      const socket = this.createSocket(auth.url, auth.headers);
      this.socket = socket;
      const current = () => generation === this.generation && socket === this.socket;
      socket.on("open", () => {
        if (!current()) return;
        this.connectedAt = this.lastWatchdogAt = this.now();
        this.status("syncing", "Waiting for complete streaming price books.");
        this.replaceSubscription();
        this.sendPing();
        this.watchdog();
      });
      socket.on("message", data => {
        if (!current()) return;
        try { this.receive(JSON.parse(data.toString())); }
        catch { this.fail("Streaming prices lost continuity or arrived late."); }
      });
      socket.on("pong", data => {
        if (!current() || !this.pendingPing || data.toString() !== this.pendingPing.token) return;
        const now = this.now();
        if (now < this.pendingPing.at || now - this.pendingPing.at > PONG_DEADLINE_MS) {
          this.fail("The streaming connection is delayed."); return;
        }
        const firstHealthConfirmation = this.lastHealthyPongAt === null;
        this.pendingPing = null;
        this.lastHealthyPongAt = now;
        if (firstHealthConfirmation) this.updateReadyStatus();
      });
      socket.on("error", () => { if (current()) this.fail("The streaming connection is unavailable."); });
      socket.on("close", () => { if (current()) this.fail("The streaming connection closed."); });
    } catch {
      if (generation === this.generation)
        this.fail("Kalshi streaming could not authenticate or connect.");
    }
  }
  private queueSubscription(): void {
    if (this.updateTimer) return;
    this.updateTimer = this.schedule(() => {
      this.updateTimer = null;
      // Do not send overlapping subscription commands while acknowledgement is pending.
      if (this.sid === null && this.subscriptionCommand) {
        this.queueSubscription();
        return;
      }
      this.replaceSubscription();
    }, Math.max(300, 2_000 - (this.now() - this.lastSubscriptionAt)));
  }
  private replaceSubscription(): void {
    if (!this.socket) return;
    try {
      if (this.sid !== null) {
        this.retiredSids.add(this.sid);
        this.socket.send(JSON.stringify({ id: ++this.command, cmd: "unsubscribe", params: { sids: [this.sid] } }));
      }
      this.sid = this.sequence = null;
      this.books.clear();
      this.subscribed = [...this.desired];
      this.lastSubscriptionAt = this.now();
      this.subscriptionCommand = ++this.command;
      this.socket.send(JSON.stringify({ id: this.subscriptionCommand, cmd: "subscribe", params: {
        channels: ["orderbook_delta"], market_tickers: this.subscribed,
      } }));
    } catch { this.fail("The streaming subscription could not be refreshed."); }
  }
  private sendPing(): void {
    if (!this.socket || this.pendingPing) return;
    const at = this.now();
    this.pendingPing = { token: `scout-${this.generation}-${at}`, at };
    try { this.socket.ping(this.pendingPing.token); }
    catch { this.fail("The streaming connection stopped responding."); }
  }
  private watchdog(): void {
    if (!this.socket) return;
    const now = this.now();
    if (now < this.lastWatchdogAt || now - this.lastWatchdogAt > HEALTH_MS ||
        (this.pendingPing && now - this.pendingPing.at > PONG_DEADLINE_MS)) {
      this.fail("The streaming connection is delayed."); return;
    }
    this.lastWatchdogAt = now;
    if ((this.sid === null || !this.updateTimer) && this.books.size < this.subscribed.length &&
        now - this.lastSubscriptionAt > SNAPSHOT_DEADLINE_MS) {
      this.fail("Kalshi did not send complete streaming price books."); return;
    }
    if (!this.pendingPing && (this.lastHealthyPongAt === null || now - this.lastHealthyPongAt >= 2_000))
      this.sendPing();
    // A connection must remain healthy for a minute before resetting backoff.
    if (this.books.size && now - this.connectedAt >= 60_000) this.failures = 0;
    if (this.socket) this.watchdogTimer = this.schedule(() => this.watchdog(), 1_000);
  }
  private updateReadyStatus(): void {
    const ready = this.desired.filter(t => this.getBook(t));
    if (ready.length) {
      this.status("live", "Streaming prices are connected.");
      for (const ticker of ready) this.options.onBook?.(ticker);
    }
  }
  private sourceTime(msg: Json, required: boolean): number | null {
    const numeric = msg.ts_ms === undefined ? null : integer(msg.ts_ms);
    const text = msg.ts === undefined ? null : typeof msg.ts === "string" ? Date.parse(msg.ts) : NaN;
    if ((text !== null && !Number.isFinite(text)) ||
        (numeric !== null && text !== null && Math.abs(numeric - text) > 1_000))
      throw new Error("Invalid source time.");
    const at = numeric ?? text;
    if (required && at === null) throw new Error("Missing delta source time.");
    if (at !== null && (at <= 0 || this.now() - at > SOURCE_MAX_LAG_MS || at - this.now() > 1_000))
      throw new Error("Delayed source data.");
    return at;
  }
  private receive(value: unknown): void {
    const message = record(value);
    if (message.type === "error") throw new Error("Stream server rejected request.");
    if (message.type === "subscribed") {
      const msg = record(message.msg);
      if (message.id !== this.subscriptionCommand || msg.channel !== "orderbook_delta" || this.sid !== null)
        throw new Error("Unexpected subscription acknowledgement.");
      this.sid = integer(msg.sid);
      if (this.retiredSids.has(this.sid)) throw new Error("Reused stream subscription ID.");
      this.lastMessageAt = this.now();
      return;
    }
    if (typeof message.sid === "number" && this.retiredSids.has(message.sid)) return;
    if (message.type === "unsubscribed") throw new Error("Active subscription ended.");
    if (message.sid !== this.sid || this.sid === null) throw new Error("Unexpected stream subscription.");
    const seq = integer(message.seq);
    if (this.sequence !== null && seq !== this.sequence + 1) throw new Error("Missing stream sequence.");
    this.sequence = seq;
    if (message.type === "ok") { this.lastMessageAt = this.now(); return; }
    if (message.type !== "orderbook_snapshot" && message.type !== "orderbook_delta")
      throw new Error("Unexpected streaming payload.");
    const msg = record(message.msg);
    const ticker = msg.market_ticker;
    if (typeof ticker !== "string" || !this.subscribed.includes(ticker))
      throw new Error("Unexpected market in stream.");
    // Continue checking sequence during the brief debounce, but never expose these books.
    const sourceAt = this.sourceTime(msg, message.type === "orderbook_delta");
    const previous = this.books.get(ticker);
    if (sourceAt !== null && previous?.sourceAt !== null && previous?.sourceAt !== undefined && sourceAt < previous.sourceAt)
      throw new Error("Source time moved backwards.");
    if (message.type === "orderbook_snapshot") {
      if (previous || this.now() - this.lastSubscriptionAt > SNAPSHOT_DEADLINE_MS)
        throw new Error("Unexpected or delayed snapshot.");
      const book = { yes: levels(msg.yes_dollars_fp), no: levels(msg.no_dollars_fp), observedAt: this.now(), sourceAt };
      asBook(book, book.observedAt);
      this.books.set(ticker, book);
    } else {
      if (!previous) throw new Error("Delta before snapshot.");
      const side = msg.side === "yes" ? previous.yes : msg.side === "no" ? previous.no : null;
      if (!side) throw new Error("Invalid book side.");
      const price = parsePrice(msg.price_dollars);
      const quantity = (side.get(price) ?? 0) + parseFixed(msg.delta_fp, 2, true);
      if (!Number.isSafeInteger(quantity) || quantity < 0) throw new Error("Invalid book quantity.");
      if (quantity) side.set(price, quantity); else side.delete(price);
      previous.observedAt = this.now();
      previous.sourceAt = sourceAt;
      asBook(previous, previous.observedAt);
    }
    this.lastMessageAt = this.now();
    if (this.getBook(ticker)) {
      this.status("live", "Streaming prices are connected.");
      this.options.onBook?.(ticker);
    }
  }
}
