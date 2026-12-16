import { buildExitLadder, roundSellPrice } from "./exit-ladder.ts";
import { DEFAULT_STRATEGY_CONFIG } from "./strategy-config.ts";
import { quantityHundredths } from "./strategy.ts";
import type { KalshiGame, OrderBook } from "./kalshi.ts";
import type { Holding, Intent, PersistentState } from "./store.ts";

export interface ManagedSell {
  quantity: number;
  price: number;
  stageId: string;
  purpose: NonNullable<Intent["purpose"]>;
  reason: string;
}
export interface OrderManagerPorts {
  state: PersistentState;
  now(): number;
  save(): void;
  /** Must fetch orders, fills AND positions. False blocks a mutation. */
  reconcile(holding: Holding, beforeMutation?: boolean): Promise<boolean>;
  cancel(intent: Intent): Promise<void>;
  place(holding: Holding, game: KalshiGame, order: ManagedSell): Promise<void>;
  matchPaper(holding: Holding, game: KalshiGame): void;
  halftimeAttempt?(holding: Holding, order: ManagedSell): void;
}

/** Order lifecycle is shared by paper and live modes. Exchange mutations live in
 * the ports; strategy prices/allocations live in ExitLadder. */
export class OrderManager {
  constructor(private ports: OrderManagerPorts) {}
  private active(p: Holding) {
    return this.ports.state.intents.filter(i => i.holdingId === p.id && i.action === "sell" && i.status !== "done");
  }
  private remaining(i: Intent) {
    return quantityHundredths(i.quantity) - (i.appliedQuantityHundredths ?? 0);
  }
  private sold(p: Holding, id: string) {
    return this.ports.state.intents.filter(i => i.holdingId === p.id && i.stageId === id && i.action === "sell")
      .reduce((n, i) => n + (i.appliedQuantityHundredths ?? 0), 0);
  }
  async manage(p: Holding, game: KalshiGame, book: OrderBook | null) {
    const api = this.ports, now = api.now();
    if (!(await api.reconcile(p))) { p.exitReason = "Waiting for exchange orders, fills and positions to agree."; return; }
    const cfg = p.strategy ??= structuredClone(api.state.strategy ?? DEFAULT_STRATEGY_CONFIG);
    const m = p.exitManagement ??= {};
    if (p.quantity <= 0) { m.phase = "closed"; return; }
    const levels = buildExitLadder({ entryCostMicros: p.initialCostMicros ?? Math.round(p.initialAveragePrice * quantityHundredths(p.quantity)),
      entryQuantityHundredths: p.initialQuantityHundredths ?? quantityHundredths(p.quantity), priceRanges: game.priceRanges, config: cfg });
    const fresh = book?.valid && book.observedAt <= now + 5000 && now - book.observedAt <= 30_000;
    const bid = fresh ? book.bids[0]?.price : undefined;
    const clock = game.clock;
    const clockFresh = clock.reliable && clock.observedAt <= now + 5000 && now - clock.observedAt <= 90_000;
    const firstHalf = clockFresh && clock.status === "in_progress" && (clock.period === 1 || clock.period === 2);
    if (firstHalf && bid !== undefined) {
      m.trailingHigh = Math.max(m.trailingHigh ?? 0, bid);
      m.runnerHigh = Math.max(m.runnerHigh ?? 0, bid);
    }
    const cutoff = clockFresh && (clock.status === "halftime" || clock.status === "final" ||
      (clock.status === "in_progress" && ((clock.period ?? 0) > 2 || (clock.period === 2 && clock.secondsRemaining !== null && clock.secondsRemaining <= cfg.halftime_exit_seconds_remaining))));
    if (cfg.halftime_exit_enabled && cutoff) m.halftimeAt ??= now;
    const stop = cfg.stop_loss_enabled && bid !== undefined && bid <= p.initialAveragePrice * (1 - cfg.stop_loss_drawdown);
    if (p.forceClose) m.phase = "manual";
    else if (stop || m.phase === "stop_loss") m.phase = "stop_loss";
    else if (m.halftimeAt) m.phase = "halftime";
    else m.phase = "targets";
    api.save();

    if (m.phase !== "targets") {
      const purpose = m.phase;
      // Cancel/confirm every target before scheduling liquidation. A cancel ACK
      // alone never frees contracts; fills racing with cancellation are applied.
      for (const i of this.active(p).filter(i => i.purpose !== purpose)) {
        if (!(await api.reconcile(p, true))) return;
        await api.cancel(i);
        if (i.status !== "done") return;
      }
      if (!(await api.reconcile(p))) return;
      if (purpose === "halftime" && cfg.halftime_exit_mode === "leave_open") {
        p.exitReason = "Halftime: profit orders canceled; configured to leave the remainder open."; api.save(); return;
      }
      const runner = levels.find(l => l.runner);
      const retained = purpose === "halftime" && cfg.runner_exit_mode === "hold_through_game" && runner
        ? Math.max(0, runner.quantityHundredths - this.sold(p, runner.id)) : 0;
      const wanted = Math.max(0, quantityHundredths(p.quantity) - retained);
      if (!wanted) { p.exitReason = p.quantity ? "Runner retained through the game." : "Position closed."; api.save(); return; }
      const floor = roundSellPrice(cfg.halftime_limit_price * 10_000, game.priceRanges);
      const mode = purpose === "halftime" ? cfg.halftime_exit_mode : "marketable_limit";
      // A bounded GTC limit can wait through an empty book. A displayed bid only
      // sets a price, never an assumed fill of the full position.
      let price = mode === "best_bid" && bid !== undefined ? roundSellPrice(Math.max(floor, bid), game.priceRanges) : floor;
      if (mode === "marketable_limit" && fresh) {
        let needed = wanted;
        for (const level of book.bids) {
          if (level.price < floor || needed <= 0) break;
          price = roundSellPrice(level.price, game.priceRanges);
          needed -= quantityHundredths(level.quantity);
        }
      }
      const existing = this.active(p);
      if (existing.some(i => i.status !== "resting")) return;
      if (existing.length) {
        const i = existing[0]!;
        const replacementDue = now - i.createdAt >= Math.max(cfg.minimum_replacement_seconds, cfg.halftime_retry_seconds) * 1000;
        const priceChanged = price !== i.price && Math.abs(price - i.price) >= cfg.minimum_price_improvement * 10_000;
        if (replacementDue && (this.remaining(i) > wanted || ((mode === "best_bid" || mode === "marketable_limit") && priceChanged))) {
          if (!(await api.reconcile(p, true))) return;
          await api.cancel(i);
          if (i.status !== "done") return;
        } else { api.matchPaper(p, game); p.exitReason = "Halftime/forced exit resting; unfilled contracts remain managed."; api.save(); return; }
      }
      if (m.lastAttemptAt && now - m.lastAttemptAt < cfg.halftime_retry_seconds * 1000) return;
      if (!(await api.reconcile(p, true))) return;
      const available = Math.max(0, quantityHundredths(p.quantity) - retained - this.active(p).reduce((n, i) => n + this.remaining(i), 0));
      if (!available) return;
      const sell: ManagedSell = { quantity: available / 100, price, stageId: purpose, purpose,
        reason: `${purpose === "halftime" ? "First-half cutoff" : "Requested risk exit"}: bounded limit; any unfilled remainder stays managed.` };
      m.lastAttemptAt = now;
      api.halftimeAttempt?.(p, sell);
      api.save();
      await api.place(p, game, sell);
      api.matchPaper(p, game);
      return;
    }

    api.matchPaper(p, game);
    for (const level of levels) {
      let price = level.targetPrice;
      if (!level.runner && price !== null && cfg.repricing_enabled && bid !== undefined && bid > price)
        price = roundSellPrice(Math.max(price, bid * (1 - cfg.trailing_drawdown)), game.priceRanges);
      if (level.runner && cfg.runner_exit_mode === "trailing") {
        if ((m.runnerHigh ?? 0) >= p.initialAveragePrice * cfg.runner_trailing_activation_multiple && bid !== undefined && bid <= m.runnerHigh! * (1 - cfg.runner_trailing_drawdown)) m.runnerTriggered = true;
        price = m.runnerTriggered ? roundSellPrice(cfg.halftime_limit_price * 10_000, game.priceRanges) : null;
      } else if (!level.runner && cfg.trailing_enabled) {
        if ((m.trailingHigh ?? 0) >= p.initialAveragePrice * cfg.trailing_activation_multiple && bid !== undefined && bid <= m.trailingHigh! * (1 - cfg.trailing_drawdown)) m.trailingTriggered = true;
        if (m.trailingTriggered) price = roundSellPrice(cfg.halftime_limit_price * 10_000, game.priceRanges);
      }
      if (price === null) continue;
      const stageOrders = this.active(p).filter(i => i.stageId === level.id);
      if (stageOrders.some(i => i.status !== "resting")) return;
      const wanted = Math.max(0, level.quantityHundredths - this.sold(p, level.id));
      const trailTriggered = level.runner ? m.runnerTriggered : m.trailingTriggered;
      for (const i of stageOrders) {
        const resize = this.remaining(i) > wanted;
        const interval = now - i.createdAt >= Math.max(cfg.minimum_replacement_seconds, cfg.repricing_interval_seconds) * 1000;
        const improvement = (trailTriggered ? Math.abs(price - i.price) : price - i.price) >= cfg.minimum_price_improvement * 10_000 && price !== i.price;
        if (resize || ((cfg.repricing_enabled || trailTriggered) && interval && improvement)) {
          if (!(await api.reconcile(p, true))) return;
          await api.cancel(i);
          if (i.status !== "done") return;
        }
      }
      const available = () => {
        const active = this.active(p);
        const reserved = active.reduce((n, i) => n + this.remaining(i), 0);
        const stageReserved = active.filter(i => i.stageId === level.id).reduce((n, i) => n + this.remaining(i), 0);
        const stillWanted = Math.max(0, level.quantityHundredths - this.sold(p, level.id));
        return Math.min(Math.max(0, stillWanted - stageReserved), Math.max(0, quantityHundredths(p.quantity) - reserved));
      };
      if (!available()) continue;
      const last = api.state.intents.filter(i => i.holdingId === p.id && i.stageId === level.id).at(-1);
      // Rejections/exchange pauses may cancel a GTC order. Do not resubmit every tick.
      if (last?.status === "done" && !last.cancelRequestedAt && now - last.createdAt < cfg.minimum_replacement_seconds * 1000) continue;
      if (!(await api.reconcile(p, true))) return;
      const quantity = available();
      if (!quantity) continue;
      await api.place(p, game, { quantity: quantity / 100, price, stageId: level.id, purpose: level.runner ? "runner" : "target",
        reason: `${level.runner ? "Runner" : `Target ${level.index + 1}`}: resting limit at ${(price / 100).toFixed(2)}¢ for ${(quantity / 100).toFixed(2)} confirmed contracts.` });
      api.matchPaper(p, game);
    }
    p.exitReason = p.quantity ? "Staged limit sells are managed; runner follows its configured exit." : "Position closed.";
    api.save();
  }
}
