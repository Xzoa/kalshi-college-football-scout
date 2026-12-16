import test from "node:test";
import assert from "node:assert/strict";
import { restoreHoldingFromFills } from "./recovery.ts";
import type { Holding, Intent } from "./store.ts";

const NOW = 1_789_233_600_000;
const holding = (): Holding => ({ id: "h1", mode: "live", gameId: "game", ticker: "TEAM", title: "Game", team: "Team",
  quantity: 0, costMicros: 0, entryFeesMicros: 0, openedAt: NOW, initialAveragePrice: 100,
  initialCostMicros: 0, initialQuantityHundredths: 0, forceClose: false, game: {},
});
function order(changes: Partial<Intent> = {}): Intent {
  return { id: "buy", mode: "live", gameId: "game", ticker: "TEAM", holdingId: "h1", action: "buy",
    quantity: 1000, price: 100, reserved: 0, createdAt: NOW, status: "done", reason: "entry", game: {},
    fillIds: ["buy-fill"], appliedQuantityHundredths: 37_000, appliedCostMicros: 3_700_000, appliedFeeMicros: 50_001,
    acknowledgedFilled: 370, fillRecords: { "buy-fill": { quantityHundredths: 37_000, costMicros: 3_700_000, feeMicros: 50_001 } },
    ...changes };
}
function sale(changes: Partial<Intent> = {}): Intent {
  return order({ id: "sell", action: "sell", quantity: 100, price: 200, createdAt: NOW + 1,
    fillIds: ["sell-fill"], appliedQuantityHundredths: 10_000, appliedCostMicros: 2_000_000, appliedFeeMicros: 8001,
    acknowledgedFilled: 100, fillRecords: { "sell-fill": { quantityHundredths: 10_000, costMicros: 2_000_000, feeMicros: 8001 } },
    ...changes });
}

test("restart restores an incorrectly closed local holding from only the actual partial entry fill", () => {
  const position = holding();
  assert.equal(restoreHoldingFromFills(position, [order()], 370), true);
  assert.equal(position.quantity, 370);
  assert.equal(position.initialQuantityHundredths, 37_000);
  assert.equal(position.initialCostMicros, 3_700_000);
  assert.equal(position.initialAveragePrice, 100);
  assert.equal(position.costMicros, 3_700_000);
  assert.equal(position.entryFeesMicros, 50_001);
});

test("partial sell recovery reproduces allocated basis and leaves microdollar fee residue with remaining contracts", () => {
  const position = holding();
  const orders = [order(), sale()];
  const unchanged = structuredClone(orders);
  assert.equal(restoreHoldingFromFills(position, orders, 270), true);
  assert.equal(position.quantity, 270);
  assert.equal(position.costMicros, 2_700_000);
  assert.equal(position.entryFeesMicros, 50_001 - Number(50_001n * 10_000n / 37_000n));
  assert.equal(position.initialQuantityHundredths, 37_000);
  assert.deepEqual(orders, unchanged);
});

test("unknown external quantity never becomes bot ownership and failed recovery is atomic", () => {
  const position = holding();
  const original = structuredClone(position);
  assert.equal(restoreHoldingFromFills(position, [order()], 371), false);
  assert.deepEqual(position, original);
  assert.equal(restoreHoldingFromFills(position, [order()], 0), false);
  assert.deepEqual(position, original);
});

test("unconfirmed, missing or inconsistent fills refuse to repair local state", () => {
  for (const invalid of [order({ status: "uncertain" }), order({ status: "pending" }),
    order({ fillRecords: undefined }), order({ appliedCostMicros: 3_700_001 }),
    order({ acknowledgedFilled: 371 }), order({ ticker: "OTHER" }),
    order({ fillIds: ["buy-fill", "buy-fill"] }), order({ appliedFeeMicros: undefined })]) {
    const position = holding();
    assert.equal(restoreHoldingFromFills(position, [invalid], 370), false);
    assert.equal(position.quantity, 0);
  }
});

test("ambiguous legacy GTC sell chronology refuses recovery", () => {
  assert.equal(restoreHoldingFromFills(holding(), [order(), sale({ status: "resting", timeInForce: "good_till_canceled" })], 270), false);
});

test("persisted applied sequence permits resting-order recovery and takes priority over exchange timestamps", () => {
  const buy = order();
  Object.assign(buy.fillRecords!["buy-fill"]!, { appliedSequence: 1, createdAt: NOW + 200 });
  const sell = sale({ status: "resting", timeInForce: "good_till_canceled", quantity: 200, remainingQuantity: 100 });
  Object.assign(sell.fillRecords!["sell-fill"]!, { appliedSequence: 2, createdAt: NOW + 100 });
  const position = holding();
  assert.equal(restoreHoldingFromFills(position, [sell, buy], 270), true);
  assert.equal(position.quantity, 270);
});

test("unique fill timestamps recover GTC orders when applied sequence is unavailable", () => {
  const buy = order();
  Object.assign(buy.fillRecords!["buy-fill"]!, { createdAt: NOW });
  const sell = sale({ status: "resting", timeInForce: "good_till_canceled", quantity: 200, remainingQuantity: 100 });
  Object.assign(sell.fillRecords!["sell-fill"]!, { createdAt: NOW + 1 });
  assert.equal(restoreHoldingFromFills(holding(), [sell, buy], 270), true);
});

test("overselling, settlement conflicts and practice positions cannot be repaired into live positions", () => {
  assert.equal(restoreHoldingFromFills(holding(), [order(), sale({ createdAt: NOW - 1 })], 270), false);
  assert.equal(restoreHoldingFromFills({ ...holding(), settlement: { at: NOW, revenueMicros: 0, quantityHundredths: 37000 } }, [order()], 370), false);
  assert.equal(restoreHoldingFromFills({ ...holding(), mode: "practice" }, [order()], 370), false);
});

test("fully reconciled empty canceled orders do not add phantom contracts", () => {
  const empty = order({ id: "empty", action: "sell", createdAt: NOW + 1, fillIds: [], fillRecords: {},
    appliedQuantityHundredths: 0, appliedCostMicros: 0, appliedFeeMicros: 0, acknowledgedFilled: 0 });
  assert.equal(restoreHoldingFromFills(holding(), [order(), empty], 370), true);
});
