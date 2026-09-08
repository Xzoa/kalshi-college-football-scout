export type Page = "Overview" | "Games" | "Positions" | "History" | "Settings";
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
}
export interface Dashboard {
  mode: "practice" | "live";
  paused: boolean;
  settings: {
    perGame: number;
    totalExposure: number;
    dailyLoss: number;
    timezone: string;
  };
  games: GameView[];
  positions: PositionView[];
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
