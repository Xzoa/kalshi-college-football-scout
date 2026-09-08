import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  chmodSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { DEFAULT_STRATEGY_CONFIG, parseStrategyConfig, type StrategyConfig } from "./strategy-config.ts";
import type { TradeJournal } from "./trade-journal.ts";
import type { PaperLiquidityState } from "./paper-liquidity.ts";

export type Mode = "practice" | "live";
export interface Settings {
  perGame: number;
  totalExposure: number;
  dailyLoss: number;
  timezone: string;
}
export interface Holding {
  id: string;
  mode: Mode;
  gameId: string;
  ticker: string;
  title: string;
  team: string;
  quantity: number;
  costMicros: number;
  entryFeesMicros: number;
  openedAt: number;
  initialAveragePrice: number;
  initialCostMicros?: number;
  initialQuantityHundredths?: number;
  forceClose: boolean;
  exitReason?: string;
  settlement?: { at: number; revenueMicros: number; quantityHundredths: number };
  strategy?: StrategyConfig;
  journal?: TradeJournal;
  exitManagement?: {
    halftimeAt?: number;
    lastAttemptAt?: number;
    trailingHigh?: number;
    runnerHigh?: number;
    trailingTriggered?: boolean;
    runnerTriggered?: boolean;
    phase?: "targets" | "halftime" | "manual" | "stop_loss" | "closed";
  };
  game: unknown;
}
export interface Intent {
  id: string;
  mode: Mode;
  ticker: string;
  gameId: string;
  holdingId: string;
  action: "buy" | "sell";
  quantity: number;
  price: number;
  reserved: number;
  createdAt: number;
  status: "pending" | "uncertain" | "resting" | "done";
  timeInForce?: "immediate_or_cancel" | "good_till_canceled";
  stageId?: string;
  purpose?: "entry" | "target" | "runner" | "halftime" | "manual" | "stop_loss";
  cancelRequestedAt?: number;
  cancelSentAt?: number;
  remainingQuantity?: number;
  strategy?: StrategyConfig;
  entryBook?: { bids: {price:number;quantity:number}[]; asks: {price:number;quantity:number}[]; observedAt:number;valid:boolean };
  orderId?: string;
  reason: string;
  fillIds: string[];
  game: unknown;
  acknowledgedFilled?: number;
  appliedQuantityHundredths?: number;
  appliedCostMicros?: number;
  appliedFeeMicros?: number;
  fillRecords?: Record<
    string,
    { quantityHundredths: number; costMicros: number; feeMicros: number; createdAt?: number; appliedSequence?: number }
  >;
}
export interface Activity {
  id?: number;
  at: number;
  mode: Mode;
  kind: string;
  title: string;
  detail: string;
  netMicros?: number;
}
export interface PersistentState {
  version: 1;
  mode: Mode;
  paused: boolean;
  settings: Settings;
  strategy?: StrategyConfig;
  paperLiquidity?: PaperLiquidityState;
  holdings: Holding[];
  intents: Intent[];
  entered: string[];
  realized: { at: number; mode: Mode; micros: number }[];
  lossStoppedOn?: Partial<Record<Mode, string>>;
}
export const freshState = (): PersistentState => ({
  version: 1,
  mode: "practice",
  paused: true,
  strategy: structuredClone(DEFAULT_STRATEGY_CONFIG),
  settings: {
    perGame: 50_000,
    totalExposure: 250_000,
    dailyLoss: 100_000,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  },
  holdings: [],
  intents: [],
  entered: [],
  realized: [],
});
export function defaultDataDir() {
  return (
    process.env.SCOUT_DATA_DIR ||
    (process.platform === "win32"
      ? join(
          process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
          "FirstHalfScout",
        )
      : join(
          process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
          "first-half-scout",
        ))
  );
}
export class Store {
  db: DatabaseSync;
  private lock?: string;
  constructor(
    readonly directory: string,
    memory = false,
  ) {
    if (!memory) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (process.platform !== "win32") chmodSync(directory, 0o700);
      const lock = join(directory, "engine.lock");
      try {
        const fd = openSync(lock, "wx", 0o600);
        writeFileSync(fd, String(process.pid));
        closeSync(fd);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const pid = Number(readFileSync(lock, "utf8"));
        if (!Number.isSafeInteger(pid) || pid < 1)
          throw new Error(
            "The app lock needs attention. Check that no other Scout is running.",
          );
        try {
          process.kill(pid, 0);
          throw new Error(
            "Scout is already using this data folder. Open its existing window.",
          );
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
        }
        unlinkSync(lock);
        const fd = openSync(lock, "wx", 0o600);
        writeFileSync(fd, String(process.pid));
        closeSync(fd);
      }
      this.lock = lock;
    }
    this.db = new DatabaseSync(
      memory ? ":memory:" : join(directory, "scout.sqlite"),
    );
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY, value TEXT NOT NULL);",
    );
    if (!memory && process.platform !== "win32")
      chmodSync(join(directory, "scout.sqlite"), 0o600);
  }
  load(): PersistentState {
    const row = this.db.prepare("SELECT value FROM state WHERE id=1").get() as
      { value: string } | undefined;
    const s = row ? (JSON.parse(row.value) as PersistentState) : freshState();
    if (s.version !== 1)
      throw new Error(
        "This data folder was created by an incompatible app version.",
      );
    // Never silently resume new purchases after a restart. Existing exits remain managed.
    s.paused = true;
    s.strategy = parseStrategyConfig(s.strategy ?? DEFAULT_STRATEGY_CONFIG);
    return s;
  }
  save(state: PersistentState, activity: Activity[] = []) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "INSERT INTO state(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
        )
        .run(JSON.stringify(state));
      const insert = this.db.prepare("INSERT INTO activity(value) VALUES(?)");
      for (const event of activity) insert.run(JSON.stringify(event));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  history(): Activity[] {
    return (
      this.db
        .prepare("SELECT id,value FROM activity ORDER BY id DESC LIMIT 300")
        .all() as { id: number; value: string }[]
    ).map((r) => ({ ...JSON.parse(r.value), id: r.id }));
  }
  close() {
    this.db.close();
    if (this.lock) {
      unlinkSync(this.lock);
      this.lock = undefined;
    }
  }
}
