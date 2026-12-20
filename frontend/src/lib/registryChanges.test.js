import test from "node:test";
import assert from "node:assert/strict";
import { describePull, registryChangedSince } from "./registryChanges.js";

test("changed only when a pull changed assets after what the page loaded", () => {
  const at = "2026-11-25T10:00:00.000Z";
  const later = "2026-11-25T10:05:00.000Z";
  assert.equal(registryChangedSince(at, { lastChangedAt: later }), true);
  assert.equal(registryChangedSince(at, { lastChangedAt: at }), false);
  assert.equal(registryChangedSince(later, { lastChangedAt: at }), false);
  assert.equal(registryChangedSince(null, { lastChangedAt: at }), true, "first change ever");
  assert.equal(registryChangedSince(null, { lastChangedAt: null }), false);
  assert.equal(registryChangedSince(undefined, { lastChangedAt: later }), false, "no baseline yet");
  assert.equal(registryChangedSince(at, null), false);
});

test("a pull's result in a line", () => {
  assert.equal(describePull({ inserted: 1, updated: 2, retired: 0 }), "Pulled from the Asset Registry: 1 new, 2 updated.");
  assert.equal(describePull({ updated: 1, claimed: 2 }), "Pulled from the Asset Registry: 3 updated.");
  assert.equal(describePull({ inserted: 0, updated: 0, retired: 3 }), "Pulled from the Asset Registry: 3 retired.");
  assert.equal(describePull({ inserted: 0, updated: 0, retired: 0 }), "Already up to date with the Asset Registry.");
});
