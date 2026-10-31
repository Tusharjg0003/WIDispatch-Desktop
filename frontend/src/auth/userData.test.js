import test from "node:test";
import assert from "node:assert/strict";
import { clearUserStorage, isUserDataKey } from "./userData.js";

const fakeStorage = (entries) => {
  const map = new Map(Object.entries(entries));
  return {
    get length() { return map.size; },
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => map.delete(key),
    keys: () => [...map.keys()].sort(),
  };
};

test("tabs, window handoffs and filters are user data", () => {
  for (const key of ["widispatch.tabs.production", "widispatch.windows", "widispatch.window.w-1", "widispatch.windowReturnPending.w-1", "widispatch.home.filters"]) {
    assert.equal(isUserDataKey(key), true, key);
  }
});

test("theme and layout preferences are not", () => {
  for (const key of ["widispatch-theme", "widispatch.home.layout", "nb.sidebar.width", "unrelated"]) {
    assert.equal(isUserDataKey(key), false, key);
  }
});

test("clearing removes user data while iterating safely", () => {
  const storage = fakeStorage({
    "widispatch.tabs.a": "1", "widispatch.tabs.b": "2", "widispatch.tabs.c": "3",
    "widispatch.home.layout": "keep", "widispatch.window.w": "x",
  });
  clearUserStorage(storage);
  assert.deepEqual(storage.keys(), ["widispatch.home.layout"]);
});
