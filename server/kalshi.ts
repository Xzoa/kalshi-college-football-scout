import { constants, createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** Verified against Kalshi's official v3.29 docs and public responses 2026-09-08.
 * API: https://docs.kalshi.com/api-reference/orders/create-order-v2
 * Auth: https://docs.kalshi.com/getting_started/api_keys
 * Prices: https://docs.kalshi.com/getting_started/orderbook_responses
 * Fees: https://docs.kalshi.com/getting_started/fee_rounding
 * This adapter does not retry mutations: an uncertain response MUST be reconciled.
 */
export const COLLEGE_FOOTBALL_SERIES = "KXNCAAFGAME";
export const KALSHI_PRODUCTION_URL =
  "https://external-api.kalshi.com/trade-api/v2";
export const KALSHI_DEMO_URL =
  "https://external-api.demo.kalshi.co/trade-api/v2";
type Json = Record<string, unknown>;
export interface BookLevel {
  price: number;
  quantity: number;
}
export interface OrderBook {
  bids: BookLevel[];
  asks: BookLevel[];
  observedAt: number;
  valid: boolean;
}
export interface PriceRange {
  start: number;
  end: number;
  step: number;
}
export interface Clock {
  status:
    | "pregame"
    | "in_progress"
    | "halftime"
    | "final"
    | "postponed"
    | "cancelled"
    | "unknown";
  period: number | null;
  secondsRemaining: number | null;
  observedAt: number;
  reliable: boolean;
  sourceUpdatedAt: number | null;
  reason?: string;
}
export interface FeeMetadata {
  known: boolean;
  type: string;
  multiplier: number;
  observedAt: number;
  reason?: string;
}
export interface KalshiGame {
  id: string;
  eventTicker: string;
  marketTicker: string;
  title: string;
  team: string;
  kickoffAt: number;
  milestoneId: string | null;
  clock: Clock;
  marketOpen: boolean;
  priceRanges: PriceRange[];
  fee: FeeMetadata;
  indicativeAsk: number | null;
  indicativeBid: number | null;
  /** Last executed YES price, never an executable bid. Market snapshots do not expose its trade time. */
  lastTradePrice?: number | null;
  /** Null unless populated from a timestamped public trade; updated_time is not a trade timestamp. */
  lastTradeAt?: number | null;
  result: string;
  rules: string;
  url: string;
  settlementPrice?: number | null;
  settledAt?: number | null;
}
export interface KalshiFill {
  id: string;
  orderId: string;
  ticker: string;
  action: "buy" | "sell";
  quantity: number;
  quantityHundredths: number;
  price: number;
  feeMicros: number;
  costMicros: number;
  createdAt: number;
}
export interface KalshiPublicTrade {
  id: string;
  ticker: string;
  price: number;
  quantityHundredths: number;
  createdAt: number;
  isBlockTrade: boolean;
}
export interface KalshiOrder {
  id: string;
  clientOrderId: string;
  ticker: string;
  action: "buy" | "sell";
  status: "resting" | "canceled" | "executed";
  price: number;
  filledQuantity: number;
  remainingQuantity: number;
  initialQuantity: number;
  fillCostMicros: number;
  feeMicros: number;
  updatedAt: number;
}
export interface KalshiPosition {
  ticker: string;
  quantity: number;
  quantityHundredths: number;
  updatedAt: number;
}
export interface KalshiSettlement {
  id: string;
  ticker: string;
  eventTicker: string;
  result: "yes" | "no" | "scalar";
  yesQuantity: number;
  noQuantity: number;
  yesCostMicros: number;
  noCostMicros: number;
  revenueMicros: number;
  feeMicros: number;
  settledAt: number;
  payoutPrice: number | null;
}
export interface SubmitOrderInput {
  ticker: string;
  action: "buy" | "sell";
  quantity: number;
  price: number;
  clientOrderId: string;
  priceRanges: PriceRange[];
  fee?: FeeMetadata;
  /** Entries retain the previous IOC default; managed exit ladders explicitly request GTC. */
  timeInForce?: "immediate_or_cancel" | "good_till_canceled";
  postOnly?: boolean;
  /** Exchange expiry in Unix seconds, distinct from the local submission deadline below. GTC only. */
  expirationTime?: number;
  /** Absolute deadline for the quote/clock/entry decision; checked again after waiting for dispatch. */
  validUntil?: number;
  /** Last-moment stream continuity check, after authentication and request queueing. */
  validateBeforeSubmit?: () => boolean;
}
export interface SubmitOrderResult {
  orderId: string;
  clientOrderId: string;
  filledQuantity: number;
  remainingQuantity: number;
  processedAt: number;
  /** Only a summary. Fetch fills for exact per-fill accounting. */
  averageFillPrice: string | null;
  averageFeePaid: string | null;
}
export interface KalshiClientOptions {
  environment?: "production" | "demo";
  keyId?: string;
  privateKeyPath?: string;
  /** Test dependency; production should use an external privateKeyPath. */
  privateKeyPem?: string;
  repositoryPath?: string;
  liveEnabled?: boolean;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  timeoutMs?: number;
  clockMaxAgeMs?: number;
  /** Shared process dispatch spacing; defaults to 125ms. Set 0 only for mock transports. */
  minRequestIntervalMs?: number;
}

interface RequestSlot {
  interval: number;
  resolve: () => void;
}
/** Basic currently provides 200 read / 100 write tokens per second, with a
 * default 10-token request cost. Keep dispatches below that default capacity:
 * at most 8 total requests/sec and 4 writes/sec, across every client instance.
 * Endpoint overrides and other account programs can still cause 429; callers
 * must back off. https://docs.kalshi.com/getting_started/rate_limits
 */
class ProcessRequestThrottle {
  private reads: RequestSlot[] = [];
  private writes: RequestSlot[] = [];
  private lastDispatch = 0;
  private lastWrite = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  acquire(write: boolean, interval: number): Promise<void> {
    if (interval === 0) return Promise.resolve();
    return new Promise((resolve) => {
      (write ? this.writes : this.reads).push({ interval, resolve });
      // Re-evaluate when a write arrives so it need not wait behind queued reads.
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.pump();
    });
  }
  private pump(): void {
    const now = Date.now(); // independent of strategy / fixture clocks
    const write = this.writes[0];
    const read = this.reads[0];
    const writeAt = write
      ? Math.max(
          this.lastDispatch + write.interval,
          this.lastWrite + Math.max(250, write.interval),
        )
      : Infinity;
    const readAt = read ? this.lastDispatch + read.interval : Infinity;
    if (write && writeAt <= now) {
      this.writes.shift();
      this.lastWrite = this.lastDispatch = now;
      write.resolve();
    } else if (read && readAt <= now) {
      this.reads.shift();
      this.lastDispatch = now;
      read.resolve();
    } else {
      const nextAt = Math.min(writeAt, readAt);
      if (Number.isFinite(nextAt))
        this.timer = setTimeout(
          () => {
            this.timer = null;
            this.pump();
          },
          Math.max(1, nextAt - now),
        );
      return;
    }
    this.pump();
  }
}
const processRequestThrottle = new ProcessRequestThrottle();
export class KalshiApiError extends Error {
  status: number | null;
  ambiguous: boolean;
  retryable: boolean;
  constructor(message: string, status: number | null, ambiguous = false) {
    super(message);
    this.name = "KalshiApiError";
    this.status = status;
    this.ambiguous = ambiguous;
    this.retryable = status === null || status === 429 || status >= 500;
  }
}

function object(value: unknown, label = "response"): Json {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Invalid Kalshi ${label}.`);
  return value as Json;
}
function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`Invalid Kalshi ${label}.`);
  return value;
}
function string(value: unknown, label: string): string {
  if (typeof value !== "string" || !value)
    throw new Error(`Missing Kalshi ${label}.`);
  return value;
}
function date(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const n = Date.parse(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}
/** Exact parsing with no binary-float multiplication or silent truncation. */
export function parseFixed(
  value: unknown,
  decimals: number,
  allowNegative = false,
): number {
  if (typeof value !== "string" || !/^-?\d+(?:\.\d+)?$/.test(value))
    throw new Error("Invalid fixed-point decimal.");
  if (value.startsWith("-") && !allowNegative)
    throw new Error("Negative amount is not allowed.");
  const negative = value.startsWith("-");
  const [whole = "0", fraction = ""] = (
    negative ? value.slice(1) : value
  ).split(".");
  if (fraction.slice(decimals).replace(/0/g, ""))
    throw new Error("Unsupported decimal precision.");
  const scaled =
    BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt(fraction.slice(0, decimals).padEnd(decimals, "0") || "0");
  const result = Number(negative ? -scaled : scaled);
  if (!Number.isSafeInteger(result))
    throw new Error("Amount exceeds safe numeric range.");
  return result;
}
export function parsePrice(value: unknown): number {
  const p = parseFixed(value, 4);
  if (p < 0 || p > 10_000) throw new Error("Price is outside $0–$1.");
  return p;
}
export function formatPrice(price: number): string {
  if (!Number.isSafeInteger(price) || price < 0 || price > 10_000)
    throw new Error("Invalid price.");
  return `${Math.floor(price / 10_000)}.${String(price % 10_000).padStart(4, "0")}`;
}
function quantityHundredths(value: number): number {
  if (!Number.isFinite(value) || value <= 0)
    throw new Error("Quantity must be positive.");
  return parseFixed(String(value), 2);
}
function optionalPrice(value: unknown): number | null {
  try {
    return parsePrice(value);
  } catch {
    return null;
  }
}
export function isValidPrice(price: number, ranges: PriceRange[]): boolean {
  return (
    Number.isSafeInteger(price) &&
    price > 0 &&
    price < 10_000 &&
    ranges.some(
      (r) =>
        Number.isSafeInteger(r.start) &&
        Number.isSafeInteger(r.end) &&
        Number.isSafeInteger(r.step) &&
        r.step > 0 &&
        price >= r.start &&
        price <= r.end &&
        (price - r.start) % r.step === 0,
    )
  );
}
export function parseOrderbook(value: unknown, observedAt: number): OrderBook {
  const data = object(object(value).orderbook_fp, "fixed-point orderbook");
  function levels(raw: unknown, opposite = false): BookLevel[] {
    // Null is the documented representation of a side with no bids.
    if (raw === null) return [];
    return array(raw, "orderbook side")
      .map((row) => {
        if (!Array.isArray(row) || row.length !== 2)
          throw new Error("Invalid orderbook level.");
        const p = parsePrice(row[0]);
        const q = parseFixed(row[1], 2) / 100;
        return { price: opposite ? 10_000 - p : p, quantity: q };
      })
      .filter((row) => row.quantity > 0 && row.price > 0 && row.price < 10_000);
  }
  const bids = levels(data.yes_dollars).sort((a, b) => b.price - a.price);
  const asks = levels(data.no_dollars, true).sort((a, b) => a.price - b.price);
  // A crossed snapshot must not be used to claim a fill.
  if (bids[0] && asks[0] && bids[0].price > asks[0].price)
    throw new Error("Crossed Kalshi orderbook.");
  return { bids, asks, observedAt, valid: true };
}
export function unknownClock(
  now: number,
  reason = "Game clock has not been checked.",
): Clock {
  return {
    status: "unknown",
    period: null,
    secondsRemaining: null,
    observedAt: now,
    reliable: false,
    sourceUpdatedAt: null,
    reason,
  };
}
/** Real NCAAF responses verified: type=football_game, quarter, clock=MM:SS,
 * status=scheduled/closed and last_updated_ts (Unix seconds). Flexible JSON
 * schemas or wall time alone never establish clock reliability. */
export function parseFootballClock(
  value: unknown,
  milestoneId: string,
  now: number,
  maxAgeMs = 90_000,
): Clock {
  try {
    const live = object(object(value).live_data);
    const details = object(live.details);
    if (live.type !== "football_game" || live.milestone_id !== milestoneId)
      return unknownClock(now, "Game clock does not match this football game.");
    const period = details.quarter;
    const clock = details.clock;
    const updated = details.last_updated_ts;
    if (
      !Number.isInteger(period) ||
      (period as number) < 1 ||
      (period as number) > 20 ||
      typeof clock !== "string" ||
      !/^\d{1,2}:\d{2}$/.test(clock) ||
      !Number.isSafeInteger(updated) ||
      (updated as number) <= 0
    )
      return unknownClock(now, "Game clock fields are missing or unsupported.");
    const [minutes, seconds] = clock.split(":").map(Number) as [number, number];
    if (minutes > 15 || seconds >= 60 || (minutes === 15 && seconds !== 0))
      return unknownClock(now, "Game clock value is invalid.");
    const statuses: Record<string, Clock["status"]> = {
      scheduled: "pregame",
      inprogress: "in_progress",
      in_progress: "in_progress",
      halftime: "halftime",
      closed: "final",
      complete: "final",
      postponed: "postponed",
      delayed: "postponed",
      cancelled: "cancelled",
      canceled: "cancelled",
    };
    const status =
      typeof details.status === "string" ? statuses[details.status] : undefined;
    const sourceUpdatedAt = (updated as number) * 1000;
    const age = now - sourceUpdatedAt;
    const fresh = age >= -5_000 && age <= maxAgeMs;
    const coherent =
      status !== "pregame" || (period === 1 && minutes === 15 && seconds === 0);
    const reliable = Boolean(status && fresh && coherent);
    return {
      status: status ?? "unknown",
      period: period as number,
      secondsRemaining: minutes * 60 + seconds,
      observedAt: sourceUpdatedAt,
      sourceUpdatedAt,
      reliable,
      ...(reliable
        ? {}
        : {
            reason: !status
              ? "Unrecognized game status."
              : !coherent
                ? "Pregame clock is inconsistent."
                : "Game clock source is stale.",
          }),
    };
  } catch {
    return unknownClock(now, "Game clock response is missing or unsupported.");
  }
}

function sideAction(raw: Json): "buy" | "sell" {
  const book =
    raw.book_side === "bid"
      ? "buy"
      : raw.book_side === "ask"
        ? "sell"
        : undefined;
  const outcome =
    raw.outcome_side === "yes"
      ? "buy"
      : raw.outcome_side === "no"
        ? "sell"
        : undefined;
  if (
    (raw.book_side !== undefined && !book) ||
    (raw.outcome_side !== undefined && !outcome) ||
    (book && outcome && book !== outcome)
  )
    throw new Error("Unsupported or inconsistent order direction.");
  // These are normalized YES-leg actions, not the deprecated original buy-NO/sell-NO vocabulary.
  if (book || outcome) return (book ?? outcome)!;
  if (
    (raw.side === "yes" || raw.side === "no") &&
    (raw.action === "buy" || raw.action === "sell")
  ) {
    return (raw.side === "yes") === (raw.action === "buy") ? "buy" : "sell";
  }
  throw new Error("Unsupported order direction.");
}
export function parseFill(value: unknown): KalshiFill {
  const f = object(value);
  const count = parseFixed(f.count_fp, 2);
  const price = parsePrice(f.yes_price_dollars);
  const costMicros = count * price; // hundredths of a contract × 1e-4 dollars = microdollars
  if (!Number.isSafeInteger(costMicros) || count <= 0)
    throw new Error("Invalid fill amount.");
  const createdAt =
    date(f.created_time) ??
    (Number.isSafeInteger(f.ts) ? (f.ts as number) * 1000 : null);
  if (!createdAt) throw new Error("Missing fill execution timestamp.");
  return {
    id: string(f.fill_id ?? f.trade_id, "fill ID"),
    orderId: string(f.order_id, "order ID"),
    ticker: string(f.ticker ?? f.market_ticker, "fill ticker"),
    action: sideAction(f),
    quantity: count / 100,
    quantityHundredths: count,
    price,
    costMicros,
    feeMicros: parseFixed(f.fee_cost, 6),
    createdAt,
  };
}
export function parsePublicTrade(value: unknown): KalshiPublicTrade {
  const trade = object(value);
  const createdAt = date(trade.created_time);
  const quantity = parseFixed(trade.count_fp, 2);
  if (!createdAt || quantity <= 0)
    throw new Error("Invalid public trade timestamp or quantity.");
  return {
    id: string(trade.trade_id, "public trade ID"),
    ticker: string(trade.ticker, "public trade ticker"),
    price: parsePrice(trade.yes_price_dollars),
    quantityHundredths: quantity,
    createdAt,
    isBlockTrade: trade.is_block_trade === true,
  };
}
export function parseOrder(value: unknown): KalshiOrder {
  const o = object(value);
  const status = o.status;
  if (status !== "resting" && status !== "canceled" && status !== "executed")
    throw new Error("Unrecognized order status.");
  const updatedAt = date(o.last_update_time) ?? date(o.created_time);
  if (!updatedAt) throw new Error("Missing order timestamp.");
  const filled = parseFixed(o.fill_count_fp, 2);
  const remaining = parseFixed(o.remaining_count_fp, 2);
  const initial = parseFixed(o.initial_count_fp, 2);
  if (filled + remaining > initial || (status !== "resting" && remaining !== 0))
    throw new Error("Inconsistent order quantities.");
  const cost =
    parseFixed(o.taker_fill_cost_dollars, 6) +
    parseFixed(o.maker_fill_cost_dollars, 6);
  const fees =
    parseFixed(o.taker_fees_dollars, 6) + parseFixed(o.maker_fees_dollars, 6);
  if (!Number.isSafeInteger(cost) || !Number.isSafeInteger(fees))
    throw new Error("Order amount exceeds safe numeric range.");
  return {
    id: string(o.order_id, "order ID"),
    clientOrderId:
      typeof o.client_order_id === "string" ? o.client_order_id : "",
    ticker: string(o.ticker, "order ticker"),
    action: sideAction(o),
    status,
    price: parsePrice(o.yes_price_dollars),
    filledQuantity: filled / 100,
    remainingQuantity: remaining / 100,
    initialQuantity: initial / 100,
    fillCostMicros: cost,
    feeMicros: fees,
    updatedAt,
  };
}
export function signingHeaders(
  keyId: string,
  privateKey: KeyObject | string,
  method: string,
  url: URL,
  now: number,
): Record<string, string> {
  const timestamp = String(now);
  const key =
    typeof privateKey === "string" ? createPrivateKey(privateKey) : privateKey;
  if (
    key.type !== "private" ||
    (key.asymmetricKeyType !== "rsa" && key.asymmetricKeyType !== "rsa-pss")
  )
    throw new Error("Kalshi requires an RSA private key.");
  const signature = sign(
    "sha256",
    Buffer.from(timestamp + method.toUpperCase() + url.pathname),
    {
      key,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    },
  ).toString("base64");
  return {
    "KALSHI-ACCESS-KEY": keyId,
    "KALSHI-ACCESS-TIMESTAMP": timestamp,
    "KALSHI-ACCESS-SIGNATURE": signature,
  };
}

export class KalshiClient {
  readonly baseUrl: string;
  private readonly options: KalshiClientOptions;
  private readonly fetcher: typeof globalThis.fetch;
  private readonly now: () => number;
  private keyPromise: Promise<KeyObject> | null = null;
  private seriesCache: { raw: Json; at: number } | null = null;
  private readonly feeCache = new Map<string, FeeMetadata>();

  constructor(options: KalshiClientOptions = {}) {
    if (
      options.minRequestIntervalMs !== undefined &&
      (!Number.isSafeInteger(options.minRequestIntervalMs) ||
        options.minRequestIntervalMs < 0 ||
        options.minRequestIntervalMs > 60_000)
    )
      throw new Error("Invalid API request spacing.");
    this.options = options;
    this.baseUrl =
      options.environment === "demo" ? KALSHI_DEMO_URL : KALSHI_PRODUCTION_URL;
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
  }
  get hasCredentials(): boolean {
    return Boolean(
      this.options.keyId &&
      (this.options.privateKeyPath || this.options.privateKeyPem),
    );
  }
  /** A fresh handshake signature; this never exposes the private key or places an order. */
  async websocketAuthentication(): Promise<{
    url: string;
    headers: Record<string, string>;
  }> {
    if (!this.hasCredentials)
      throw new Error("Kalshi API credentials are not configured.");
    const key = await this.privateKey();
    const url = new URL(
      this.options.environment === "demo"
        ? "wss://external-api-ws.demo.kalshi.co/trade-api/ws/v2"
        : "wss://external-api-ws.kalshi.com/trade-api/ws/v2",
    );
    return {
      url: url.href,
      headers: signingHeaders(this.options.keyId!, key, "GET", url, this.now()),
    };
  }
  private async privateKey(): Promise<KeyObject> {
    this.keyPromise ??= (async () => {
      if (this.options.privateKeyPem)
        return createPrivateKey(this.options.privateKeyPem);
      if (
        !this.options.privateKeyPath ||
        !isAbsolute(this.options.privateKeyPath)
      )
        throw new Error(
          "Set an absolute private key file path outside the project folder.",
        );
      const keyPath = await realpath(this.options.privateKeyPath);
      const repoPath = await realpath(
        resolve(this.options.repositoryPath ?? process.cwd()),
      );
      const rel = relative(repoPath, keyPath);
      if (
        rel === "" ||
        (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
      )
        throw new Error(
          "Keep the Kalshi private key outside the project folder.",
        );
      return createPrivateKey(await readFile(keyPath, "utf8"));
    })();
    try {
      return await this.keyPromise;
    } catch {
      this.keyPromise = null;
      throw new Error(
        "Kalshi private key could not be loaded. Check the external key file path and permissions.",
      );
    }
  }
  private async request(
    path: string,
    params: Record<string, string | number | undefined> = {},
    method = "GET",
    body?: unknown,
    auth = false,
    preflight?: () => void,
  ): Promise<Json> {
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(params))
      if (value !== undefined) url.searchParams.set(key, String(value));
    let key: KeyObject | undefined;
    if (auth) {
      if (!this.hasCredentials)
        throw new Error("Kalshi API credentials are not configured.");
      key = await this.privateKey();
    }
    await processRequestThrottle.acquire(
      method !== "GET",
      this.options.minRequestIntervalMs ?? 125,
    );
    let headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth) {
      headers = {
        ...headers,
        ...signingHeaders(this.options.keyId!, key!, method, url, this.now()),
      };
    }
    preflight?.();
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
        redirect: "error",
      });
    } catch {
      throw new KalshiApiError(
        method === "GET"
          ? "Kalshi could not be reached."
          : "Order response is uncertain. Reconcile the saved client order ID before any retry.",
        null,
        method !== "GET",
      );
    }
    if (!response.ok)
      throw new KalshiApiError(
        `Kalshi request failed (HTTP ${response.status}).`,
        response.status,
        method !== "GET" && (response.status >= 500 || response.status === 408),
      );
    try {
      return object(await response.json());
    } catch {
      throw new KalshiApiError(
        "Kalshi returned an unreadable response.",
        response.status,
        method !== "GET",
      );
    }
  }
  private async paginated(
    path: string,
    key: string,
    params: Record<string, string | number | undefined> = {},
    auth = false,
  ): Promise<unknown[]> {
    const results: unknown[] = [];
    let cursor = "";
    const seen = new Set<string>();
    for (let page = 0; page < 100; page++) {
      const response = await this.request(
        path,
        { ...params, limit: 200, ...(cursor ? { cursor } : {}) },
        "GET",
        undefined,
        auth,
      );
      results.push(...array(response[key], key));
      cursor = typeof response.cursor === "string" ? response.cursor : "";
      if (!cursor) return results;
      if (seen.has(cursor))
        throw new Error(
          "Kalshi pagination repeated; reconciliation is incomplete.",
        );
      seen.add(cursor);
    }
    throw new Error(
      "Kalshi pagination limit exceeded; response is incomplete.",
    );
  }
  async getSeries(): Promise<Json> {
    if (this.seriesCache && this.now() - this.seriesCache.at < 60_000)
      return this.seriesCache.raw;
    const series = object(
      (await this.request(`/series/${COLLEGE_FOOTBALL_SERIES}`)).series,
    );
    if (
      series.ticker !== COLLEGE_FOOTBALL_SERIES ||
      series.category !== "Sports" ||
      series.title !== "College Football Game" ||
      object(series.product_metadata).scope !== "Game"
    )
      throw new Error("College football winner series could not be verified.");
    this.seriesCache = { raw: series, at: this.now() };
    return series;
  }
  async getFeeMetadata(eventTicker: string): Promise<FeeMetadata> {
    const cached = this.feeCache.get(eventTicker);
    if (cached && this.now() - cached.observedAt < 60_000) return cached;
    const now = this.now();
    try {
      const series = await this.getSeries();
      const changes = (
        await this.paginated("/events/fee_changes", "event_fee_changes", {
          event_ticker: eventTicker,
        })
      ).map((x) => object(x));
      if (
        changes.some(
          (c) => c.event_ticker !== eventTicker || !date(c.scheduled_ts),
        )
      )
        throw new Error("Invalid fee override data.");
      const active = changes
        .filter((c) => date(c.scheduled_ts)! <= now)
        .sort((a, b) => date(b.scheduled_ts)! - date(a.scheduled_ts)!)[0];
      let type = series.fee_type;
      let multiplier = series.fee_multiplier;
      if (active) {
        if (active.fee_type_override !== null) type = active.fee_type_override;
        if (active.fee_multiplier_override !== null)
          multiplier = active.fee_multiplier_override;
      }
      if (
        (type !== "quadratic" &&
          type !== "quadratic_with_maker_fees" &&
          type !== "quadratic_with_combo_maker_fees") ||
        typeof multiplier !== "number" ||
        !Number.isFinite(multiplier) ||
        multiplier < 0 ||
        multiplier > 100
      )
        throw new Error("Unsupported fee model.");
      // Check representability before strategy estimates use the multiplier.
      parseFixed(String(multiplier), 6);
      const fee: FeeMetadata = {
        known: true,
        type,
        multiplier,
        observedAt: now,
      };
      this.feeCache.set(eventTicker, fee);
      return fee;
    } catch {
      return {
        known: false,
        type: "unknown",
        multiplier: 1,
        observedAt: now,
        reason: "Current market fees could not be verified.",
      };
    }
  }
  async getOrderbook(ticker: string): Promise<OrderBook> {
    return parseOrderbook(
      await this.request(`/markets/${encodeURIComponent(ticker)}/orderbook`),
      this.now(),
    );
  }
  async getClock(milestoneId: string): Promise<Clock> {
    try {
      return parseFootballClock(
        await this.request(
          `/live_data/milestone/${encodeURIComponent(milestoneId)}`,
        ),
        milestoneId,
        this.now(),
        this.options.clockMaxAgeMs ?? 90_000,
      );
    } catch {
      return unknownClock(this.now(), "Game clock is temporarily unavailable.");
    }
  }
  private milestoneFor(event: Json, milestones: unknown[]): Json | null {
    const matches = milestones
      .map((x) => object(x))
      .filter((m) => {
        const d = object(m.details);
        return (
          m.category === "Sports" &&
          m.type === "football_game" &&
          d.league === "NCAAFB" &&
          d.main_game_event_ticker === event.event_ticker &&
          Array.isArray(m.related_event_tickers) &&
          m.related_event_tickers.includes(event.event_ticker)
        );
      });
    return matches.length === 1 ? matches[0]! : null;
  }
  private async makeGames(
    event: Json,
    milestones: unknown[],
    refreshClock: boolean,
  ): Promise<KalshiGame[]> {
    if (
      event.series_ticker !== COLLEGE_FOOTBALL_SERIES ||
      event.category !== "Sports" ||
      event.mutually_exclusive !== true
    )
      return [];
    const eventTicker = string(event.event_ticker, "event ticker");
    const milestone = this.milestoneFor(event, milestones);
    const kickoffAt = milestone ? (date(milestone.start_date) ?? 0) : 0;
    const milestoneId = milestone ? string(milestone.id, "milestone ID") : null;
    const now = this.now();
    const nearKickoff =
      kickoffAt > 0 &&
      kickoffAt - now <= 90 * 60_000 &&
      kickoffAt - now >= -6 * 60 * 60_000;
    const clock =
      milestoneId && (refreshClock || nearKickoff)
        ? await this.getClock(milestoneId)
        : unknownClock(
            now,
            milestoneId
              ? "Clock checks start near kickoff."
              : "No verified college football clock mapping.",
          );
    const fee =
      refreshClock || nearKickoff
        ? await this.getFeeMetadata(eventTicker)
        : {
            known: false,
            type: "unknown",
            multiplier: 1,
            observedAt: now,
            reason: "Fee checks start near kickoff.",
          };
    return array(event.markets, "event markets")
      .map((m) => object(m))
      .filter(
        (m) =>
          m.event_ticker === eventTicker &&
          m.market_type === "binary" &&
          m.strike_type === "structured" &&
          typeof object(m.custom_strike).football_team === "string" &&
          typeof m.yes_sub_title === "string" &&
          typeof m.rules_primary === "string" &&
          m.rules_primary.includes("wins") &&
          m.rules_primary.includes("college football game"),
      )
      .map((m) => {
        const ticker = string(m.ticker, "market ticker");
        const priceRanges = array(m.price_ranges, "market price ranges").map(
          (r) => {
            const v = object(r);
            return {
              start: parsePrice(v.start),
              end: parsePrice(v.end),
              step: parsePrice(v.step),
            };
          },
        );
        return {
          id: eventTicker,
          eventTicker,
          marketTicker: ticker,
          title: string(event.title, "game title"),
          team: string(m.yes_sub_title, "team"),
          kickoffAt,
          milestoneId,
          clock,
          marketOpen: m.status === "active" || m.status === "open",
          priceRanges,
          fee,
          indicativeAsk: optionalPrice(m.yes_ask_dollars),
          indicativeBid: optionalPrice(m.yes_bid_dollars),
          lastTradePrice: optionalPrice(m.last_price_dollars),
          lastTradeAt: null,
          result: typeof m.result === "string" ? m.result : "",
          rules: String(m.rules_primary),
          settlementPrice:
            m.status === "settled"
              ? optionalPrice(
                  m.settlement_value_dollars ?? m.yes_settlement_value_dollars,
                )
              : null,
          settledAt: m.status === "settled" ? date(m.settlement_ts) : null,
          url: `https://kalshi.com/markets/kxncaafgame/${eventTicker.toLowerCase()}`,
        };
      });
  }
  async discoverCollegeFootball(): Promise<{
    games: KalshiGame[];
    observedAt: number;
    warnings: string[];
  }> {
    await this.getSeries();
    const games: KalshiGame[] = [];
    const warnings: string[] = [];
    let cursor = "";
    const seen = new Set<string>();
    for (let page = 0; page < 100; page++) {
      const response = await this.request("/events", {
        series_ticker: COLLEGE_FOOTBALL_SERIES,
        status: "open",
        with_nested_markets: "true",
        with_milestones: "true",
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      const milestones = array(response.milestones, "milestones");
      const events = array(response.events, "events");
      // Bound public requests to four workers; distant events need no fee/clock HTTP calls.
      let nextEvent = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, events.length) }, async () => {
          while (nextEvent < events.length) {
            const event = events[nextEvent++];
            try {
              games.push(
                ...(await this.makeGames(object(event), milestones, false)),
              );
            } catch {
              warnings.push(
                "A market was skipped because its game mapping or price rules were unsupported.",
              );
            }
          }
        }),
      );
      cursor = typeof response.cursor === "string" ? response.cursor : "";
      if (!cursor)
        return {
          games,
          observedAt: this.now(),
          warnings: [...new Set(warnings)],
        };
      if (seen.has(cursor))
        throw new Error("Kalshi discovery pagination repeated.");
      seen.add(cursor);
    }
    throw new Error("Kalshi discovery is incomplete.");
  }
  async getGame(ticker: string): Promise<KalshiGame> {
    const market = object(
      (await this.request(`/markets/${encodeURIComponent(ticker)}`)).market,
    );
    const eventTicker = string(market.event_ticker, "event ticker");
    const eventResponse = await this.request(
      `/events/${encodeURIComponent(eventTicker)}`,
      { with_nested_markets: "true" },
    );
    const event = object(eventResponse.event);
    // Single-event endpoint may return markets beside event rather than nested.
    event.markets = [market];
    const milestones = await this.paginated("/milestones", "milestones", {
      related_event_ticker: eventTicker,
    });
    const game = (await this.makeGames(event, milestones, true))[0];
    if (!game)
      throw new Error(
        "This market is not a verified college football game winner.",
      );
    return game;
  }
  async getBalance(): Promise<{
    balance: number;
    balanceMicros: number;
    portfolioValue: number;
    updatedAt: number;
  }> {
    const response = await this.request(
      "/portfolio/balance",
      { subaccount: 0 },
      "GET",
      undefined,
      true,
    );
    const balanceMicros = parseFixed(response.balance_dollars, 6);
    if (
      !Number.isSafeInteger(response.portfolio_value) ||
      !Number.isSafeInteger(response.updated_ts)
    )
      throw new Error("Invalid account balance response.");
    return {
      balance: Math.floor(balanceMicros / 100),
      balanceMicros,
      portfolioValue: (response.portfolio_value as number) * 100,
      updatedAt: (response.updated_ts as number) * 1000,
    };
  }
  async getPositions(): Promise<KalshiPosition[]> {
    return (
      await this.paginated(
        "/portfolio/positions",
        "market_positions",
        { subaccount: 0 },
        true,
      )
    ).map((value) => {
      const p = object(value);
      const count = parseFixed(p.position_fp, 2, true);
      return {
        ticker: string(p.ticker, "position ticker"),
        quantity: count / 100,
        quantityHundredths: count,
        updatedAt: date(p.last_updated_ts) ?? 0,
      };
    });
  }
  async getOrders(
    params: {
      ticker?: string;
      minTs?: number;
      status?: "resting" | "canceled" | "executed";
    } = {},
  ): Promise<KalshiOrder[]> {
    return (
      await this.paginated(
        "/portfolio/orders",
        "orders",
        {
          ticker: params.ticker,
          min_ts: params.minTs,
          status: params.status,
          subaccount: 0,
        },
        true,
      )
    ).map(parseOrder);
  }
  async getOrder(orderId: string): Promise<KalshiOrder> {
    return parseOrder(
      (
        await this.request(
          `/portfolio/orders/${encodeURIComponent(orderId)}`,
          {},
          "GET",
          undefined,
          true,
        )
      ).order,
    );
  }
  async getFills(
    params: { ticker?: string; orderId?: string; minTs?: number } = {},
  ): Promise<KalshiFill[]> {
    return (
      await this.paginated(
        "/portfolio/fills",
        "fills",
        {
          ticker: params.ticker,
          order_id: params.orderId,
          min_ts: params.minTs,
          subaccount: 0,
        },
        true,
      )
    ).map(parseFill);
  }
  /** Actual executions for observations only: trades do not establish available sell depth.
   * Callers should bound minTs/maxTs and refresh only monitored markets.
   * https://docs.kalshi.com/api-reference/market/get-trades
   */
  async getPublicTrades(params: {
    ticker: string;
    minTs?: number;
    maxTs?: number;
  }): Promise<KalshiPublicTrade[]> {
    for (const timestamp of [params.minTs, params.maxTs])
      if (timestamp !== undefined && (!Number.isSafeInteger(timestamp) || timestamp < 0))
        throw new Error("Invalid public trade observation window.");
    if (params.minTs !== undefined && params.maxTs !== undefined && params.minTs > params.maxTs)
      throw new Error("Public trade observation window is reversed.");
    const trades = (
      await this.paginated("/markets/trades", "trades", {
        ticker: params.ticker,
        min_ts: params.minTs,
        max_ts: params.maxTs,
        is_block_trade: "false",
      })
    ).map(parsePublicTrade);
    if (trades.some((trade) => trade.ticker !== params.ticker))
      throw new Error("Public trade response does not match the market.");
    // Block executions may be negotiated away from the displayed book. Do not use
    // them as evidence that a resting retail order could have executed.
    return trades.filter((trade) => !trade.isBlockTrade).sort((a, b) => a.createdAt - b.createdAt);
  }
  async getSettlements(
    params: { ticker?: string; minTs?: number } = {},
  ): Promise<KalshiSettlement[]> {
    return (
      await this.paginated(
        "/portfolio/settlements",
        "settlements",
        { ticker: params.ticker, min_ts: params.minTs, subaccount: 0 },
        true,
      )
    ).map((value) => {
      const s = object(value);
      const result = s.market_result;
      const settledAt = date(s.settled_time);
      if (
        (result !== "yes" && result !== "no" && result !== "scalar") ||
        !settledAt ||
        !Number.isSafeInteger(s.revenue)
      )
        throw new Error("Unrecognized settlement response.");
      const ticker = string(s.ticker, "settlement ticker");
      return {
        id: `${ticker}:${settledAt}`,
        ticker,
        eventTicker: string(s.event_ticker, "event ticker"),
        result,
        yesQuantity: parseFixed(s.yes_count_fp, 2) / 100,
        noQuantity: parseFixed(s.no_count_fp, 2) / 100,
        yesCostMicros: parseFixed(s.yes_total_cost_dollars, 6),
        noCostMicros: parseFixed(s.no_total_cost_dollars, 6),
        revenueMicros: (s.revenue as number) * 10_000,
        feeMicros: parseFixed(s.fee_cost, 6),
        settledAt,
        payoutPrice:
          result === "yes"
            ? 10_000
            : result === "no"
              ? 0
              : Number.isSafeInteger(s.value) &&
                  (s.value as number) >= 0 &&
                  (s.value as number) <= 100
                ? (s.value as number) * 100
                : null,
      };
    });
  }
  async getExchangeStatus(): Promise<{
    exchangeActive: boolean;
    tradingActive: boolean;
  }> {
    const r = await this.request("/exchange/status");
    return {
      exchangeActive: r.exchange_active === true,
      tradingActive: r.trading_active === true,
    };
  }
  async submitOrder(input: SubmitOrderInput): Promise<SubmitOrderResult> {
    if (this.options.liveEnabled !== true)
      throw new Error("Live order submission is disabled.");
    if (
      input.validUntil !== undefined &&
      (!Number.isSafeInteger(input.validUntil) || input.validUntil < 0)
    )
      throw new KalshiApiError("Invalid order submission deadline.", 400);
    if (input.action !== "buy" && input.action !== "sell")
      throw new Error("Order action must be buy or sell.");
    const timeInForce = input.timeInForce ?? "immediate_or_cancel";
    if (timeInForce !== "immediate_or_cancel" && timeInForce !== "good_till_canceled")
      throw new Error("Unsupported order time in force.");
    if (input.postOnly !== undefined && typeof input.postOnly !== "boolean")
      throw new Error("Post-only must be a boolean.");
    if (input.postOnly && timeInForce !== "good_till_canceled")
      throw new Error("Post-only orders must use good-till-canceled.");
    if (input.expirationTime !== undefined && (
      timeInForce !== "good_till_canceled" ||
      !Number.isSafeInteger(input.expirationTime) ||
      input.expirationTime * 1000 <= this.now()
    ))
      throw new Error("Order expiration must be a future Unix timestamp on a good-till-canceled order.");
    if (!input.ticker.startsWith(`${COLLEGE_FOOTBALL_SERIES}-`))
      throw new Error("Only college football winner markets are supported.");
    const hundredths = quantityHundredths(input.quantity);
    if (input.action === "buy" && input.price > 1_000)
      throw new Error("New purchases must be at or below 10¢.");
    if (
      input.action === "buy" &&
      (!input.fee?.known ||
        this.now() - input.fee.observedAt > 60_000 ||
        this.now() < input.fee.observedAt)
    )
      throw new Error("Fresh verified fees are required before buying.");
    if (!isValidPrice(input.price, input.priceRanges))
      throw new Error(
        "Order price does not match this market’s price increments.",
      );
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(input.clientOrderId))
      throw new Error("A saved unique client order ID is required.");
    const response = await this.request(
      "/portfolio/events/orders",
      {},
      "POST",
      {
        ticker: input.ticker,
        client_order_id: input.clientOrderId,
        side: input.action === "buy" ? "bid" : "ask",
        count: `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`,
        price: formatPrice(input.price),
        time_in_force: timeInForce,
        ...(input.expirationTime === undefined ? {} : { expiration_time: input.expirationTime }),
        self_trade_prevention_type: "taker_at_cross",
        post_only: input.postOnly ?? false,
        cancel_order_on_pause: true,
        reduce_only: input.action === "sell",
        subaccount: 0,
      },
      true,
      () => {
        if (input.expirationTime !== undefined && this.now() >= input.expirationTime * 1000)
          throw new KalshiApiError("Order expired before submission.", 400, false);
        if (input.validateBeforeSubmit && !input.validateBeforeSubmit())
          throw new KalshiApiError(
            "Price stream changed or disconnected before submission.",
            400,
            false,
          );
        if (input.validUntil !== undefined && this.now() > input.validUntil)
          throw new KalshiApiError(
            "Saved order expired before submission.",
            400,
            false,
          );
      },
    );
    try {
      const orderId = string(response.order_id, "order ID");
      const clientOrderId =
        response.client_order_id === undefined
          ? input.clientOrderId
          : string(response.client_order_id, "client order ID");
      if (
        clientOrderId !== input.clientOrderId ||
        !Number.isSafeInteger(response.ts_ms)
      )
        throw new Error("Order response does not match request.");
      const filled = parseFixed(response.fill_count, 2);
      const remaining = parseFixed(response.remaining_count, 2);
      if (filled + remaining > hundredths)
        throw new Error("Order quantities exceed the submitted quantity.");
      return {
        orderId,
        clientOrderId,
        filledQuantity: filled / 100,
        remainingQuantity: remaining / 100,
        processedAt: response.ts_ms as number,
        averageFillPrice:
          typeof response.average_fill_price === "string"
            ? response.average_fill_price
            : null,
        averageFeePaid:
          typeof response.average_fee_paid === "string"
            ? response.average_fee_paid
            : null,
      };
    } catch {
      throw new KalshiApiError(
        "Order was submitted but its response could not be verified. Reconcile before retrying.",
        201,
        true,
      );
    }
  }
  async cancelOrder(
    orderId: string,
    ticker: string,
  ): Promise<{ orderId: string; reducedBy: number; processedAt: number }> {
    if (this.options.liveEnabled !== true)
      throw new Error("Live order cancellation is disabled.");
    const response = await this.request(
      `/portfolio/events/orders/${encodeURIComponent(orderId)}`,
      { market_ticker: ticker, subaccount: 0 },
      "DELETE",
      undefined,
      true,
    );
    try {
      if (
        response.order_id !== orderId ||
        !Number.isSafeInteger(response.ts_ms)
      )
        throw new Error("Cancellation response does not match request.");
      return {
        orderId,
        reducedBy: parseFixed(response.reduced_by, 2) / 100,
        processedAt: response.ts_ms as number,
      };
    } catch {
      throw new KalshiApiError(
        "Cancellation response is uncertain. Reconcile before retrying.",
        200,
        true,
      );
    }
  }
}
