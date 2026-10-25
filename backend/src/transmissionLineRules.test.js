import { test } from "node:test";
import assert from "node:assert/strict";
import { edgeHasLine, lineDeleteBlocker } from "./transmissionLineRules.js";

const spec = (lineGroupIds) => ({ meta: { specifications: { lineGroupIds } } });

test("edgeHasLine: reads { data } edges", () => {
  assert.equal(edgeHasLine({ data: spec(["line_a"]) }, "line_a"), true);
  assert.equal(edgeHasLine({ data: spec(["line_b"]) }, "line_a"), false);
});

test("edgeHasLine: reads bare data edges", () => {
  assert.equal(edgeHasLine(spec(["line_a", "line_b"]), "line_b"), true);
});

test("edgeHasLine: false when the edge has no line ids", () => {
  assert.equal(edgeHasLine({ data: { meta: {} } }, "line_a"), false);
  assert.equal(edgeHasLine({}, "line_a"), false);
  assert.equal(edgeHasLine(null, "line_a"), false);
});

test("lineDeleteBlocker: null for an empty line", () => {
  assert.equal(lineDeleteBlocker({ networksWithPipes: [], branchCount: 0 }), null);
});

test("lineDeleteBlocker: 409 naming the networks that still have pipes", () => {
  const blocker = lineDeleteBlocker({ networksWithPipes: [{ id: "n1", name: "North" }, { id: "n2" }] });
  assert.equal(blocker.statusCode, 409);
  assert.match(blocker.message, /"North", "n2"/);
});

test("lineDeleteBlocker: 409 while the line has branches", () => {
  const blocker = lineDeleteBlocker({ branchCount: 2 });
  assert.equal(blocker.statusCode, 409);
  assert.match(blocker.message, /2 branches/);
});
