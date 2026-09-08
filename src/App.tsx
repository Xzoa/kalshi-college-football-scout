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
} from "./api";

const pages: { name: Page; icon: typeof Gauge }[] = [
  { name: "Overview", icon: LayoutDashboard },
  { name: "Games", icon: Flag },
  { name: "Positions", icon: Wallet },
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
                        Leave before halftime.
                      </h2>
                      <div className="rule-steps">
                        <div>
                          <span className="step-no">01 / ENTER</span>
                          <strong>
                            &lt; 10<span>¢</span>
                          </strong>
                          <p>
                            Buy 60–5 minutes
                            <br />
                            before kickoff
                          </p>
                        </div>
                        <ArrowRight size={21} />
                        <div>
                          <span className="step-no">02 / TARGET</span>
                          <strong>
                            2<span>×</span>
                          </strong>
                          <p>
                            Sell when the entry
                            <br />
                            price doubles
                          </p>
                        </div>
                        <ArrowRight size={21} />
                        <div>
                          <span className="step-no">03 / EXIT</span>
                          <strong>2:00</strong>
                          <p>
                            Attempt to exit with
                            <br />2 minutes left in Q2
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
              Imagine a team’s win contract is available for 7¢ before kickoff.
            </p>
            <div className="example-flow">
              <div>
                <span>BEFORE KICKOFF</span>
                <strong>Buy at 7¢</strong>
                <p>
                  Only available contracts count. Fees fit inside your $5 game
                  budget.
                </p>
              </div>
              <div>
                <span>FIRST HALF</span>
                <strong>Target 14¢</strong>
                <p>
                  A bid at twice your entry can trigger a sale, provided the
                  trade is profitable after fees.
                </p>
              </div>
              <div>
                <span>Q2 · 2:00 LEFT</span>
                <strong>Time to exit</strong>
                <p>
                  If the target never arrives, attempt to sell at available
                  bids—even below the entry price.
                </p>
              </div>
            </div>
            <div className="callout">
              Doubling the price does not double your net money after fees.
              There may be no buyer, and the entire purchase cost can be lost.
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
        <div><dt>Price target</dt><dd>{cents(p.target)}</dd></div>
        <div><dt>Remaining cost + buy fees</dt><dd>{money(p.cost)}</dd></div>
      </dl>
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
