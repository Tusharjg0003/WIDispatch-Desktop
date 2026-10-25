import test from "node:test";
import assert from "node:assert/strict";
import { lineFieldsForRelation, nextSegmentNumber, segmentName } from "./transmissionLines.js";

const main = { id: "line_a", name: "Line A", systemId: "sys_1" };
const branch = { id: "line_b", name: "Spur", systemId: "sys_1", isBranch: true, parentLineId: "line_a" };

test("lineFieldsForRelation: continuation selects the line in its system", () => {
  assert.deepEqual(lineFieldsForRelation(main, "continuation"), {
    transmissionSystemId: "sys_1",
    lineGroupIds: ["line_a"],
  });
});

test("lineFieldsForRelation: branch switches Branch on with the line as parent", () => {
  assert.deepEqual(lineFieldsForRelation(main, "branch"), {
    transmissionSystemId: "sys_1",
    isBranch: true,
    parentLineId: "line_a",
    branchName: "",
  });
});

test("lineFieldsForRelation: branching off a branch uses the same main line", () => {
  assert.equal(lineFieldsForRelation(branch, "branch").parentLineId, "line_a");
});

test("segmentName formats '<line> - n' and falls back to 'Line'", () => {
  assert.equal(segmentName("Line B", 2), "Line B - 2");
  assert.equal(segmentName("  Line B ", 3), "Line B - 3");
  assert.equal(segmentName("", 1), "Line - 1");
});

test("nextSegmentNumber: starts at 1 for an empty line", () => {
  assert.equal(nextSegmentNumber("Line A", []), 1);
});

test("nextSegmentNumber: one past the highest number, gaps included", () => {
  assert.equal(nextSegmentNumber("Line A", ["Line A - 1", "Line A - 4"]), 5);
});

test("nextSegmentNumber: never less than the segment count", () => {
  assert.equal(nextSegmentNumber("Line A", ["Line A - 1", "Feeder", "Old main"]), 4);
});

test("nextSegmentNumber: ignores other lines and escapes regex characters", () => {
  assert.equal(nextSegmentNumber("Line (A)", ["Line (A) - 2", "Line A - 9"]), 3);
  assert.equal(nextSegmentNumber("L.1", ["LX1 - 7"]), 2);
});
