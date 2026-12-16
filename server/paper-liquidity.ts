import type { OrderBook } from "./kalshi.ts";
import { quantityHundredths } from "./strategy.ts";

type Level = { reported: number; available: number };
type Side = Map<number, Level>;
export type PaperLiquidityState = [string, { bids: [number, Level][]; asks: [number, Level][] }][];

/** Simulated orders do not remove exchange liquidity. Do not repeatedly fill
 * against the same displayed contracts when a timer or another level changes.
 * Only newly displayed depth replenishes the simulated quantity. This is a
 * conservative local estimate; it cannot reproduce queue priority or competition.
 */
export class PaperLiquidity {
  private markets = new Map<string, { bids: Side; asks: Side }>();
  constructor(state: PaperLiquidityState = []) {
    for (const [ticker, sides] of state)
      this.markets.set(ticker, { bids: new Map(sides.bids), asks: new Map(sides.asks) });
  }
  snapshot(): PaperLiquidityState {
    return [...this.markets].map(([ticker, sides]) => [ticker, { bids: [...sides.bids], asks: [...sides.asks] }]);
  }
  view(ticker: string, book: OrderBook): OrderBook {
    if (!book.valid) return book;
    let saved = this.markets.get(ticker);
    if (!saved) {
      saved = { bids: new Map(), asks: new Map() };
      this.markets.set(ticker, saved);
    }
    const side = (name: "bids" | "asks") => {
      const seen = new Set<number>();
      const levels = book[name].map(({ price, quantity }) => {
        const reported = quantityHundredths(quantity);
        const previous = saved![name].get(price);
        const available = previous
          ? Math.min(reported, Math.max(0, previous.available + reported - previous.reported))
          : reported;
        saved![name].set(price, { reported, available });
        seen.add(price);
        return { price, quantity: available / 100 };
      });
      for (const price of saved![name].keys())
        if (!seen.has(price)) saved![name].delete(price);
      return levels.filter(level => level.quantity > 0);
    };
    return { ...book, bids: side("bids"), asks: side("asks") };
  }
  consume(ticker: string, action: "buy" | "sell", fills: readonly { price: number; quantity: number }[]) {
    const side = this.markets.get(ticker)?.[action === "buy" ? "asks" : "bids"];
    for (const fill of fills) {
      const level = side?.get(fill.price);
      if (level) level.available = Math.max(0, level.available - quantityHundredths(fill.quantity));
    }
  }
}
