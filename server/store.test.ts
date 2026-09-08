import { test } from "node:test";
import assert from "node:assert/strict";
import { freshState, Store } from "./store.ts";
test("restart preserves intents and holdings but pauses new purchases", () => {
  const db = new Store("", true),
    state = freshState();
  state.paused = false;
  state.entered = ["practice:event"];
  db.save(state, [
    { at: 1, mode: "practice", kind: "test", title: "Saved", detail: "Test" },
  ]);
  const loaded = db.load();
  assert.equal(loaded.paused, true);
  assert.deepEqual(loaded.entered, ["practice:event"]);
  assert.equal(db.history()[0].title, "Saved");
  db.close();
});
test("practice and live are distinctly persisted", () => {
  const db = new Store("", true),
    state = freshState();
  state.realized = [{ at: 1, mode: "practice", micros: 500 }];
  db.save(state);
  assert.equal(db.load().realized[0].mode, "practice");
  db.close();
});
