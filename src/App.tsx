import { useEffect, useState } from "react";
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  CirclePause,
  Clock3,
  ExternalLink,
  Flag,
  FlaskConical,
  Gauge,
  History,
  LayoutDashboard,
  LoaderCircle,
  Play,
  Radio,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Wallet,
  X,
  AlertCircle,
} from "lucide-react";
import {
  cents,
  money,
  moneyMicros,
  request,
  type Dashboard,
  type Page,
  type GameView,
  type FeedHealth,
  type PerformanceSummary,
  type PositionView,
  type HoldingPerformance,
  type StrategyConfig,
} from "./api";

const pages: { name: Page; icon: typeof Gauge }[] = [
  { name: "Overview", icon: LayoutDashboard },
  { name: "Games", icon: Flag },
  { name: "Positions", icon: Wallet },
  { name: "Analytics", icon: Gauge },
  { name: "History", icon: History },
  { name: "Settings", icon: SlidersHorizontal },
];
function time(ms: number) {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
const dollarCents = (price: number) => Number((price * 100).toFixed(2));
const stageStatus = (status: string) => ({
  filled: "Filled", resting: "Resting", confirming: "Awaiting confirmation", planned: "Awaiting order",
  halftime: "Retained for halftime", hold_through_game: "Held through the game",
  fixed_target: "High target", trailing: "Trailing exit rules",
}[status] ?? status.replaceAll("_", " "));
export default function App() {
  const [page, setPage] = useState<Page>("Overview"),
    [data, setData] = useState<Dashboard | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [example, setExample] = useState(false),
    [confirm, setConfirm] = useState<"close" | "live" | null>(null),
    [phrase, setPhrase] = useState("");
  async function refresh() {
    try {
      setData(await request<Dashboard>("state"));
      setError("");
    } catch (e) {
      setError(
        (e as Error).message ||
          "Cannot reach Scout. Keep the launcher running.",
      );
    }
  }
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, []);
  async function act(path: string, body: unknown, message: string) {
    setBusy(true);
    setNotice("");
    try {
      await request(path, body, data?.csrf);
      await refresh();
      setNotice(message);
      setConfirm(null);
      setPhrase("");
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const d = data;
  return (
    <div className="shell">
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setPage("Overview");
          }}
        >
          <span className="brand-symbol">
            F<span>H</span>
          </span>
          <span>
            first half<span className="brand-sub">COLLEGE FOOTBALL SCOUT</span>
          </span>
        </a>
        <div className="workspace-label">YOUR WORKSPACE</div>
        <nav aria-label="Main navigation">
          {pages.map(({ name, icon: Icon }) => (
            <button
              key={name}
              className={page === name ? "nav-item active" : "nav-item"}
              onClick={() => setPage(name)}
            >
              <Icon size={19} />
              {name}
              {name === "Positions" && !!d?.positions.length && (
                <span className="nav-count">{d.positions.length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="practice-note">
            <FlaskConical size={20} />
            <strong>
              {d?.mode === "live" ? "Live trading" : "Room to practice"}
            </strong>
            <p>
              {d?.mode === "live"
                ? "Your rules are connected to real funds. Check positions and connection health."
                : "Real market data. Simulated money. Learn how your rules behave."}
            </p>
          </div>
          <button className="help-link" onClick={() => setExample(true)}>
            <CircleHelp size={17} />
            How the strategy works
            <ArrowUpRight size={15} />
          </button>
          <div className="local-tag">
            <span className="dot" />
            Running on your computer
          </div>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <span>
            Workspace <ChevronRight size={14} /> <strong>{page}</strong>
          </span>
          <div className="top-actions">
            <span className={`mode-pill ${d?.mode === "live" ? "live" : ""}`}>
              <FlaskConical size={14} />
              {d?.mode === "live" ? "LIVE MONEY" : "PRACTICE MODE"}
            </span>
            <button
              className="avatar"
              onClick={() => setPage("Settings")}
              aria-label="Open settings"
            >
              <Settings2 size={19} />
            </button>
          </div>
        </header>
        <div className="content">
          {error && (
            <div role="alert" className="alert danger">
              <AlertCircle size={20} />
              <div>
                <strong>Connection interrupted</strong>
                <p>{error} Trading cannot continue while the app is offline.</p>
              </div>
              <button onClick={() => void refresh()}>Retry</button>
            </div>
          )}
          {notice && (
            <div role="status" className="alert">
              <CheckCircle2 size={19} />
              <span>{notice}</span>
              <button
                aria-label="Dismiss message"
                onClick={() => setNotice("")}
              >
                <X size={17} />
              </button>
            </div>
          )}
          {!d ? (
            <div className="loading">
              <LoaderCircle className="spin" />
              Connecting to your workspace…
            </div>
          ) : (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">COLLEGE FOOTBALL / GAME WINNERS</div>
                  <h1>
                    {page === "Overview"
                      ? "Your first-half game plan."
                      : page === "Games"
                        ? "Find your next opportunity."
                        : page === "Positions"
                          ? "Every position, in view."
                          : page === "Analytics"
                            ? "Test the underdog idea."
                          : page === "History"
                            ? "Know what happened."
                            : "Make it your game plan."}
                  </h1>
                  <p>
                    {page === "Overview"
                      ? "Small entries. Clear targets. A planned exit."
                      : page === "Games"
                        ? "Available prices and a plain-language reason for every decision."
                        : page === "Positions"
                          ? "Follow your entries, targets, and outstanding exits."
                          : page === "Analytics"
                            ? "Compare 1¢–10¢ entries using observed bids and results after fees."
                          : page === "History"
                            ? "A record of decisions, fills, and results after fees."
                            : "Start with practice. Connect your account when you’re ready."}
                  </p>
                </div>
                <div className="heading-actions">
                  {page !== "Settings" && (
                    <button
                      disabled={busy}
                      className={d.paused ? "btn primary" : "btn secondary"}
                      onClick={() =>
                        void act(
                          "control",
                          { action: d.paused ? "resume" : "pause" },
                          d.paused
                            ? "Scouting started. Games must meet every rule before a purchase."
                            : "New purchases paused. Existing positions remain managed.",
                        )
                      }
                    >
                      {busy ? (
                        <LoaderCircle className="spin" size={17} />
                      ) : d.paused ? (
                        <Play size={16} />
                      ) : (
                        <CirclePause size={17} />
                      )}{" "}
                      {d.paused ? "Start scouting" : "Pause new buys"}
                    </button>
                  )}
                </div>
              </div>
              {d.mode === "live" && (
                <div className="live-banner">
                  <Radio size={18} />
                  Live money is enabled. Purchases and sales use your Kalshi
                  account.
                </div>
              )}
              {d.entryNotice && (
                <div className="alert">
                  <ShieldCheck size={19} />
                  <span>{d.entryNotice}</span>
                </div>
              )}
              {d.unresolved > 0 && (
                <div className="alert danger">
                  <AlertCircle />
                  <div>
                    <strong>
                      {d.unresolved} order{d.unresolved !== 1 ? "s" : ""}{" "}
                      awaiting confirmation
                    </strong>
                    <p>
                      Scout is checking the exchange before allowing further
                      orders. Funds remain reserved.
                    </p>
                  </div>
                </div>
              )}
              {page === "Overview" && (
                <>
                  <div className="metrics">
                    <Metric
                      label="Money committed"
                      value={money(d.metrics.committed)}
                      detail={`of ${money(d.settings.totalExposure)} maximum`}
                      icon={Wallet}
                    />
                    <Metric
                      label="Realized net result"
                      value={money(d.metrics.realized)}
                      detail={
                        d.mode === "practice"
                          ? "Simulated, after estimated fees"
                          : "Realized, after exchange fees"
                      }
                      icon={ArrowUpRight}
                    />
                    <Metric
                      label="Open positions"
                      value={String(d.positions.length).padStart(2, "0")}
                      detail={`${d.performance.closedTrades} completed ${d.mode === "practice" ? "practice " : ""}trades`}
                      icon={Flag}
                    />
                    <Metric
                      label="Today's result"
                      value={money(d.metrics.today)}
                      detail={`${money(d.settings.dailyLoss)} daily loss limit`}
                      icon={ShieldCheck}
                    />
                  </div>
                  <div className="overview-grid">
                    <section className="strategy-card">
                      <div className="strategy-title">
                        <span className="eyebrow">THE FIRST-HALF STRATEGY</span>
                        <span className="small-tag">YOUR RULES</span>
                      </div>
                      <h2>
                        Buy low. Catch a jump.
                        <br />
                        Sell in stages.
                      </h2>
                      <div className="rule-steps">
                        <div>
                          <span className="step-no">01 / ENTER</span>
                          <strong>
                            {dollarCents(d.strategy?.min_entry_price ?? .01)}–{dollarCents(d.strategy?.max_entry_price ?? .10)}<span>¢</span>
                          </strong>
                          <p>
                            Buy {d.strategy?.entry_window_start_minutes ?? 60}–{d.strategy?.entry_window_end_minutes ?? 5} minutes
                            <br />
                            before kickoff
                          </p>
                        </div>
                        <ArrowRight size={21} />
                        <div>
                          <span className="step-no">02 / TARGET</span>
                          <strong>
                            {d.strategy?.take_profit_levels.filter(level => !level.runner).length ?? 3}<span> stages</span>
                          </strong>
                          <p>
                            Resting limit sells
                            <br />
                            sized to actual fills
                          </p>
                        </div>
                        <ArrowRight size={21} />
                        <div>
                          <span className="step-no">03 / EXIT</span>
                          <strong>{d.strategy?.halftime_exit_enabled === false ? "Custom" : `${Math.floor((d.strategy?.halftime_exit_seconds_remaining ?? 120) / 60)}:${String((d.strategy?.halftime_exit_seconds_remaining ?? 120) % 60).padStart(2, "0")}`}</strong>
                          <p>
                            {d.strategy?.halftime_exit_enabled === false ? "Configured exits" : "Q2 time remaining"}
                            <br />{d.strategy?.halftime_exit_mode === "leave_open" ? "Leave remainder open" : "Remaining exits stay managed"}
                          </p>
                        </div>
                      </div>
                      <div className="strategy-footer">
                        <span>
                          <ShieldCheck size={16} />
                          {money(d.settings.perGame)} maximum per game
                        </span>
                        <button onClick={() => setExample(true)}>
                          See an example <ArrowUpRight size={15} />
                        </button>
                      </div>
                    </section>
                    <section className="panel watch-panel">
                      <div className="section-top">
                        <h2>Scout status</h2>
                        <span
                          className={`status-pill ${d.paused ? "neutral" : ""}`}
                        >
                          <span className="dot" />
                          {d.paused ? "Paused" : "Watching"}
                        </span>
                      </div>
                      <FeedStatus feed={d.health.feed} market={d.health.market} />
                      <StatusLine
                        icon={Clock3}
                        label="Game-clock coverage"
                        text={d.health.clock}
                      />
                      <StatusLine
                        icon={Search}
                        label="Last scan"
                        text={
                          d.health.lastScan
                            ? time(d.health.lastScan)
                            : "Waiting for first scan"
                        }
                      />
                      <div className="scan-note">
                        {d.health.error ||
                          (d.paused
                            ? "Start scouting to allow practice purchases. Your rules stay in place."
                            : "Only games meeting every rule can be purchased. No match? Scout keeps watching.")}
                      </div>
                      <button
                        className="text-button"
                        onClick={() => setPage("Settings")}
                      >
                        View connection details <ArrowRight size={16} />
                      </button>
                    </section>
                  </div>
                  <PerformancePanel performance={d.performance} />
                  <section className="panel">
                    <div className="section-top">
                      <div>
                        <h2>
                          On the radar{" "}
                          <span className="count">{d.games.length}</span>
                        </h2>
                        <p>Game-winner markets available to scout</p>
                      </div>
                      <button
                        className="text-button"
                        onClick={() => setPage("Games")}
                      >
                        All games <ArrowRight size={16} />
                      </button>
                    </div>
                    <Games games={d.games.slice(0, 5)} />
                  </section>
                  <div className="bottom-note">
                    <BookOpen size={17} />
                    <span>
                      A price of 7¢ is a market price, not a verified 7% chance
                      of winning. Sales need an available buyer.
                    </span>
                    <button onClick={() => setExample(true)}>
                      Learn the basics
                    </button>
                  </div>
                </>
              )}
              {page === "Games" && <GamePage games={d.games} />}
              {page === "Analytics" && <BucketAnalytics data={d} />}
              {page === "Positions" && (
                <section className="panel">
                  <div className="section-top">
                    <div>
                      <h2>Open positions</h2>
                      <p>
                        {d.mode === "practice"
                          ? "Practice positions use simulated funds."
                          : "Only positions opened by Scout appear here."}
                      </p>
                    </div>
                    <button
                      className="btn secondary"
                      disabled={!d.positions.length || busy}
                      onClick={() => setConfirm("close")}
                    >
                      <ArrowDownLeft size={17} />
                      Close positions
                    </button>
                  </div>
                  {!d.positions.length ? (
                    <Empty
                      icon={Wallet}
                      title="No open positions"
                      text="When a game meets your entry rules, its position and exit target appear here."
                    />
                  ) : (
                    <div className="position-list">
                      {d.positions.map((p) => (
                        <PositionCard key={p.id} position={p} practice={d.mode === "practice"}
                          performance={d.performance.holdings.find((h) => h.holdingId === p.id)} />
                      ))}
                    </div>
                  )}
                  <div className="panel-foot">
                    A sale can fill partially or remain unfilled. Scout keeps
                    the remaining position visible and retries exits.
                  </div>
                </section>
              )}
              {page === "History" && (
                <>
                <PerformancePanel performance={d.performance} />
                <section className="panel">
                  <div className="section-top">
                    <div>
                      <h2>Activity log</h2>
                      <p>
                        Latest 300 records · all times shown in your browser’s
                        timezone
                      </p>
                    </div>
                    <span className="small-tag light">
                      {d.mode.toUpperCase()}
                    </span>
                  </div>
                  {!d.history.length ? (
                    <Empty
                      icon={History}
                      title="A fresh start"
                      text="Your decisions and results will appear here once you start scouting."
                    />
                  ) : (
                    <div className="activity-list">
                      {d.history.map((h, i) => (
                        <div className="activity" key={h.id || i}>
                          <span className="activity-icon">
                            {h.kind === "buy" ? (
                              <ArrowDownLeft size={18} />
                            ) : h.kind === "sell" ? (
                              <ArrowUpRight size={18} />
                            ) : (
                              <Clock3 size={18} />
                            )}
                          </span>
                          <div>
                            <strong>{h.title}</strong>
                            <p>{h.detail}</p>
                            <small>{time(h.at)}</small>
                          </div>
                          {h.netMicros !== undefined && (
                            <strong
                              className={
                                h.netMicros >= 0 ? "positive" : "negative"
                              }
                            >
                              {money(h.netMicros / 100)}
                            </strong>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
                </>
              )}
              {page === "Settings" && (
                <SettingsPanel
                  data={d}
                  busy={busy}
                  act={act}
                  onLive={() => {
                    setPhrase("");
                    setConfirm("live");
                  }}
                />
              )}
              <footer>
                <span>
                  First Half <span className="footer-slash">/</span> Your
                  personal market scout
                </span>
                <span>Keep the launcher running and your computer awake.</span>
              </footer>
            </>
          )}
        </div>
      </main>
      {example && (
        <div className="modal-backdrop" onClick={() => setExample(false)}>
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="example-title"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="modal-close"
              aria-label="Close example"
              onClick={() => setExample(false)}
            >
              <X />
            </button>
            <span className="eyebrow">
              ILLUSTRATIVE EXAMPLE · NO ORDER IS PLACED
            </span>
            <h2 id="example-title">From kickoff to cash-out.</h2>
            <p>
              The default ladder scales with the actual entry price. Here is a 1¢ example with 100 contracts filled.
            </p>
            <div className="example-flow">
              <div>
                <span>BEFORE KICKOFF</span>
                <strong>Buy at 1¢</strong>
                <p>
                  The purchase costs $1 before fees. The configured game budget includes purchase fees; fewer available contracts mean a smaller position.
                </p>
              </div>
              <div>
                <span>FIRST HALF</span>
                <strong>25 / 35 / 25 contracts</strong>
                <p>
                  On a 1¢ price grid: 25 at 2¢, 35 at 3¢, and 25 at 4¢. Limit orders wait for buyers; a displayed trade price does not prove a fill.
                </p>
              </div>
              <div>
                <span>Q2 · 2:00 LEFT</span>
                <strong>15-contract runner</strong>
                <p>
                  The default attempts to sell the runner and any unsold contracts before halftime. A missing bid or partial fill leaves a managed remainder.
                </p>
              </div>
            </div>
            <div className="callout">
              Targets, fractions, and timing are configurable. Fees reduce returns. Poor liquidity remains eligible, and the entire purchase cost can be lost.
            </div>
            <button className="btn primary" onClick={() => setExample(false)}>
              Got it <Check size={17} />
            </button>
          </section>
        </div>
      )}
      {confirm && (
        <div className="modal-backdrop">
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
          >
            <button
              className="modal-close"
              aria-label="Cancel"
              onClick={() => setConfirm(null)}
            >
              <X />
            </button>
            <span className="eyebrow">
              {confirm === "live" ? "REAL MONEY" : "POSITION MANAGEMENT"}
            </span>
            <h2 id="confirm-title">
              {confirm === "live"
                ? "Enable live trading?"
                : "Attempt to close every position?"}
            </h2>
            <p>
              {confirm === "live"
                ? `Scout will use your Kalshi account, with ${money(d?.settings.perGame || 0)} per game and ${money(d?.settings.totalExposure || 0)} total exposure. Purchases remain paused until you press Start scouting.`
                : "Scout will pause new purchases and attempt to sell at available bids. This can realize a loss. Unfilled contracts remain open and will be retried."}
            </p>
            {confirm === "live" && (
              <label className="field">
                Type ENABLE LIVE to confirm
                <input
                  value={phrase}
                  onChange={(e) => setPhrase(e.target.value)}
                  autoComplete="off"
                />
              </label>
            )}
            <div className="modal-actions">
              <button
                className="btn secondary"
                onClick={() => setConfirm(null)}
              >
                Cancel
              </button>
              <button
                className="btn primary"
                disabled={
                  busy || (confirm === "live" && phrase !== "ENABLE LIVE")
                }
                onClick={() =>
                  void act(
                    confirm === "live" ? "mode" : "control",
                    confirm === "live"
                      ? { mode: "live", confirmation: phrase }
                      : { action: "close" },
                    confirm === "live"
                      ? "Live mode enabled. Review your limits, then start scouting."
                      : "Exit attempts requested. Check Positions for remaining contracts.",
                  )
                }
              >
                {busy
                  ? "Working…"
                  : confirm === "live"
                    ? "Enable live mode"
                    : "Close positions"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
function Metric({
  label,
  value,
  detail,
  icon: Icon,
}: {
  label: string;
  value: string;
  detail: string;
  icon: typeof Gauge;
}) {
  return (
    <section className="metric">
      <div>
        {label}
        <Icon size={18} />
      </div>
      <strong>{value}</strong>
      <p>{detail}</p>
    </section>
  );
}
function PerformancePanel({ performance: p }: { performance: PerformanceSummary }) {
  const practice = p.mode === "practice";
  return (
    <section className="panel performance-panel" aria-labelledby="performance-title">
      <div className="section-top">
        <div>
          <h2 id="performance-title">Results after fees</h2>
          <p>{practice ? "Simulated fills and estimated fees" : "Confirmed Scout activity from your account"}</p>
        </div>
        <span className="small-tag light">{practice ? "PRACTICE RESULTS" : "CONFIRMED RESULTS"}</span>
      </div>
      <div className="performance-grid">
        <div className="performance-item">
          <span>{practice ? "Estimated fees recorded" : "Fees paid"}</span>
          <strong>{moneyMicros(p.recordedFeesMicros)}</strong>
          <p>Purchase and sale fees, including open positions.</p>
        </div>
        <div className="performance-item">
          <span>Completed trades</span>
          <strong>{p.closedTrades}</strong>
          <p>{p.wins} profitable · {p.losses} losing · {p.breakeven} even{p.unclassifiedClosed > 0 && ` · ${p.unclassifiedClosed} unclassified`}</p>
        </div>
        <div className="performance-item">
          <span>Reserved for pending buys</span>
          <strong>{moneyMicros(p.pendingPurchaseMicros)}</strong>
          <p>Part of money committed until the order is confirmed.</p>
        </div>
        <div className="performance-item">
          <span>Exit orders awaiting confirmation</span>
          <strong>{p.pendingExitOrders}</strong>
          <p>{p.partialExitPositions} partly sold position{p.partialExitPositions !== 1 ? "s" : ""} still open.</p>
        </div>
      </div>
      <div className="result-reconciliation">
        <span>Realized before fees <strong>{moneyMicros(p.realizedGrossMicros)}</strong></span>
        <span>Fees on realized activity <strong>{moneyMicros(p.realizedFeesMicros)}</strong></span>
        <span>{practice ? "Simulated realized net" : "Realized net"} <strong className={p.realizedNetMicros >= 0 ? "positive" : "negative"}>{moneyMicros(p.realizedNetMicros)}</strong></span>
      </div>
      <div className="open-estimate">
        <div>
          <span className="eyebrow">OPEN POSITIONS · ESTIMATE</span>
          <h3>{p.liquidation.complete ? "Net result if open positions sold now" : "Only part of your open position value is known"}</h3>
          <p>
            {p.openPositions === 0
              ? "No open positions to value."
              : p.liquidation.complete
                ? "Based on current buyers, available quantities, entry costs, and estimated sale fees."
                : `${p.liquidation.sellableQuantity} contracts have a current sale estimate; ${p.liquidation.unpricedQuantity} have no verified sale value.`}
          </p>
        </div>
        <div className="estimate-value">
          <strong>{moneyMicros(p.liquidation.netMicros)}</strong>
          <span>{p.liquidation.complete ? "Unrealized, after estimated fees" : "Full result unavailable"}</span>
          {!p.liquidation.complete && p.liquidation.sellableQuantity > 0 && (
            <small>{moneyMicros(p.liquidation.pricedNetMicros)} on the priced portion only</small>
          )}
        </div>
      </div>
      <div className="panel-foot">
        Estimates are separate from realized results. Prices and available buyers can change before a sale fills.
        {p.underfilledOrders > 0 && ` ${p.underfilledOrders} completed order${p.underfilledOrders !== 1 ? "s" : ""} filled only part of the requested quantity.`}
        {!p.feesComplete && " Some older fee records are incomplete; fee totals include only the records available."}
      </div>
    </section>
  );
}
function PositionCard({ position: p, performance: h, practice }: {
  position: PositionView;
  performance: HoldingPerformance | undefined;
  practice: boolean;
}) {
  const liquidation = h?.liquidation;
  const quoteNotes = {
    complete: "All remaining contracts have buyers at the quoted prices.",
    partial: "Buyers cover only part of this position. The rest has no quoted sale value.",
    no_buyers: "No buyers are available. The position remains open.",
    stale: "Waiting for a fresh price update before estimating a sale.",
    unavailable: "A current sale estimate is not available.",
    market_closed: "This market is closed. A sale estimate is not available.",
    fees_unverified: "Current fees could not be verified. A net sale estimate is not available.",
    invalid: "The price data could not be verified. A sale estimate is not available.",
  };
  return (
    <article className="position-card" aria-label={`${p.team} position`}>
      <div className="position-heading">
        <div><h3>{p.team}</h3><p>{p.title}</p></div>
        <span className={`position-status ${h?.partialExit || h?.unresolvedExit ? "waiting" : ""}`}>{p.status}</span>
      </div>
      <dl className="position-numbers">
        <div><dt>Contracts still open</dt><dd>{p.quantity}</dd></div>
        <div><dt>Average entry</dt><dd>{cents(p.entry)}</dd></div>
        <div><dt>{p.ladder?.length ? "Exit stages" : "Price target"}</dt><dd>{p.ladder?.length ?? cents(p.target)}</dd></div>
        <div><dt>Remaining cost + buy fees</dt><dd>{money(p.cost)}</dd></div>
      </dl>
      {!!p.ladder?.length && <div className="position-ladder">
        <div className="ladder-heading"><h4>Resting exit ladder</h4><span>Allocated from actual filled contracts</span></div>
        <div className="table-scroll"><table aria-label={`${p.team} exit ladder`}>
          <thead><tr><th>Stage</th><th>Target</th><th>Allocated</th><th>Sold</th><th>Remaining</th><th>Order status</th></tr></thead>
          <tbody>{p.ladder.map(level => <tr key={level.id}>
            <td>{level.label}</td><td>{level.targetPrice === null ? "Runner exit rules" : cents(level.targetPrice)}</td>
            <td>{level.quantity}</td><td>{level.soldQuantity}</td><td>{level.remainingQuantity}</td>
            <td><span>{stageStatus(level.status)}</span>{level.orderIds.length > 0 && <small title={level.orderIds.join(", ")}>{level.orderIds.length} order{level.orderIds.length === 1 ? "" : "s"} recorded</small>}</td>
          </tr>)}</tbody>
        </table></div>
      </div>}
      <div className="position-estimate">
        <span className="eyebrow">CURRENT CASH-OUT ESTIMATE{practice ? " · SIMULATED" : ""}</span>
        <dl className="position-numbers">
          <div><dt>Contracts with buyers</dt><dd>{liquidation?.sellableQuantity ?? "—"} <small>of {p.quantity}</small></dd></div>
          <div><dt>Sale proceeds after fees</dt><dd>{moneyMicros(liquidation?.netProceedsMicros ?? null)}</dd></div>
          <div><dt>Estimated sale fees</dt><dd>{moneyMicros(liquidation?.estimatedSaleFeesMicros ?? null)}</dd></div>
          <div><dt>Net gain / loss on all remaining</dt><dd>{moneyMicros(liquidation?.netMicros ?? null)}</dd></div>
        </dl>
        <p>{liquidation ? quoteNotes[liquidation.status] : "Waiting for a current sale estimate."}
          {liquidation?.status === "partial" && ` Estimated net on the ${liquidation.sellableQuantity} contracts with buyers: ${moneyMicros(liquidation.pricedNetMicros)}. ${liquidation.unpricedQuantity} contracts remain without a sale value.`}
          {liquidation && liquidation.status !== "complete" && " An unavailable value is not zero."}
        </p>
      </div>
      <div className="position-progress">
        <span>{h?.soldQuantity === null || h?.soldQuantity === undefined ? "Sold quantity unavailable" : `${h.soldQuantity} contracts sold so far`}</span>
        <span>{practice ? "Simulated realized net" : "Realized net"}: <strong>{moneyMicros(h?.realizedNetMicros ?? null)}</strong></span>
        {h?.unresolvedExit && <span className="pending-note"><Clock3 size={14} />Exit awaiting confirmation; remaining contracts stay open.</span>}
      </div>
      {p.journal && <details className="journal-details"><summary>First-half observations & entry details</summary>
        <dl className="position-numbers">
          <div><dt>Contracts requested</dt><dd>{p.journal.requestedQuantityHundredths / 100}</dd></div>
          <div><dt>Actual ask at entry</dt><dd>{cents(p.journal.entryQuote?.bestAsk ?? null)}</dd></div>
          <div><dt>Bid at entry</dt><dd>{cents(p.journal.entryQuote?.bestBid ?? null)}</dd></div>
          <div><dt>Spread at entry</dt><dd>{cents(p.journal.entryQuote?.spread ?? null)}</dd></div>
          <div><dt>Highest first-half bid</dt><dd>{cents(p.journal.firstHalf.highestBid)}</dd></div>
          <div><dt>Highest first-half ask</dt><dd>{cents(p.journal.firstHalf.highestAsk)}</dd></div>
          <div><dt>Highest observed trade</dt><dd>{cents(p.journal.firstHalf.highestTradePrice)}</dd></div>
          <div><dt>Halftime exit attempts</dt><dd>{p.journal.halftime.attempts.length}</dd></div>
        </dl>
        <p>{p.journal.firstHalf.observations} first-half observations · {p.journal.firstHalf.noBidObservations} without a bid. A target being reached is separate from sufficient buyers for every contract.</p>
        {p.journal.latestQuote && <p>Last observed depth: {p.journal.latestQuote.visibleBidQuantityHundredths / 100} contracts bid, {p.journal.latestQuote.visibleAskQuantityHundredths / 100} offered. Quoted gross exit value: {moneyMicros(p.journal.latestQuote.estimatedExit.grossProceedsMicros)} on {p.journal.latestQuote.estimatedExit.sellableQuantityHundredths / 100} contracts.</p>}
      </details>}
    </article>
  );
}
function StatusLine({
  icon: Icon,
  label,
  text,
}: {
  icon: typeof Gauge;
  label: string;
  text: string;
}) {
  return (
    <div className="status-line">
      <Icon size={18} />
      <div>
        <span>{label}</span>
        <strong>{text}</strong>
      </div>
    </div>
  );
}
function FeedStatus({ feed, market }: { feed: FeedHealth; market: string }) {
  const labels: Record<FeedHealth["state"], string> = {
    disabled: "Polling prices",
    idle: "Ready for active markets",
    connecting: "Connecting to streaming prices",
    syncing: "Syncing streaming prices",
    live: "Streaming prices",
    reconnecting: "Reconnecting · polling fallback",
    stopped: "Streaming stopped",
  };
  return (
    <div className={`feed-status ${feed.state === "live" ? "connected" : ""}`}>
      <div className="feed-heading">
        <Radio size={18} />
        <div>
          <span>Price feed</span>
          <strong>{labels[feed.state]}</strong>
        </div>
        <span className="dot" />
      </div>
      <p>{feed.message}</p>
      {feed.subscribedMarkets > 0 && (
        <small>
          {feed.readyMarkets} of {feed.subscribedMarkets} markets synced
          {feed.lastMessageAt && ` · Last update ${time(feed.lastMessageAt)}`}
        </small>
      )}
      <small>{market}</small>
    </div>
  );
}
function Empty({
  icon: Icon,
  title,
  text,
}: {
  icon: typeof Gauge;
  title: string;
  text: string;
}) {
  return (
    <div className="empty">
      <span>
        <Icon size={26} />
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}
function Games({ games }: { games: GameView[] }) {
  return !games.length ? (
    <Empty
      icon={Search}
      title="Waiting for the next matchup"
      text="Scout checks Kalshi for open college-football game-winner markets. No matching games are available in this view yet."
    />
  ) : (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Team / Matchup</th>
            <th>Kickoff</th>
            <th>Buy price</th>
            <th>Sell price</th>
            <th>Scout decision</th>
          </tr>
        </thead>
        <tbody>
          {games.map((g) => (
            <tr key={g.ticker}>
              <td>
                <div className="team-cell">
                  <span className="team-mark">
                    {g.team.substring(0, 2).toUpperCase()}
                  </span>
                  <div>
                    <strong>{g.team}</strong>
                    <small>{g.title}</small>
                  </div>
                </div>
              </td>
              <td>
                {time(g.kickoffAt)}
                <small>{g.clock || g.status}</small>
              </td>
              <td className={g.ask !== null && g.ask < 1000 ? "price" : ""}>
                {cents(g.ask)}
                {g.indicative && <small>Indicative</small>}
              </td>
              <td>
                {cents(g.bid)}
                {g.indicative && <small>Indicative</small>}
              </td>
              <td>
                <span className={`decision ${g.eligible ? "eligible" : ""}`}>
                  {g.eligible ? (
                    <CheckCircle2 size={14} />
                  ) : (
                    <Clock3 size={14} />
                  )}{" "}
                  {g.eligible ? "Meets entry rules" : "Watching"}
                </span>
                <small className="reason">{g.reason}</small>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function GamePage({ games }: { games: GameView[] }) {
  const [query, setQuery] = useState(""),
    [eligible, setEligible] = useState(false);
  return (
    <section className="panel">
      <div className="section-top">
        <h2>
          Game-winner markets <span className="count">{games.length}</span>
        </h2>
        <div className="filter-row">
          <label className="search">
            <Search size={17} />
            <input
              aria-label="Search games"
              placeholder="Find a team"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={eligible}
              onChange={(e) => setEligible(e.target.checked)}
            />
            Meets rules
          </label>
        </div>
      </div>
      <Games
        games={games.filter(
          (g) =>
            (!eligible || g.eligible) &&
            `${g.team} ${g.title}`.toLowerCase().includes(query.toLowerCase()),
        )}
      />
    </section>
  );
}
function NumberField({ label, value, change, min = 0, max, step = .01, hint }: {
  label: string; value: number | null; change: (value: number | null) => void;
  min?: number; max?: number; step?: number; hint?: string;
}) {
  return <label className="field">{label}<input type="number" min={min} max={max} step={step}
    value={value ?? ""} onChange={event => change(event.target.value === "" ? null : Number(event.target.value))} />
    {hint && <small>{hint}</small>}</label>;
}

function StrategyEditor({ config, perGame, busy, act }: {
  config: StrategyConfig; perGame: number; busy: boolean;
  act: (path: string, body: unknown, message: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<StrategyConfig>(() => structuredClone(config));
  const [raw, setRaw] = useState<string | null>(null);
  const [validation, setValidation] = useState("");
  const change = <K extends keyof StrategyConfig>(key: K, value: StrategyConfig[K]) => {
    setDraft(current => ({ ...current, [key]: value })); setRaw(null); setValidation("");
  };
  const levelChange = (index: number, value: StrategyConfig["take_profit_levels"][number]) =>
    change("take_profit_levels", draft.take_profit_levels.map((level, i) => i === index ? value : level));
  const allocated = draft.take_profit_levels.reduce((sum, level) => sum + level.fraction, 0) * 100;
  return <section className="panel settings-card wide strategy-settings" aria-labelledby="strategy-settings-title">
    <div className="section-top"><div><span className="eyebrow">YOUR STRATEGY</span><h2 id="strategy-settings-title">Small entries. A ladder of exits.</h2>
      <p>Saved changes apply to future positions. Existing positions keep their saved exit rules.</p></div><span className="small-tag light">1¢ IS ELIGIBLE</span></div>
    <form onSubmit={event => {
      event.preventDefault(); setValidation("");
      try {
        const candidate: unknown = raw === null ? draft : JSON.parse(raw);
        void act("strategy", candidate, "Strategy saved for future positions. Existing risk limits are unchanged.");
      } catch { setValidation("The advanced configuration is not valid JSON. Check commas, quotes, and brackets."); }
    }}>
      <div className="strategy-form-grid">
        <NumberField label="Lowest entry price (¢)" min={1} max={10} value={dollarCents(draft.min_entry_price)} change={value => change("min_entry_price", (value ?? 0) / 100)} />
        <NumberField label="Highest entry price (¢)" min={1} max={10} value={dollarCents(draft.max_entry_price)} change={value => change("max_entry_price", (value ?? 0) / 100)} />
        <NumberField label="Strategy maximum per game ($)" min={.01} value={draft.max_position_cost} change={value => change("max_position_cost", value)} hint={`Leave blank to inherit ${money(perGame)}. This setting can only lower your existing game budget; fees count toward it.`} />
        <NumberField label="Maximum simultaneous positions" min={1} step={1} value={draft.max_simultaneous_positions} change={value => change("max_simultaneous_positions", value)} hint="Leave blank to use your existing dollar exposure limit." />
        <NumberField label="Start buying minutes before kickoff" min={1} step={1} value={draft.entry_window_start_minutes} change={value => change("entry_window_start_minutes", value ?? 60)} />
        <NumberField label="Stop buying minutes before kickoff" min={0} step={1} value={draft.entry_window_end_minutes} change={value => change("entry_window_end_minutes", value ?? 0)} hint="Use zero when allowing a short post-kickoff grace period in advanced settings." />
      </div>
      <div className="liquidity-note"><CheckCircle2 size={18} /><p>Low volume, thin depth, wide spreads, and no bids remain eligible. Depth is recorded and used to estimate possible sales. Entry still needs an available ask inside your price range.</p></div>
      <div className="ladder-heading"><h3>Profit-taking stages</h3><span className={Math.abs(allocated - 100) < .00001 ? "positive" : "negative"}>{Number(allocated.toFixed(2))}% allocated · must total 100%</span></div>
      <p className="form-help">Each percentage uses contracts actually filled. Targets round up to the market’s valid price increment and stay below $1. Minimum gains are measured in cents.</p>
      <div className="ladder-editor">
        {draft.take_profit_levels.map((level, index) => <div className="ladder-edit-row" key={index}>
          <NumberField label={`Stage ${index + 1} share (%)`} min={.01} max={100} value={Number((level.fraction * 100).toFixed(4))} change={value => levelChange(index, { ...level, fraction: (value ?? 0) / 100 })} />
          <label className="field">Stage {index + 1} target type<select value={level.runner ? "runner" : level.absolute_price !== undefined && level.entry_multiple === undefined ? "absolute" : "multiple"}
            onChange={event => levelChange(index, event.target.value === "runner" ? { fraction: level.fraction, runner: true } : event.target.value === "absolute" ? { fraction: level.fraction, absolute_price: .03, min_absolute_gain: level.min_absolute_gain } : { fraction: level.fraction, entry_multiple: 2, min_absolute_gain: level.min_absolute_gain })}>
            <option value="multiple">Multiple of entry</option><option value="absolute">Fixed price in cents</option><option value="runner">Runner portion</option></select></label>
          {level.runner ? <div className="runner-label">Uses runner exit rules below.</div> : <>
            {level.absolute_price !== undefined && level.entry_multiple === undefined ? <NumberField label={`Stage ${index + 1} target (¢)`} min={.01} max={99.99} value={dollarCents(level.absolute_price)} change={value => levelChange(index, { ...level, absolute_price: (value ?? 0) / 100 })} />
              : <NumberField label={`Stage ${index + 1} entry multiple (×)`} min={1.01} value={level.entry_multiple ?? 2} change={value => levelChange(index, { ...level, entry_multiple: value ?? 0 })} />}
            <NumberField label={`Stage ${index + 1} minimum gain (¢)`} value={level.min_absolute_gain === undefined ? null : dollarCents(level.min_absolute_gain)} change={value => levelChange(index, { ...level, min_absolute_gain: value === null ? undefined : value / 100 })} />
          </>}
          <button type="button" className="remove-stage" aria-label={`Remove stage ${index + 1}`} disabled={draft.take_profit_levels.length === 1} onClick={() => change("take_profit_levels", draft.take_profit_levels.filter((_level, i) => i !== index))}><X size={17} /></button>
        </div>)}
      </div>
      <button className="text-button" type="button" disabled={draft.take_profit_levels.length >= 20} onClick={() => change("take_profit_levels", [...draft.take_profit_levels, { fraction: .1, entry_multiple: 5 }])}>Add a stage <ArrowRight size={15} /></button>
      <div className="strategy-form-grid">
        <label className="field">Runner exit mode<select value={draft.runner_exit_mode} onChange={event => change("runner_exit_mode", event.target.value as StrategyConfig["runner_exit_mode"])}>
          <option value="halftime">Sell at the first-half cutoff</option><option value="fixed_target">Fixed high target</option><option value="trailing">Trailing price exit</option><option value="hold_through_game">Hold through the game</option></select><small>The runner is the portion reserved after the earlier stages.</small></label>
        {draft.runner_exit_mode === "fixed_target" && <NumberField label="Runner target multiple (×)" min={1.01} value={draft.runner_entry_multiple} change={value => change("runner_entry_multiple", value ?? 8)} />}
        <label className="field">Halftime exit behavior<select value={draft.halftime_exit_mode} onChange={event => change("halftime_exit_mode", event.target.value as StrategyConfig["halftime_exit_mode"])}>
          <option value="marketable_limit">Limit through available buyers</option><option value="best_bid">Limit at the best bid</option><option value="aggressive_limit">Limit at the configured floor</option><option value="leave_open">Cancel targets and leave open</option></select><small>Profit orders are canceled and reconciled before the remaining exit is placed.</small></label>
        <NumberField label="Exit when seconds remain in Q2" step={1} max={900} value={draft.halftime_exit_seconds_remaining} change={value => change("halftime_exit_seconds_remaining", value ?? 0)} />
        <NumberField label="Halftime lowest sell price (¢)" min={.01} max={99.99} value={dollarCents(draft.halftime_limit_price)} change={value => change("halftime_limit_price", (value ?? 1) / 100)} />
      </div>
      <div className="strategy-toggles">
        <label className="check-label"><input type="checkbox" checked={draft.halftime_exit_enabled} onChange={event => change("halftime_exit_enabled", event.target.checked)} />Enable the first-half time exit</label>
        <label className="check-label"><input type="checkbox" checked={draft.repricing_enabled} onChange={event => change("repricing_enabled", event.target.checked)} />Allow periodic repricing</label>
        <label className="check-label"><input type="checkbox" checked={draft.trailing_enabled} onChange={event => change("trailing_enabled", event.target.checked)} />Enable trailing target behavior</label>
        <label className="check-label"><input type="checkbox" checked={draft.stop_loss_enabled} onChange={event => change("stop_loss_enabled", event.target.checked)} />Enable an optional price stop-loss</label>
      </div>
      <details className="advanced-strategy"><summary>Advanced configuration · every strategy parameter</summary>
        <p>Prices and gains below are in dollars; fractions use 0–1. Repricing intervals, trailing rules, runner targets, and the kickoff grace period are all configurable. Advanced edits take precedence when you save.</p>
        <label className="field">Strategy configuration JSON<textarea rows={22} spellCheck={false} value={raw ?? JSON.stringify(draft, null, 2)} onChange={event => setRaw(event.target.value)} /></label>
        <button className="text-button" type="button" onClick={() => { setRaw(null); setValidation(""); }}>Discard advanced edits</button>
      </details>
      {validation && <p role="alert" className="negative">{validation}</p>}
      <div className="strategy-save"><button className="btn primary" disabled={busy}>Save strategy</button><button type="button" className="btn secondary" onClick={() => { setDraft(structuredClone(config)); setRaw(null); setValidation(""); }}>Reset unsaved changes</button></div>
    </form>
  </section>;
}

function BucketAnalytics({ data }: { data: Dashboard }) {
  const [view, setView] = useState<"reach" | "returns">("reach");
  const report = data.bucketAnalytics;
  const percent = (value: number | null, ratio = false) => value === null ? "—" : `${Number((value * (ratio ? 100 : 1)).toFixed(1))}%`;
  return <section className="panel bucket-panel" aria-labelledby="bucket-title">
    <div className="section-top"><div><h2 id="bucket-title">Results by entry price</h2><p>{data.mode === "practice" ? "Practice observations and simulated fills" : "Live observations and confirmed fills"} · 1¢ through 10¢</p></div>
      <div className="bucket-tabs" role="group" aria-label="Analytics view"><button className={view === "reach" ? "selected" : ""} onClick={() => setView("reach")}>Price reach</button><button className={view === "returns" ? "selected" : ""} onClick={() => setView("returns")}>Returns & costs</button></div></div>
    <div className="bucket-explainer"><strong>Did buyers actually offer more?</strong><p>Reach percentages use the highest observed executable bid after entry during the first half. A small bid at a target does not prove the entire position could sell. Last trades are reported separately, never used as proof of an exit.</p></div>
    {!report ? <Empty icon={Gauge} title="Building your entry-price report" text="Observed bids and recorded fills will populate each price bucket." /> : <>
      <div className="table-scroll"><table className="bucket-table" aria-label={view === "reach" ? "First-half price reach by entry bucket" : "Returns and costs by entry bucket"}>
        <thead><tr><th>Entry</th><th>Trades</th>{view === "reach" ? <><th>Observed / ended</th><th>Reach sample</th>{["1.5×", "2×", "3×", "5×", "+1¢", "+2¢", "+3¢"].map(label => <th key={label}>{label}</th>)}<th>Avg max bid</th><th>Avg max trade</th></> : <><th>Closed / priced</th><th>Avg return</th><th>Median return</th><th>Total net P&L</th><th>Win rate</th><th>Avg winner</th><th>Avg loser</th><th>Fees</th><th>Max drawdown</th></>}</tr></thead>
        <tbody>{report.buckets.map(bucket => <tr key={bucket.entryCents}><td><strong>{bucket.label}</strong></td><td>{bucket.trades}</td>
          {view === "reach" ? <><td>{bucket.firstHalfObservedTrades} / {bucket.completedFirstHalfTrades}</td><td>{bucket.reachSampleTrades}</td>{(["1.5x", "2x", "3x", "5x", "+1c", "+2c", "+3c"] as const).map(level => <td key={level}>{percent(bucket.reachingPercent[level])}</td>)}<td>{cents(bucket.averageMaximumFirstHalfBid)}</td><td>{cents(bucket.averageMaximumFirstHalfPrice)}</td></>
            : <><td>{bucket.closedTrades} / {bucket.closedTradesWithResults}</td><td>{percent(bucket.averageRealizedReturn, true)}</td><td>{percent(bucket.medianRealizedReturn, true)}</td><td>{moneyMicros(bucket.totalPnlMicros)}</td><td>{percent(bucket.winRatePercent)}</td><td>{moneyMicros(bucket.averageWinnerMicros)}</td><td>{moneyMicros(bucket.averageLoserMicros)}</td><td>{moneyMicros(bucket.feesMicros)}</td><td>{moneyMicros(bucket.maximumDrawdownMicros)}</td></>}
        </tr>)}</tbody></table></div>
      <div className="bucket-notes"><p><strong>Scroll the table sideways to see every metric.</strong> A dash means the metric is unavailable.</p><p><strong>Read the sample size first.</strong> Observed / ended counts positions with first-half observations and a confirmed halftime boundary. Intermittent quotes can miss a brief price move.</p>
        <p>{report.basis.price} {report.basis.reach}</p><p>{report.basis.returns} {report.basis.drawdown}</p>
        {report.unbucketedTrades > 0 && <p>{report.unbucketedTrades} trades could not be assigned to a 1¢–10¢ entry bucket.</p>}
        <p>Practice matching uses visible bid depth and estimated fees. It cannot reproduce exchange queue priority or promise real fills.</p></div>
    </>}
  </section>;
}

function SettingsPanel({
  data: d,
  busy,
  act,
  onLive,
}: {
  data: Dashboard;
  busy: boolean;
  act: (path: string, body: unknown, message: string) => Promise<void>;
  onLive: () => void;
}) {
  const [game, setGame] = useState(String(d.settings.perGame / 10000)),
    [total, setTotal] = useState(String(d.settings.totalExposure / 10000)),
    [loss, setLoss] = useState(String(d.settings.dailyLoss / 10000)),
    [zone, setZone] = useState(d.settings.timezone),
    [key, setKey] = useState(""),
    [path, setPath] = useState("");
  return (
    <div className="settings-grid">
      {d.strategy && <StrategyEditor config={d.strategy} perGame={d.settings.perGame} busy={busy} act={act} />}
      <section className="panel settings-card">
        <span className="eyebrow">01 / YOUR LIMITS</span>
        <h2>Keep the stakes comfortable.</h2>
        <p>
          Limits include purchase fees. Lowering a limit pauses new purchases
          when existing exposure is above it.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(
              "settings",
              {
                perGame: Number(game) * 10000,
                totalExposure: Number(total) * 10000,
                dailyLoss: Number(loss) * 10000,
                timezone: zone,
              },
              "Trading limits saved.",
            );
          }}
        >
          <div className="field-pair">
            <label className="field">
              Maximum per game ($)
              <input
                type="number"
                min="0.01"
                step="0.01"
                required
                value={game}
                onChange={(e) => setGame(e.target.value)}
              />
            </label>
            <label className="field">
              Total open exposure ($)
              <input
                type="number"
                min="0.01"
                step="0.01"
                required
                value={total}
                onChange={(e) => setTotal(e.target.value)}
              />
            </label>
          </div>
          <label className="field">
            Stop new buys after this daily loss ($)
            <input
              type="number"
              min="0.01"
              step="0.01"
              required
              value={loss}
              onChange={(e) => setLoss(e.target.value)}
            />
            <small>
              Realized net losses; this does not guarantee a maximum loss on
              positions already open.
            </small>
          </label>
          <label className="field">
            Daily reset timezone
            <input
              required
              value={zone}
              onChange={(e) => setZone(e.target.value)}
              placeholder="America/New_York"
            />
          </label>
          <button className="btn primary" disabled={busy}>
            Save limits
          </button>
        </form>
      </section>
      <section className="panel settings-card">
        <span className="eyebrow">02 / ACCOUNT CONNECTION</span>
        <h2>
          {d.keyConfigured
            ? "Your key is configured."
            : "Connect Kalshi when ready."}
        </h2>
        <p>
          Practice works with public price polling. Connect an API key to use
          streaming prices in Practice too. Your key does not enable live
          trading; that is a separate step below.
        </p>
        <FeedStatus feed={d.health.feed} market={d.health.market} />
        <a
          className="text-button inline-link"
          href="https://kalshi.com/account/profile"
          target="_blank"
          rel="noreferrer"
        >
          Open Kalshi account settings <ExternalLink size={15} />
        </a>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(
              "credentials",
              { keyId: key, privateKeyPath: path },
              "Account connection checked.",
            ).then(() => {
              setKey("");
              setPath("");
            });
          }}
        >
          <label className="field">
            API key ID
            <input
              required
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <label className="field">
            Full path to your private-key file
            <input
              required
              autoComplete="off"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="C:\Users\you\Keys\kalshi.pem"
            />
            <small>
              The key stays on this computer, outside the source-code folder.
            </small>
          </label>
          <button className="btn secondary" disabled={busy}>
            Connect & check account
          </button>
        </form>
      </section>
      <section className="panel settings-card wide">
        <div className="section-top">
          <div>
            <span className="eyebrow">03 / PRACTICE TO LIVE</span>
            <h2>Readiness checks</h2>
            <p>Every check must pass before live mode can be enabled.</p>
          </div>
          <span className="mode-pill">{d.mode.toUpperCase()} MODE</span>
        </div>
        <div className="gates">
          {d.gates.map((g) => (
            <div key={g.label} className="gate">
              {g.ok ? (
                <CheckCircle2 className="positive" size={20} />
              ) : (
                <Clock3 size={20} />
              )}
              <div>
                <strong>{g.label}</strong>
                <p>{g.detail}</p>
              </div>
            </div>
          ))}
        </div>
        <div className="live-controls">
          <p>
            Live purchases are automatic after you enable live mode and start
            scouting. Scout only manages its own positions.
          </p>
          {d.mode === "practice" ? (
            <button
              className="btn primary"
              disabled={!d.liveReady || busy}
              onClick={onLive}
            >
              Review & enable live
            </button>
          ) : (
            <button
              className="btn secondary"
              disabled={busy}
              onClick={() =>
                void act(
                  "mode",
                  { mode: "practice" },
                  "Returned to practice mode.",
                )
              }
            >
              Return to practice
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
