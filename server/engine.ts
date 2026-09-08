import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import {
  KalshiClient,
  KalshiApiError,
  isValidPrice,
  type KalshiGame,
  type KalshiFill,
  type KalshiOrder,
  type OrderBook,
  type KalshiPosition,
} from "./kalshi.ts";
import {
  decideEntry,
  decideExit,
  tradingDay,
  quantityHundredths,
  type StrategyDecision,
  type FeeSchedule,
} from "./strategy.ts";
import {
  Store,
  type PersistentState,
  type Holding,
  type Intent,
  type Activity,
  type Mode,
} from "./store.ts";
import type { Dashboard, GameView } from "../src/api.ts";
import { KalshiPriceStream } from "./stream.ts";
import { buildPerformance } from "./analytics.ts";
import { PaperLiquidity } from "./paper-liquidity.ts";

type Credentials = { keyId: string; privateKeyPath: string };
type PriceFeed = Pick<KalshiPriceStream, "setMarkets" | "getBook" | "getStatus" | "stop">;
type Client = Pick<
  KalshiClient,
  | "discoverCollegeFootball"
  | "getGame"
  | "getOrderbook"
  | "getOrders"
  | "getOrder"
  | "getFills"
  | "getPositions"
  | "getBalance"
  | "getExchangeStatus"
  | "getSettlements"
  | "submitOrder"
  | "cancelOrder"
>;
export interface EngineOptions {
  now?: () => number;
  clientFactory?: (
    credentials: Credentials | undefined,
    live: boolean,
  ) => Client;
  offline?: boolean;
  priceStreamFactory?: (credentials: Credentials | undefined, onBook: (ticker: string) => void) => PriceFeed;
}
export class Engine {
  state: PersistentState;
  games = new Map<string, KalshiGame>();
  books = new Map<string, OrderBook>();
  private decisions = new Map<string, StrategyDecision>();
  private now: () => number;
  private factory: (c: Credentials | undefined, live: boolean) => Client;
  private credentials?: Credentials;
  private market: Client;
  private account: Client;
  private chain: Promise<unknown> = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private error: string | null = null;
  private lastScan: number | null = null;
  private lastDiscovery = 0;
  private exchange = { exchangeActive: false, tradingActive: false };
  private exchangeAt = 0;
  private accountAt = 0;
  private accountOk = false;
  private accountMessage = "Connect an API key to check your account.";
  private balance = 0;
  private externalTickers = new Set<string>();
  private mismatchTickers = new Set<string>();
  private transientDecision = new Map<string, string>();
  private failures = 0;
  private candidateCursor = 0;
  private stream?: PriceFeed;
  private streamTimer?: ReturnType<typeof setTimeout>;
  private streamChanges = new Set<string>();
  private discoveryTask?: Promise<void>;
  private paperLiquidity = new PaperLiquidity();
  constructor(
    readonly store: Store,
    private options: EngineOptions = {},
  ) {
    this.state = store.load();
    this.now = options.now ?? Date.now;
    this.factory =
      options.clientFactory ??
      ((c, live) =>
        new KalshiClient({
          ...c,
          liveEnabled: live,
          repositoryPath: process.cwd(),
          timeoutMs: 7000,
        }));
    const credentialFile = join(store.directory, "connection.json");
    if (process.env.KALSHI_API_KEY_ID && process.env.KALSHI_PRIVATE_KEY_PATH)
      this.credentials = {
        keyId: process.env.KALSHI_API_KEY_ID,
        privateKeyPath: process.env.KALSHI_PRIVATE_KEY_PATH,
      };
    else if (existsSync(credentialFile)) {
      try {
        const c = JSON.parse(readFileSync(credentialFile, "utf8"));
        if (typeof c.keyId === "string" && typeof c.privateKeyPath === "string")
          this.credentials = c;
      } catch {
        this.accountMessage =
          "Saved connection could not be read. Reconnect your account in Settings.";
      }
    }
    this.market = this.factory(undefined, false);
    this.account = this.factory(this.credentials, this.state.mode === "live");
    // A paper order has no remote side effects to reconcile. Keep any fills already
    // committed before a crash; discard its unfilled estimate without replaying it.
    for (const intent of this.state.intents)
      if (intent.mode === "practice" && intent.status !== "done") {
        intent.status = "done";
        intent.reserved = 0;
      }
    this.store.save(this.state);
    this.configureStream();
  }
  private configureStream() {
    this.stream?.stop();
    this.streamChanges.clear();
    if (this.options.offline) return;
    const onBook = (ticker: string) => {
      if (this.stopped) return;
      this.streamChanges.add(ticker);
      // One queued pass handles bursts using the latest coherent prices.
      if (!this.streamTimer) {
        this.streamTimer = setTimeout(() => {
          void this.exclusive(() => this.flushPriceUpdates())
            .catch(() => { this.error = "A streaming price update could not be verified. Ordinary checks continue."; })
            .finally(() => {
              this.streamTimer = undefined;
              if (!this.stopped && this.streamChanges.size) onBook(this.streamChanges.values().next().value!);
            });
        }, 75);
        this.streamTimer.unref();
      }
    };
    if (this.options.priceStreamFactory)
      this.stream = this.options.priceStreamFactory(this.credentials, onBook);
    else if (!this.options.clientFactory)
      this.stream = new KalshiPriceStream({
        client: new KalshiClient({ ...this.credentials, liveEnabled: false, repositoryPath: process.cwd() }),
        onBook,
      });
    this.syncStreamMarkets();
  }
  private syncStreamMarkets() {
    const held = this.modeHoldings().map(p => p.ticker);
    const upcoming = [...this.games.values()]
      .filter(g => g.marketOpen && g.kickoffAt - this.now() <= 65 * 60_000 && g.kickoffAt - this.now() >= 5 * 60_000)
      .sort((a, b) => a.kickoffAt - b.kickoffAt)
      .map(g => g.marketTicker);
    this.stream?.setMarkets([...new Set([...held, ...upcoming])].slice(0, 250));
  }
  private currentBook(ticker: string): OrderBook | null {
    return this.stream?.getBook(ticker) ?? this.books.get(ticker) ?? null;
  }
  private decisionBook(ticker: string): OrderBook | null {
    const book = this.currentBook(ticker);
    return book && this.state.mode === "practice" ? this.paperLiquidity.view(ticker, book) : book;
  }
  private async flushPriceUpdates() {
    if (this.stopped || !this.streamChanges.size) return;
    const tickers = [...this.streamChanges];
    this.streamChanges.clear();
    if (!this.freshExchange()) {
      try {
        this.exchange = await this.market.getExchangeStatus();
        this.exchangeAt = this.now();
      } catch { this.exchange = { exchangeActive: false, tradingActive: false }; }
    }
    if (this.credentials && !this.freshAccount()) await this.reconcile();
    const holdings = this.modeHoldings().filter(p => tickers.includes(p.ticker));
    for (const p of holdings) {
      // A disconnected or incomplete stream cannot reuse its prior snapshot.
      if (!this.stream?.getBook(p.ticker)) continue;
      await this.managePosition(p);
    }
    for (const ticker of tickers) {
      if (!this.stream?.getBook(ticker)) continue;
      const game = this.games.get(ticker);
      if (game && !holdings.some(p => p.ticker === ticker)) await this.considerEntry(game);
    }
    this.syncStreamMarkets();
  }
  private applyDiscovery(discovery: Awaited<ReturnType<Client["discoverCollegeFootball"]>>) {
    const held = new Set(this.modeHoldings().map(p => p.ticker));
    for (const ticker of this.games.keys())
      if (!held.has(ticker)) this.games.delete(ticker);
    for (const g of discovery.games) this.games.set(g.marketTicker, g);
    this.error = discovery.warnings[0] || null;
    this.syncStreamMarkets();
  }
  private discoverWithoutBlockingExits() {
    if (this.discoveryTask) return;
    this.lastDiscovery = this.now();
    // Discovery can span many requests. No position/order state changes until
    // the response rejoins the serialized engine; price exits remain responsive.
    this.discoveryTask = this.market.discoverCollegeFootball()
      .then(discovery => this.exclusive(() => {
        if (!this.stopped) this.applyDiscovery(discovery);
      }))
      .catch(() => {
        if (!this.stopped) this.error = "Game discovery is unavailable. Existing positions are still managed.";
      })
      .finally(() => { this.discoveryTask = undefined; });
  }
  exclusive<T>(work: () => Promise<T> | T): Promise<T> {
    const p = this.chain.then(work);
    this.chain = p.catch(() => undefined);
    return p;
  }
  start() {
    this.stopped = false;
    void this.loop();
  }
  private async loop() {
    if (this.stopped) return;
    await this.exclusive(() => this.tick()).catch(() => {});
    if (!this.stopped)
      this.timer = setTimeout(
        () => void this.loop(),
        Math.min(60_000, 5000 * 2 ** Math.min(this.failures, 4)),
      );
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.streamTimer) clearTimeout(this.streamTimer);
    this.stream?.stop();
    await this.discoveryTask;
    await this.chain;
    this.store.close();
  }
  private log(
    kind: string,
    title: string,
    detail: string,
    netMicros?: number,
    mode = this.state.mode,
  ) {
    const event: Activity = {
      at: this.now(),
      mode,
      kind,
      title,
      detail,
      ...(netMicros === undefined ? {} : { netMicros }),
    };
    this.store.save(this.state, [event]);
  }
  private settings() {
    return {
      maxPerGame: this.state.settings.perGame,
      maxCommitted: this.state.settings.totalExposure,
      dailyLossLimit: this.state.settings.dailyLoss,
    };
  }
  private fees(game: KalshiGame): FeeSchedule {
    return {
      rateBps: 700,
      multiplierBps: Math.round(game.fee.multiplier * 10000),
      roundingUnit: 1,
    };
  }
  private modeHoldings(mode = this.state.mode) {
    return this.state.holdings.filter((h) => h.mode === mode && h.quantity > 0);
  }
  private pending(mode = this.state.mode) {
    return this.state.intents.filter(
      (i) => i.mode === mode && i.status !== "done",
    );
  }
  private today(mode = this.state.mode) {
    const today = tradingDay(this.now(), this.state.settings.timezone);
    return this.state.realized
      .filter(
        (r) =>
          r.mode === mode &&
          tradingDay(r.at, this.state.settings.timezone) === today,
      )
      .reduce((s, r) => s + r.micros, 0);
  }
  private latchDailyLoss(mode = this.state.mode) {
    const day = tradingDay(this.now(), this.state.settings.timezone);
    if (
      this.today(mode) <= -this.state.settings.dailyLoss * 100 &&
      this.state.lossStoppedOn?.[mode] !== day
    ) {
      this.state.lossStoppedOn ??= {};
      this.state.lossStoppedOn[mode] = day;
      return true;
    }
    return false;
  }
  private recordRealized(at: number, mode: Mode, micros: number) {
    this.state.realized.push({ at, mode, micros });
    this.latchDailyLoss(mode);
  }
  private risk(paused = this.state.paused) {
    if (this.latchDailyLoss()) this.store.save(this.state);
    const stopped =
      this.state.lossStoppedOn?.[this.state.mode] ===
      tradingDay(this.now(), this.state.settings.timezone);
    return {
      openCost: Math.ceil(
        this.modeHoldings().reduce(
          (s, p) => s + p.costMicros + p.entryFeesMicros,
          0,
        ) / 100,
      ),
      pendingCost: this.pending()
        .filter((i) => i.action === "buy")
        .reduce((s, i) => s + i.reserved, 0),
      realizedToday: stopped
        ? Math.min(
            Math.floor(this.today() / 100),
            -this.state.settings.dailyLoss,
          )
        : Math.floor(this.today() / 100),
      enteredGameIds: this.state.entered
        .filter((id) => id.startsWith(`${this.state.mode}:`))
        .map((id) => id.slice(this.state.mode.length + 1)),
      entriesPaused: paused || this.pending().length > 0,
    };
  }
  private freshAccount() {
    return this.accountOk && this.now() - this.accountAt < 30_000;
  }
  private freshExchange() {
    return (
      this.exchange.exchangeActive &&
      this.exchange.tradingActive &&
      this.now() - this.exchangeAt < 30_000
    );
  }
  private validFee(game: KalshiGame) {
    return (
      game.fee.known &&
      this.now() - game.fee.observedAt < 60_000 &&
      Number.isInteger(game.fee.multiplier * 10000)
    );
  }
  private coverage() {
    return [...this.games.values()].some(
      (g) =>
        g.clock.reliable &&
        this.now() - g.clock.observedAt <= 90_000 &&
        g.clock.observedAt <= this.now() + 5000 &&
        g.milestoneId,
    );
  }
  private gates() {
    return [
      {
        label: "Account connected",
        ok: Boolean(this.credentials) && this.freshAccount(),
        detail: this.accountMessage,
      },
      {
        label: "Fresh game-clock coverage",
        ok: this.coverage(),
        detail: this.coverage()
          ? "Verified college-football clock data is available. Every purchased game is checked again."
          : "Waiting for a verified, fresh college-football game clock near kickoff.",
      },
      {
        label: "Exchange available",
        ok: this.freshExchange(),
        detail: this.freshExchange()
          ? "Kalshi reports trading is available."
          : "Waiting for a fresh exchange status confirming trading is available.",
      },
      {
        label: "Orders reconciled",
        ok:
          this.pending("live").length === 0 && this.mismatchTickers.size === 0,
        detail:
          this.pending("live").length || this.mismatchTickers.size
            ? "An order or position needs exchange confirmation. New orders are blocked."
            : "No unresolved Scout live orders or position differences.",
      },
      {
        label: "Verified market fees",
        ok: [...this.games.values()].some((g) => this.validFee(g)),
        detail:
          "Live purchases require current fees and supported price increments for that exact market.",
      },
      {
        label: "Separate trading records",
        ok:
          this.state.mode === "live" ||
          this.modeHoldings("practice").length === 0,
        detail:
          "Close practice positions before changing modes. Both histories are kept.",
      },
    ];
  }
  snapshot(csrf = ""): Dashboard {
    const mode = this.state.mode,
      risk = this.risk(),
      gates = this.gates();
    const performance = buildPerformance({
      state: this.state,
      books: new Map(this.modeHoldings().flatMap(p => {
        const b = this.decisionBook(p.ticker);
        return b ? [[p.ticker, b] as const] : [];
      })),
      markets: new Map(this.modeHoldings().map(p => {
        const game = this.games.get(p.ticker) ?? p.game as KalshiGame;
        return [p.ticker, { marketOpen: Boolean(game?.marketOpen), feeSchedule: game && this.validFee(game) ? this.fees(game) : null }];
      })),
      now: this.now(),
    });
    const lossStopped =
      this.state.lossStoppedOn?.[mode] ===
      tradingDay(this.now(), this.state.settings.timezone);
    const games: GameView[] = [...this.games.values()]
      .sort(
        (a, b) =>
          a.kickoffAt - b.kickoffAt ||
          a.marketTicker.localeCompare(b.marketTicker),
      )
      .map((g) => {
        const b = this.currentBook(g.marketTicker),
          fresh = b?.valid && b.observedAt <= this.now() + 5000 && this.now() - b.observedAt <= 30_000;
        const decision = this.decisions.get(g.marketTicker);
        const c = g.clock;
        const distant = g.kickoffAt - this.now() > 60 * 60_000;
        return {
          id: g.id,
          ticker: g.marketTicker,
          title: g.title,
          team: g.team,
          kickoffAt: g.kickoffAt,
          status: c.status,
          clock:
            c.status === "in_progress"
              ? `Q${c.period} · ${Math.floor((c.secondsRemaining || 0) / 60)}:${String((c.secondsRemaining || 0) % 60).padStart(2, "0")}`
              : c.status === "pregame"
                ? "Before kickoff"
                : c.status === "unknown"
                  ? "Clock not yet verified"
                  : c.status,
          ask: fresh ? (b.asks[0]?.price ?? null) : g.indicativeAsk,
          bid: fresh ? (b.bids[0]?.price ?? null) : g.indicativeBid,
          indicative: !fresh,
          eligible: decision?.action === "buy",
          reason: distant
            ? "Entry window opens one hour before kickoff."
            : decision?.message || "Checking game data.",
          reliable: c.reliable,
        };
      });
    return {
      mode,
      paused: this.state.paused,
      settings: this.state.settings,
      games,
      performance,
      positions: this.modeHoldings().map((p) => {
        const b = this.currentBook(p.ticker),
          fresh = b?.valid && b.observedAt <= this.now() + 5000 && this.now() - b.observedAt <= 30_000,
          bid = fresh ? (b.bids[0]?.price ?? null) : null;
        const liquidation = performance.holdings.find(h => h.holdingId === p.id)?.liquidation;
        return {
          id: p.id,
          title: p.title,
          team: p.team,
          quantity: p.quantity,
          cost: (p.costMicros + p.entryFeesMicros) / 100,
          entry: p.initialAveragePrice,
          target: p.initialAveragePrice * 2,
          bid,
          value: liquidation?.status === "complete" && liquidation.netProceedsMicros !== null ? liquidation.netProceedsMicros / 100 : null,
          status: p.exitReason || "Watching the price and clock.",
          openedAt: p.openedAt,
        };
      }),
      history: this.store.history().filter((e) => e.mode === mode),
      metrics: {
        committed: risk.openCost + risk.pendingCost,
        realized:
          this.state.realized
            .filter((r) => r.mode === mode)
            .reduce((s, r) => s + r.micros, 0) / 100,
        today: this.today() / 100,
        trades: this.state.holdings.filter(
          (h) => h.mode === mode && h.quantity === 0,
        ).length,
      },
      health: {
        feed: this.stream?.getStatus() ?? {
          state: "disabled", message: "Public price checks are available. Streaming requires Kalshi API credentials.",
          subscribedMarkets: 0, readyMarkets: 0, lastMessageAt: null, reconnects: 0,
        },
        market:
          this.lastScan && this.now() - this.lastScan < 90_000
            ? "Connected to Kalshi"
            : "Waiting for market data",
        clock: this.coverage()
          ? "Verified clocks available"
          : "Waiting for coverage",
        lastScan: this.lastScan,
        error: this.error,
        running: !this.stopped,
      },
      gates,
      liveReady: gates.every((g) => g.ok),
      keyConfigured: Boolean(this.credentials),
      unresolved: this.pending().length,
      csrf,
      ...(lossStopped
        ? {
            entryNotice:
              "The daily loss limit was reached. New purchases remain stopped until the next calendar day, even if later exits recover money.",
          }
        : {}),
    };
  }
  async tick() {
    if (this.options.offline) {
      this.error =
        "Offline test workspace. Public market requests are disabled.";
      return;
    }
    try {
      const now = this.now();
      let scanSucceeded = false;
      let networkFailure = false;
      if (now - this.exchangeAt > 10_000) {
        try {
          this.exchange = await this.market.getExchangeStatus();
          this.exchangeAt = this.now();
        } catch {
          networkFailure = true;
          this.exchange = { exchangeActive: false, tradingActive: false };
        }
      }
      // Reconcile first, including after a crash between submitting and saving the response.
      if (this.credentials) await this.reconcile();
      if (now - this.lastDiscovery >= 60_000 && !this.discoveryTask) {
        if (this.modeHoldings().length) this.discoverWithoutBlockingExits();
        else {
        try {
          const discovery = await this.market.discoverCollegeFootball();
          this.applyDiscovery(discovery);
          scanSucceeded = true;
        } catch (e) {
          networkFailure = true;
          this.error = `Game discovery is unavailable. Existing positions are still managed. ${this.safeError(e)}`;
        }
        this.lastDiscovery = this.now();
        }
      }
      this.syncStreamMarkets();
      await this.flushPriceUpdates();
      const failedRefreshes: string[] = [];
      const refresh = async (targets: string[]) => {
        for (let offset = 0; offset < targets.length; offset += 3) {
          await Promise.all(
            targets.slice(offset, offset + 3).map(async (ticker) => {
              if (await this.refreshGame(ticker)) scanSucceeded = true;
              else failedRefreshes.push(ticker);
            }),
          );
          await this.flushPriceUpdates();
        }
      };
      // Refresh and manage holdings before spending requests on candidate scouting.
      const held = this.modeHoldings();
      const heldTickers = new Set(held.map((p) => p.ticker));
      await refresh([...heldTickers]);
      for (const p of held) await this.managePosition(p);
      const candidates = [...this.games.values()]
        .filter(
          (g) =>
            !heldTickers.has(g.marketTicker) &&
            g.kickoffAt - this.now() <= 65 * 60_000 &&
            g.kickoffAt - this.now() >= 5 * 60_000 &&
            (g.indicativeAsk === null || g.indicativeAsk < 1000),
        )
        .sort((a, b) => a.marketTicker.localeCompare(b.marketTicker));
      const selected: string[] = [];
      for (let i = 0; i < Math.min(12, candidates.length); i++)
        selected.push(
          candidates[(this.candidateCursor + i) % candidates.length]!
            .marketTicker,
        );
      this.candidateCursor = candidates.length
        ? (this.candidateCursor + selected.length) % candidates.length
        : 0;
      await refresh(selected);
      if (scanSucceeded) this.lastScan = this.now();
      if (failedRefreshes.length)
        this.error =
          "Some game clocks or market prices could not refresh. Affected games wait for fresh data; existing exits remain managed.";
      for (const game of [...this.games.values()].sort(
        (a, b) =>
          a.kickoffAt - b.kickoffAt ||
          a.marketTicker.localeCompare(b.marketTicker),
      )) {
        await this.considerEntry(game);
      }
      this.failures =
        networkFailure || failedRefreshes.length ? this.failures + 1 : 0;
      this.syncStreamMarkets();
    } catch (e) {
      this.failures++;
      const message = this.safeError(e);
      this.error = message;
      if (this.transientDecision.get("error") !== message) {
        this.transientDecision.set("error", message);
        this.log("connection", "Connection needs attention", message);
      }
    }
  }
  private async considerEntry(game: KalshiGame) {
    let decision = decideEntry({
      game,
      book: this.decisionBook(game.marketTicker),
      risk: this.risk(false),
      now: this.now(),
      settings: this.settings(),
      feeSchedule: this.fees(game),
    });
    if (!this.validFee(game))
      decision = {
        action: "skip",
        reason: "invalid_data",
        message: "Skipped: current fees could not be verified.",
      };
    if (
      this.state.mode === "live" &&
      this.externalTickers.has(game.marketTicker)
    )
      decision = {
        action: "skip",
        reason: "invalid_data",
        message: "Skipped: this market already has activity outside Scout.",
      };
    this.decisions.set(game.marketTicker, decision);
    const untilKickoff = game.kickoffAt - this.now();
    const decisionKey = `${this.state.mode}:${game.marketTicker}`;
    if (
      untilKickoff <= 60 * 60_000 &&
      untilKickoff >= 5 * 60_000 &&
      this.transientDecision.get(decisionKey) !== decision.reason
    ) {
      this.transientDecision.set(decisionKey, decision.reason);
      this.log(
        "decision",
        `${game.team}: ${decision.action === "buy" ? "entry rules passed" : "watching"}`,
        decision.message,
      );
    }
    if (
      decision.action === "buy" &&
      !this.state.paused &&
      this.pending().length === 0 &&
      this.freshExchange()
    ) {
      if (
        this.state.mode === "live" &&
        (!this.freshAccount() ||
          !this.coverage() ||
          this.mismatchTickers.size)
      )
        return;
      // The account cash limit is additional to strategy limits.
      if (
        this.state.mode === "live" &&
        decision.order!.maxCost > this.balance
      )
        return;
      await this.execute(game, decision);
    }
  }
  private async refreshGame(ticker: string): Promise<boolean> {
    const previous =
      this.games.get(ticker) ||
      (this.modeHoldings().find((p) => p.ticker === ticker)?.game as
        KalshiGame | undefined);
    try {
      const [g] = await Promise.all([
        this.market.getGame(ticker),
        this.refreshBook(ticker),
      ]);
      this.games.set(ticker, g);
      return true;
    } catch {
      if (previous) {
        this.games.set(ticker, {
          ...previous,
          clock: { ...previous.clock, status: "unknown", reliable: false },
        });
      }
      this.books.delete(ticker);
      // A clock request failing must not prevent an exit if the order book is fresh.
      try {
        await this.refreshBook(ticker);
      } catch {
        /* remain paused on missing market data */
      }
      return false;
    }
  }
  private async refreshBook(ticker: string) {
    if (this.stream?.getBook(ticker)) return;
    this.books.set(ticker, await this.market.getOrderbook(ticker));
  }
  private async managePosition(p: Holding) {
    if (p.quantity <= 0) return;
    const game = this.games.get(p.ticker) || (p.game as KalshiGame);
    if (!game) return;
    p.game = game;
    if (this.pending(p.mode).some((i) => i.ticker === p.ticker)) {
      p.exitReason = "Waiting for exchange confirmation before another order.";
      return;
    }
    if (
      p.mode === "practice" &&
      !game.marketOpen &&
      game.settledAt &&
      game.settledAt <= this.now() &&
      game.settlementPrice !== null &&
      game.settlementPrice !== undefined
    ) {
      const revenue = quantityHundredths(p.quantity) * game.settlementPrice;
      this.finishSettlement(
        p,
        revenue,
        game.settledAt,
        "Practice settlement estimate",
      );
      return;
    }
    const decision = decideExit({
      game,
      book: this.decisionBook(p.ticker),
      position: {
        quantity: p.quantity,
        costBasis: Math.ceil(p.costMicros / 100),
        entryFees: Math.ceil(p.entryFeesMicros / 100),
        costBasisMicros: p.costMicros,
        entryFeesMicros: p.entryFeesMicros,
        initialCostMicros: p.initialCostMicros,
        initialQuantityHundredths: p.initialQuantityHundredths,
      },
      now: this.now(),
      settings: this.settings(),
      feeSchedule: this.fees(game),
      forceClose: p.forceClose,
    });
    // Once a time/clock/manual exit is required, keep trying even if later updates recover.
    if (decision.exitReason && decision.exitReason !== "profit_target")
      p.forceClose = true;
    p.exitReason = decision.message;
    if (decision.reason === "profit_target" && !this.validFee(game)) {
      p.exitReason = "Waiting for verified fees before attempting a profit-taking sale.";
      this.store.save(this.state);
      return;
    }
    this.store.save(this.state);
    if (decision.action === "sell" && this.freshExchange()) {
      if (
        p.mode === "live" &&
        (!this.freshAccount() || this.mismatchTickers.has(p.ticker))
      )
        return;
      await this.execute(game, decision, p);
    }
  }
  private async execute(
    game: KalshiGame,
    decision: StrategyDecision,
    holding?: Holding,
  ) {
    const order = decision.order;
    if (!order || !(decision.action === "buy" || decision.action === "sell"))
      return;
    if (!isValidPrice(order.limitPrice, game.priceRanges)) return;
    const intent: Intent = {
      id: `fh_${randomUUID()}`,
      mode: this.state.mode,
      ticker: game.marketTicker,
      gameId: game.id,
      holdingId: holding?.id || randomUUID(),
      action: decision.action,
      quantity: order.quantity,
      price: order.limitPrice,
      reserved: decision.action === "buy" ? order.maxCost : 0,
      createdAt: this.now(),
      status: "pending",
      reason: decision.message,
      fillIds: [],
      game,
    };
    this.state.intents.push(intent);
    if (intent.action === "buy")
      this.state.entered.push(`${intent.mode}:${game.id}`);
    // Durable reservation must commit before any network mutation.
    this.log(
      "order",
      `${intent.action === "buy" ? "Purchase" : "Exit"} planned for ${game.team}`,
      decision.message,
    );
    if (intent.mode === "practice") {
      const fills = order.fills.map((f, i): KalshiFill => ({
        id: `${intent.id}_${i}`,
        orderId: intent.id,
        ticker: intent.ticker,
        action: intent.action,
        quantity: f.quantity,
        quantityHundredths: quantityHundredths(f.quantity),
        price: f.price,
        costMicros: f.price * quantityHundredths(f.quantity),
        feeMicros: f.fees * 100,
        createdAt: this.now(),
      }));
      this.applyFills(intent, fills);
      this.paperLiquidity.consume(intent.ticker, intent.action, order.fills);
      intent.status = "done";
      intent.reserved = 0;
      this.store.save(this.state);
      return;
    }
    try {
      const streamed = Boolean(this.stream?.getBook(intent.ticker));
      const bookDeadline = Math.min(
        (this.currentBook(intent.ticker)?.observedAt ?? 0) + 30_000,
        this.now() + (streamed ? 2000 : 30_000),
      );
      const validUntil =
        intent.action === "buy"
          ? Math.min(
              bookDeadline,
              game.clock.observedAt + 90_000,
              game.kickoffAt - 5 * 60_000,
              game.fee.observedAt + 60_000,
            )
          : bookDeadline;
      const response = await this.account.submitOrder({
        ticker: intent.ticker,
        action: intent.action,
        quantity: intent.quantity,
        price: intent.price,
        clientOrderId: intent.id,
        priceRanges: game.priceRanges,
        fee: game.fee,
        validUntil,
        validateBeforeSubmit: () => {
          const b = streamed ? this.stream?.getBook(intent.ticker) : this.currentBook(intent.ticker);
          return Boolean(b?.valid && this.now() <= validUntil && this.freshExchange() &&
            (intent.action === "sell" || !this.state.paused));
        },
      });
      intent.orderId = response.orderId;
      intent.acknowledgedFilled = response.filledQuantity;
      this.store.save(this.state);
      await this.resolveIntent(intent);
    } catch (e) {
      // Once the POST was acknowledged, a later GET failure cannot reject that order.
      if (
        !intent.orderId &&
        e instanceof KalshiApiError &&
        !e.ambiguous &&
        e.status !== null &&
        [400, 401, 403, 404, 422, 429].includes(e.status)
      ) {
        intent.status = "done";
        intent.reserved = 0;
        this.log("order", "Order was not accepted", this.safeError(e));
      } else {
        intent.status = "uncertain";
        this.log(
          "order",
          "Awaiting exchange confirmation",
          "Scout saved this order before sending it. It will check for fills before another order.",
        );
      }
    }
    this.accountOk = false; // A new account snapshot is required before the next order.
  }
  applyFills(intent: Intent, fills: KalshiFill[]) {
    const game = intent.game as KalshiGame;
    for (const f of [...fills].sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    )) {
      if (
        f.ticker !== intent.ticker ||
        f.action !== intent.action ||
        (intent.orderId && f.orderId !== intent.orderId)
      )
        throw new Error("Exchange fill does not match the saved order.");
      if (
        !f.id ||
        f.quantityHundredths !== quantityHundredths(f.quantity) ||
        f.quantityHundredths <= 0 ||
        ![f.costMicros, f.feeMicros, f.price, f.createdAt].every(
          Number.isSafeInteger,
        ) ||
        f.costMicros < 0 ||
        f.feeMicros < 0 ||
        f.price <= 0 ||
        f.price >= 10_000 ||
        f.costMicros !== f.price * f.quantityHundredths ||
        (intent.action === "buy"
          ? f.price > intent.price
          : f.price < intent.price)
      )
        throw new Error(
          "Exchange fill has invalid amounts or violates the saved limit.",
        );
      if (intent.fillIds.includes(f.id)) {
        const previous = intent.fillRecords?.[f.id];
        if (!previous) continue;
        if (
          previous.quantityHundredths !== f.quantityHundredths ||
          previous.costMicros !== f.costMicros
        )
          throw new Error(
            "An exchange fill changed its executed quantity or price.",
          );
        const delta = f.feeMicros - previous.feeMicros;
        if (delta) {
          const p = this.state.holdings.find((h) => h.id === intent.holdingId);
          if (intent.action === "buy") {
            if (
              !p ||
              quantityHundredths(p.quantity) !== p.initialQuantityHundredths ||
              p.entryFeesMicros + delta < 0
            )
              throw new Error(
                "A fee adjustment needs position reconciliation.",
              );
            p.entryFeesMicros += delta;
          } else this.recordRealized(f.createdAt, intent.mode, -delta);
          intent.appliedFeeMicros = (intent.appliedFeeMicros ?? 0) + delta;
          previous.feeMicros = f.feeMicros;
          this.log(
            "fee",
            "Exchange fee confirmed",
            "Updated the recorded fee to the confirmed exchange amount.",
            intent.action === "sell" ? -delta : undefined,
            intent.mode,
          );
        }
        continue;
      }
      const applied =
        (intent.appliedQuantityHundredths ?? 0) + f.quantityHundredths;
      if (
        !Number.isSafeInteger(applied) ||
        applied > quantityHundredths(intent.quantity)
      )
        throw new Error("Exchange fills exceed the submitted quantity.");
      let p = this.state.holdings.find((h) => h.id === intent.holdingId);
      intent.fillRecords ??= {};
      intent.fillRecords[f.id] = {
        quantityHundredths: f.quantityHundredths,
        costMicros: f.costMicros,
        feeMicros: f.feeMicros,
      };
      if (intent.action === "buy") {
        if (!p) {
          p = {
            id: intent.holdingId,
            mode: intent.mode,
            gameId: intent.gameId,
            ticker: intent.ticker,
            title: game.title,
            team: game.team,
            quantity: 0,
            costMicros: 0,
            entryFeesMicros: 0,
            openedAt: f.createdAt,
            initialAveragePrice: 0,
            initialCostMicros: 0,
            initialQuantityHundredths: 0,
            forceClose: false,
            game,
          };
          this.state.holdings.push(p);
        }
        p.quantity =
          (quantityHundredths(p.quantity) + f.quantityHundredths) / 100;
        p.costMicros += f.costMicros;
        p.entryFeesMicros += f.feeMicros;
        p.initialAveragePrice = p.costMicros / quantityHundredths(p.quantity);
        p.initialCostMicros = p.costMicros;
        p.initialQuantityHundredths = quantityHundredths(p.quantity);
        intent.appliedQuantityHundredths = applied;
        intent.appliedCostMicros =
          (intent.appliedCostMicros ?? 0) + f.costMicros;
        intent.appliedFeeMicros = (intent.appliedFeeMicros ?? 0) + f.feeMicros;
        intent.fillIds.push(f.id);
        this.log(
          "buy",
          `Bought ${f.quantity} ${game.team} contracts`,
          `${intent.mode === "practice" ? "Simulated" : "Confirmed"} fill at ${(f.price / 100).toFixed(2)}¢, including ${(f.feeMicros / 1e6).toFixed(4)} dollars in ${intent.mode === "practice" ? "estimated " : ""}fees.`,
          undefined,
          intent.mode,
        );
      } else {
        if (!p || f.quantityHundredths > quantityHundredths(p.quantity))
          throw new Error("Exchange sale exceeds Scout’s recorded holdings.");
        const held = quantityHundredths(p.quantity);
        const cost = Number(
          (BigInt(p.costMicros) * BigInt(f.quantityHundredths)) / BigInt(held),
        );
        const fees = Number(
          (BigInt(p.entryFeesMicros) * BigInt(f.quantityHundredths)) /
            BigInt(held),
        );
        const net = f.costMicros - f.feeMicros - cost - fees;
        p.quantity = (held - f.quantityHundredths) / 100;
        p.costMicros -= cost;
        p.entryFeesMicros -= fees;
        this.recordRealized(f.createdAt, p.mode, net);
        intent.appliedQuantityHundredths = applied;
        intent.appliedCostMicros =
          (intent.appliedCostMicros ?? 0) + f.costMicros;
        intent.appliedFeeMicros = (intent.appliedFeeMicros ?? 0) + f.feeMicros;
        intent.fillIds.push(f.id);
        this.log(
          "sell",
          `Sold ${f.quantity} ${game.team} contracts`,
          `${intent.mode === "practice" ? "Simulated" : "Confirmed"} sale at ${(f.price / 100).toFixed(2)}¢. ${p.quantity ? `${p.quantity} contracts remain open.` : "Position closed."}`,
          net,
          intent.mode,
        );
      }
    }
  }
  private async resolveIntent(intent: Intent) {
    let order: KalshiOrder | undefined;
    if (intent.orderId) order = await this.account.getOrder(intent.orderId);
    else
      order = (
        await this.account.getOrders({
          ticker: intent.ticker,
          minTs: Math.floor(intent.createdAt / 1000) - 60,
        })
      ).find((o) => o.clientOrderId === intent.id);
    if (!order) {
      intent.status = "uncertain";
      this.store.save(this.state);
      return;
    }
    if (
      order.clientOrderId !== intent.id ||
      order.ticker !== intent.ticker ||
      order.action !== intent.action ||
      order.price !== intent.price ||
      order.initialQuantity !== intent.quantity
    )
      throw new Error("Saved order does not match exchange details.");
    intent.orderId = order.id;
    this.store.save(this.state);
    const received = await this.account.getFills({
      orderId: order.id,
      ticker: intent.ticker,
    });
    const byId = new Map<string, KalshiFill>();
    for (const fill of received) {
      const previous = byId.get(fill.id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(fill))
        throw new Error("Exchange returned conflicting versions of a fill.");
      byId.set(fill.id, fill);
    }
    const fills = [...byId.values()];
    const count = fills.reduce((s, f) => s + f.quantityHundredths, 0);
    if (count > quantityHundredths(intent.quantity))
      throw new Error("Exchange fills exceed the submitted quantity.");
    if (intent.fillIds.some((id) => !byId.has(id))) {
      intent.status = "uncertain";
      this.store.save(this.state);
      return;
    }
    if (intent.appliedQuantityHundredths === undefined) {
      const previous = fills.filter((f) => intent.fillIds.includes(f.id));
      intent.appliedQuantityHundredths = previous.reduce(
        (s, f) => s + f.quantityHundredths,
        0,
      );
      intent.appliedCostMicros = previous.reduce((s, f) => s + f.costMicros, 0);
      intent.appliedFeeMicros = previous.reduce((s, f) => s + f.feeMicros, 0);
    }
    this.applyFills(intent, fills);
    if (order.status === "resting") {
      await this.account.cancelOrder(order.id, intent.ticker);
      intent.status = "uncertain";
    } else if (
      count === quantityHundredths(order.filledQuantity) &&
      count >= quantityHundredths(intent.acknowledgedFilled ?? 0) &&
      intent.appliedQuantityHundredths === count &&
      intent.appliedCostMicros === order.fillCostMicros &&
      intent.appliedFeeMicros === order.feeMicros
    ) {
      intent.status = "done";
      intent.reserved = 0;
    } else intent.status = "uncertain";
    this.store.save(this.state);
  }
  private finishSettlement(
    p: Holding,
    revenue: number,
    at: number,
    label: string,
  ) {
    const net = revenue - p.costMicros - p.entryFeesMicros;
    p.settlement = { at, revenueMicros: revenue, quantityHundredths: quantityHundredths(p.quantity) };
    p.quantity = 0;
    p.costMicros = 0;
    p.entryFeesMicros = 0;
    this.recordRealized(at, p.mode, net);
    this.log(
      "settlement",
      `${label}: ${p.team}`,
      "The remaining contracts reached a final result. This was a settlement, not a sale.",
      net,
      p.mode,
    );
  }
  private async reconcile() {
    try {
      for (const i of this.pending("live")) await this.resolveIntent(i);
      const [positions, orders, balance] = await Promise.all([
        this.account.getPositions(),
        this.account.getOrders({ status: "resting" }),
        this.account.getBalance(),
      ]);
      this.balance = balance.balance;
      this.externalTickers.clear();
      this.mismatchTickers.clear();
      const live = this.modeHoldings("live");
      for (const p of live) {
        const actual =
          positions.find((x) => x.ticker === p.ticker)?.quantity || 0;
        if (
          quantityHundredths(Math.abs(actual)) !==
            quantityHundredths(p.quantity) ||
          actual < 0
        ) {
          if (
            actual === 0 &&
            !this.pending("live").some((i) => i.ticker === p.ticker)
          ) {
            const settlements = await this.account.getSettlements({
              ticker: p.ticker,
              minTs: Math.floor(p.openedAt / 1000),
            });
            const s = settlements.find(
              (s) =>
                s.yesQuantity === p.quantity &&
                s.noQuantity === 0 &&
                s.settledAt >= p.openedAt,
            );
            if (s) {
              this.finishSettlement(
                p,
                s.revenueMicros,
                s.settledAt,
                "Exchange settlement",
              );
              continue;
            }
          }
          this.mismatchTickers.add(p.ticker);
          p.exitReason =
            "Account position differs from Scout records. Orders are paused for this market.";
        }
      }
      for (const p of positions)
        if (p.quantity !== 0 && !live.some((h) => h.ticker === p.ticker))
          this.externalTickers.add(p.ticker);
      for (const o of orders)
        if (!this.state.intents.some((i) => i.orderId === o.id)) {
          this.externalTickers.add(o.ticker);
          if (live.some((h) => h.ticker === o.ticker))
            this.mismatchTickers.add(o.ticker);
        }
      this.accountAt = this.now();
      this.accountOk =
        this.pending("live").length === 0 && this.mismatchTickers.size === 0;
      this.accountMessage = this.accountOk
        ? "Account checked. Existing activity outside Scout is excluded."
        : "Exchange records need confirmation. Orders remain blocked until they match.";
      this.store.save(this.state);
    } catch (e) {
      this.accountOk = false;
      this.accountMessage = this.safeError(e);
    }
  }
  requestPause() {
    this.state.paused = true;
    this.store.save(this.state);
  }
  async control(action: "pause" | "resume" | "close") {
    if (action === "resume") {
      if (this.state.mode === "live" && !this.gates().every((g) => g.ok))
        throw new Error(
          "Live checks are not ready. Open Settings for details.",
        );
      this.state.paused = false;
      this.log(
        "control",
        "Scouting started",
        "New purchases are allowed only when every entry and spending rule passes.",
      );
    } else {
      this.state.paused = true;
      if (action === "close")
        for (const p of this.modeHoldings()) {
          p.forceClose = true;
          p.exitReason =
            "Close requested. Waiting for fresh prices and available buyers.";
        }
      this.log(
        "control",
        action === "close"
          ? "Position exits requested"
          : "New purchases paused",
        action === "close"
          ? "Attempting to close Scout positions at available bids. Unfilled contracts remain managed."
          : "Existing positions continue to be monitored for exits.",
      );
    }
  }
  async setMode(mode: Mode, confirmation?: string) {
    if (mode === this.state.mode) return;
    if (this.modeHoldings().length || this.pending().length)
      throw new Error(
        "Close open positions and resolve outstanding orders before changing modes.",
      );
    if (mode === "live") {
      if (confirmation !== "ENABLE LIVE")
        throw new Error("Explicit live-mode confirmation is required.");
      if (this.credentials) await this.reconcile();
      if (!this.gates().every((g) => g.ok))
        throw new Error(
          "All readiness checks must pass before enabling live trading.",
        );
    }
    this.state.mode = mode;
    this.state.paused = true;
    this.account = this.factory(this.credentials, mode === "live");
    this.log(
      "control",
      mode === "live" ? "Live mode enabled" : "Practice mode enabled",
      "New purchases are paused. Start scouting when ready.",
    );
  }
  async setCredentials(credentials: Credentials) {
    if (
      this.state.mode === "live" ||
      this.modeHoldings("live").length ||
      this.pending("live").length
    )
      throw new Error(
        "Return to practice with no live positions or unresolved orders before changing account credentials.",
      );
    if (!credentials.keyId.trim() || !isAbsolute(credentials.privateKeyPath))
      throw new Error(
        "Enter a key ID and the full path to your private-key file.",
      );
    const candidate = this.factory(credentials, false);
    await candidate.getBalance();
    const temp = join(this.store.directory, "connection.tmp");
    writeFileSync(temp, JSON.stringify(credentials), { mode: 0o600 });
    renameSync(temp, join(this.store.directory, "connection.json"));
    this.credentials = credentials;
    this.account = candidate;
    this.configureStream();
    await this.reconcile();
    this.log(
      "settings",
      "Account connection saved",
      "The private-key file stays on this computer.",
    );
  }
  setSettings(settings: PersistentState["settings"]) {
    tradingDay(this.now(), settings.timezone);
    if (settings.perGame > settings.totalExposure)
      throw new Error("The per-game maximum must not exceed total exposure.");
    if (
      settings.timezone !== this.state.settings.timezone &&
      (this.modeHoldings().length || !this.state.paused)
    )
      throw new Error(
        "Pause scouting and close positions before changing the daily reset timezone.",
      );
    this.state.settings = settings;
    this.log(
      "settings",
      "Limits updated",
      "Your per-game, total exposure, and daily loss limits were saved.",
    );
  }
  private safeError(error: unknown) {
    return error instanceof KalshiApiError
      ? error.message
      : "Could not verify the latest exchange data. Scout will retry; open positions and order reservations remain recorded.";
  }
}
