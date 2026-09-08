import test from "node:test";
import assert from "node:assert/strict";
import { PaperLiquidity } from "./paper-liquidity.ts";
import type { OrderBook } from "./kalshi.ts";

const book = (quantity = 1.25, time = 1000): OrderBook => ({
  bids: [{ price: 1600, quantity }], asks: [{ price: 1700, quantity: 20 }], observedAt: time, valid: true,
});
test("practice fills cannot consume unchanged displayed depth twice, including heartbeat timestamps", () => {
  const paper = new PaperLiquidity();
  paper.view("A", book());
  paper.consume("A", "sell", [{ price: 1600, quantity: 1.25 }]);
  assert.deepEqual(paper.view("A", book(1.25, 2000)).bids, []);
  assert.deepEqual(paper.view("A", { ...book(), asks: [{ price: 1750, quantity: 50 }] }).bids, []);
  assert.deepEqual(paper.view("A", book(1.75)).bids, [{ price: 1600, quantity: 0.5 }]);
  assert.deepEqual(paper.view("B", book()).bids, [{ price: 1600, quantity: 1.25 }]);
});
test("book reductions and disappeared levels update remaining simulated availability", () => {
  const paper = new PaperLiquidity();
  paper.view("A", book(3));
  paper.consume("A", "sell", [{ price: 1600, quantity: 1.5 }]);
  assert.deepEqual(paper.view("A", book(2)).bids, [{ price: 1600, quantity: 0.5 }]);
  assert.deepEqual(paper.view("A", { ...book(), bids: [] }).bids, []);
  assert.deepEqual(paper.view("A", book(0.25)).bids, [{ price: 1600, quantity: 0.25 }]);
});
