import type { StrategyConfig } from "../server/strategy-config.ts";
import type { TradeJournal } from "../server/trade-journal.ts";
import type { BucketAnalytics } from "../server/bucket-analytics.ts";
export type { StrategyConfig };
export type Page = "Overview" | "Games" | "Positions" | "Analytics" | "History" | "Settings";
export interface GameView {
  id: string;
  ticker: string;
  title: string;
  team: string;
  kickoffAt: number;
  status: string;
  clock: string;
  ask: number | null;
  bid: number | null;
  eligible: boolean;
  reason: string;
  reliable: boolean;
  indicative?: boolean;
}
export interface PositionView {
  id: string;
  title: string;
  team: string;
  quantity: number;
  cost: number;
  entry: number;
  target: number;
  bid: number | null;
  value: number | null;
  status: string;
  openedAt: number;
  ladder?: { id: string; index: number; label: string; targetPrice: number | null;
    quantity: number; soldQuantity: number; remainingQuantity: number; orderIds: string[]; status: string }[];
  journal?: TradeJournal;
  finalState?: string;
}
export interface FeedHealth {
  state: "disabled" | "idle" | "connecting" | "syncing" | "live" | "reconnecting" | "stopped";
  message: string;
  subscribedMarkets: number;
  readyMarkets: number;
  lastMessageAt: number | null;
  reconnects: number;
}
export interface LiquidationEstimate {
  status: "complete" | "partial" | "no_buyers" | "stale" | "unavailable" | "market_closed" | "fees_unverified" | "invalid";
  sellableQuantity: number;
  unpricedQuantity: number;
  grossProceedsMicros: number | null;
  estimatedSaleFeesMicros: number | null;
  netProceedsMicros: number | null;
  pricedNetMicros: number | null;
  netMicros: number | null;
}
export interface HoldingPerformance {
  holdingId: string;
  quantity: number;
  soldQuantity: number | null;
  paidFeesMicros: number | null;
  realizedNetMicros: number | null;
  realizedGrossMicros: number | null;
  realizedFeesMicros: number | null;
  closed: boolean;
  partialExit: boolean;
  unresolvedExit: boolean;
  closeReason: "sale" | "settlement" | "unknown" | null;
  liquidation: LiquidationEstimate;
}
export interface PerformanceSummary {
  mode: "practice" | "live";
  realizedNetMicros: number;
  todayNetMicros: number;
  realizedGrossMicros: number | null;
  realizedFeesMicros: number | null;
  recordedFeesMicros: number;
  feesComplete: boolean;
  closedTrades: number;
  wins: number;
  losses: number;
  breakeven: number;
  unclassifiedClosed: number;
  openPositions: number;
  openCostMicros: number;
  pendingPurchaseMicros: number;
  partialExitPositions: number;
  unresolvedOrders: number;
  pendingExitOrders: number;
  underfilledOrders: number;
  liquidation: {
    complete: boolean;
    netMicros: number | null;
    pricedNetMicros: number;
    sellableQuantity: number;
    unpricedQuantity: number;
    estimatedSaleFeesMicros: number;
  };
  holdings: HoldingPerformance[];
}
export interface Dashboard {
  mode: "practice" | "live";
  paused: boolean;
  strategy?: StrategyConfig;
  bucketAnalytics?: BucketAnalytics;
  settings: {
    perGame: number;
    totalExposure: number;
    dailyLoss: number;
    timezone: string;
  };
  games: GameView[];
  positions: PositionView[];
  performance: PerformanceSummary;
  history: {
    id?: number;
    at: number;
    mode: string;
    kind: string;
    title: string;
    detail: string;
    netMicros?: number;
  }[];
  metrics: {
    committed: number;
    realized: number;
    today: number;
    trades: number;
  };
  health: {
    feed: FeedHealth;
    market: string;
    clock: string;
    lastScan: number | null;
    error: string | null;
    running: boolean;
  };
  gates: { label: string; ok: boolean; detail: string }[];
  liveReady: boolean;
  keyConfigured: boolean;
  unresolved: number;
  entryNotice?: string;
  csrf: string;
}
export async function request<T>(
  path: string,
  body?: unknown,
  csrf?: string,
): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers:
      body === undefined
        ? {}
        : { "Content-Type": "application/json", "X-Scout-Token": csrf || "" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok)
    throw new Error(data.error || "The request could not be completed.");
  return data;
}
export const money = (units: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    units / 10000,
  );
export const cents = (units: number | null) =>
  units === null ? "—" : `${Number((units / 100).toFixed(2))}¢`;
export const moneyMicros = (micros: number | null) =>
  micros === null ? "—" : money(micros / 100);
