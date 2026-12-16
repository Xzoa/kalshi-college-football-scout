import type { Holding, Intent } from "./store.ts";
import { quantityHundredths } from "./strategy.ts";

interface RecoveryFill {
  id: string;
  intent: Intent;
  quantityHundredths: number;
  costMicros: number;
  feeMicros: number;
  createdAt?: number;
  appliedSequence?: number;
  withinIntent: number;
}

const nonnegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const safe = (value: bigint): number => {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("Recovery amount exceeds safe range");
  return Number(value);
};

function orderFills(fills: RecoveryFill[]): RecoveryFill[] | null {
  const sequences = fills.flatMap((fill) => fill.appliedSequence === undefined ? [] : [fill.appliedSequence]);
  if (new Set(sequences).size !== sequences.length) return null;
  if (!fills.some((fill) => fill.intent.action === "sell")) return fills;
  if (fills.every((fill) => nonnegative(fill.appliedSequence) && fill.appliedSequence > 0) &&
    new Set(fills.map((fill) => fill.appliedSequence)).size === fills.length)
    return [...fills].sort((a, b) => a.appliedSequence! - b.appliedSequence!);
  if (fills.every((fill) => nonnegative(fill.createdAt)) && new Set(fills.map((fill) => fill.createdAt)).size === fills.length)
    return [...fills].sort((a, b) => a.createdAt! - b.createdAt!);
  // Before resting ladders existed, the engine serialized completed IOC orders.
  // Their creation order plus the persisted fill insertion order reproduces the
  // accounting order. A resting/GTC legacy order cannot make that guarantee.
  const orders = [...new Map(fills.map((fill) => [fill.intent.id, fill.intent])).values()];
  if (orders.some((intent) => intent.status !== "done" ||
    (intent.timeInForce !== undefined && intent.timeInForce !== "immediate_or_cancel")) ||
    new Set(orders.map((intent) => intent.createdAt)).size !== orders.length) return null;
  return [...fills].sort((a, b) => a.intent.createdAt - b.intent.createdAt || a.withinIntent - b.withinIntent);
}

/**
 * Repair a bot-owned live holding from confirmed detailed fills and the current
 * exchange quantity. No order, journal, or realized ledger is changed. Failure
 * leaves the holding untouched so the caller can pause on an account mismatch.
 */
export function restoreHoldingFromFills(holding: Holding, intents: Intent[], exchangeQuantity: number): boolean {
  if (holding.mode !== "live" || holding.settlement) return false;
  try {
    const exchangeUnits = quantityHundredths(exchangeQuantity);
    if (exchangeUnits <= 0) return false;
    const related = intents.filter((intent) => intent.holdingId === holding.id);
    if (!related.length || new Set(related.map((intent) => intent.id)).size !== related.length) return false;
    const allIds = new Set<string>();
    const fills: RecoveryFill[] = [];
    for (const intent of related) {
      if (intent.mode !== "live" || intent.ticker !== holding.ticker || intent.gameId !== holding.gameId ||
        !["done", "resting"].includes(intent.status) || !nonnegative(intent.createdAt) ||
        !nonnegative(intent.price) || intent.price < 1 || intent.price >= 10_000 ||
        !["buy", "sell"].includes(intent.action)) return false;
      const requested = quantityHundredths(intent.quantity);
      if (requested <= 0 || new Set(intent.fillIds).size !== intent.fillIds.length ||
        Object.keys(intent.fillRecords ?? {}).length !== intent.fillIds.length) return false;
      let quantity = 0n;
      let cost = 0n;
      let fee = 0n;
      for (const [index, id] of intent.fillIds.entries()) {
        if (!id || allIds.has(id)) return false;
        allIds.add(id);
        const record = intent.fillRecords?.[id] as {
          quantityHundredths: number; costMicros: number; feeMicros: number;
          createdAt?: number; appliedSequence?: number;
        } | undefined;
        if (!record || !nonnegative(record.quantityHundredths) || record.quantityHundredths <= 0 ||
          !nonnegative(record.costMicros) || !nonnegative(record.feeMicros) ||
          (record.createdAt !== undefined && !nonnegative(record.createdAt)) ||
          (record.appliedSequence !== undefined && (!nonnegative(record.appliedSequence) || record.appliedSequence <= 0)) ||
          record.costMicros % record.quantityHundredths !== 0) return false;
        const price = record.costMicros / record.quantityHundredths;
        if (price < 1 || price >= 10_000 || (intent.action === "buy" ? price > intent.price : price < intent.price)) return false;
        quantity += BigInt(record.quantityHundredths);
        cost += BigInt(record.costMicros);
        fee += BigInt(record.feeMicros);
        fills.push({ ...record, id, intent, withinIntent: index });
      }
      const totals = [safe(quantity), safe(cost), safe(fee)];
      const applied = [intent.appliedQuantityHundredths, intent.appliedCostMicros, intent.appliedFeeMicros];
      if (totals[0]! > requested || applied.some((value, index) =>
        value === undefined ? totals[index] !== 0 : !nonnegative(value) || value !== totals[index])) return false;
      // Submission acknowledgement may predate later fills on a resting order.
      // It is a lower bound, not the final cumulative fill count.
      if (intent.acknowledgedFilled !== undefined && quantityHundredths(intent.acknowledgedFilled) > totals[0]!) return false;
      if (intent.remainingQuantity !== undefined && quantityHundredths(intent.remainingQuantity) + totals[0]! > requested) return false;
    }
    const ordered = orderFills(fills);
    if (!ordered) return false;
    let quantity = 0n;
    let cost = 0n;
    let fees = 0n;
    let originalQuantity = 0n;
    let originalCost = 0n;
    let firstEntryAt: number | undefined;
    for (const fill of ordered) {
      const units = BigInt(fill.quantityHundredths);
      if (fill.intent.action === "buy") {
        quantity += units;
        cost += BigInt(fill.costMicros);
        fees += BigInt(fill.feeMicros);
        originalQuantity += units;
        originalCost += BigInt(fill.costMicros);
        firstEntryAt = Math.min(firstEntryAt ?? Infinity, fill.createdAt ?? fill.intent.createdAt);
      } else {
        if (units > quantity) return false;
        cost -= cost * units / quantity;
        fees -= fees * units / quantity;
        quantity -= units;
      }
    }
    if (quantity !== BigInt(exchangeUnits) || originalQuantity === 0n) return false;
    const repair = {
      quantity: safe(quantity) / 100,
      costMicros: safe(cost),
      entryFeesMicros: safe(fees),
      initialQuantityHundredths: safe(originalQuantity),
      initialCostMicros: safe(originalCost),
      initialAveragePrice: safe(originalCost) / safe(originalQuantity),
      openedAt: firstEntryAt!,
    };
    Object.assign(holding, repair);
    return true;
  } catch {
    return false;
  }
}
