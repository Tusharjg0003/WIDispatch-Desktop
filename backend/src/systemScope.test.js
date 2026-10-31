import test from "node:test";
import assert from "node:assert/strict";
import { analyzeNetwork, loadAssetSystems, partialNetworkElements } from "./systemScope.js";

const fakeDb = (networks) => ({
  collection: () => ({ find: () => ({ toArray: async () => networks }) }),
});
const edge = (id, source, target, systemId) => ({ data: { id, source, target, meta: { specifications: { transmissionSystemId: systemId } } } });

test("assets belong to every system touching them, with or without a data wrapper", async () => {
  const map = await loadAssetSystems(fakeDb([{
    nodes: [{ data: { id: "1", assetId: "plant" } }, { id: "2", assetId: "pump" }, { data: { id: "3", assetId: "gate" } }, { data: { id: "4" } }],
    edges: [edge("a", "1", "2", "A"), { id: "b", source: "2", target: "3", meta: { specifications: { transmissionSystemId: "B" } } }, edge("c", "3", "4", undefined)],
  }]));
  assert.deepEqual(Object.fromEntries(map), { plant: ["A"], pump: ["A", "B"], gate: ["B"] });
});

test("a network's facts flag unassigned pipes and unconnected assets", () => {
  const nodes = [{ data: { id: "1", assetId: "x" } }, { data: { id: "2", assetId: "y" } }, { data: { id: "3", assetId: "z" } }];
  assert.deepEqual(analyzeNetwork({ nodes, edges: [edge("a", "1", "2", "A")] }), { systemIds: ["A"], hasUnassignedPipes: false, hasUnconnectedAssets: true });
  assert.equal(analyzeNetwork({ nodes: [], edges: [edge("a", "1", "2", undefined)] }).hasUnassignedPipes, true);
  assert.deepEqual(analyzeNetwork(null), { systemIds: [], hasUnassignedPipes: false, hasUnconnectedAssets: false });
});

test("a partial view keeps only visible pipes and the nodes they connect", () => {
  const nodes = [{ data: { id: "1" } }, { data: { id: "2" } }, { id: "3" }];
  const view = partialNetworkElements({ nodes, edges: [edge("a", "1", "2", "A"), edge("b", "2", "3", "B"), edge("c", "1", "3", undefined)] }, (id) => id === "A");
  assert.deepEqual(view.edges.map((e) => e.data.id), ["a"]);
  assert.deepEqual(view.nodes.map((n) => n.data.id), ["1", "2"]);
});
