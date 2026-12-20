import test from "node:test";
import assert from "node:assert/strict";
import { isRegistryAsset, sourceLabel, sourceOf } from "./assetSource.js";

test("only source 'registry' is a registry asset; anything else is WIDispatch's own", () => {
  assert.equal(isRegistryAsset({ source: "registry" }), true);
  for (const a of [{ source: "widispatch" }, {}, null]) assert.equal(isRegistryAsset(a), false);
  assert.equal(sourceOf({ source: "registry" }), "registry");
  assert.equal(sourceOf({}), "widispatch");
  assert.equal(sourceLabel("registry"), "Registry");
  assert.equal(sourceLabel("widispatch"), "WIDispatch only");
  assert.equal(sourceLabel(undefined), "WIDispatch only");
});
