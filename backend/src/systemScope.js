// Which transmission systems an asset or network belongs to. Nothing stores
// that directly: a canvas pipe carries specifications.transmissionSystemId and
// the nodes at its two ends carry the assetId they place, so an asset belongs
// to every system that has a pipe touching it.
//
// loadAssetSystems matches the Transmission portal's lib/system-scope.ts so both
// portals compute the same membership.

const asArray = (value) => (Array.isArray(value) ? value : []);

// Elements are stored with or without a `data` wrapper.
export const elementData = (element) => element?.data || element || {};

const pipeSystemId = (edge) => elementData(edge).meta?.specifications?.transmissionSystemId;

/** @returns {Promise<Map<string, string[]>>} asset id → ids of the systems that connect it */
export async function loadAssetSystems(db) {
  const networks = await db
    .collection("networks")
    .find({ edges: { $exists: true } }, { projection: { _id: 0, nodes: 1, edges: 1 } })
    .toArray();

  const systemsByAsset = new Map();
  for (const network of networks) {
    const assetByNode = new Map();
    for (const node of asArray(network.nodes)) {
      const data = elementData(node);
      if (data.assetId) assetByNode.set(data.id || node.id, String(data.assetId));
    }
    for (const edge of asArray(network.edges)) {
      const data = elementData(edge);
      const systemId = pipeSystemId(edge);
      if (!systemId) continue;
      for (const nodeId of [data.source, data.target]) {
        const assetId = assetByNode.get(nodeId);
        if (!assetId) continue;
        if (!systemsByAsset.has(assetId)) systemsByAsset.set(assetId, new Set());
        systemsByAsset.get(assetId).add(String(systemId));
      }
    }
  }
  return new Map(Array.from(systemsByAsset, ([assetId, systems]) => [assetId, Array.from(systems)]));
}

/** The rbac.js `facts` for a network. */
export function analyzeNetwork(network) {
  const systemIds = new Set();
  const connected = new Set();
  let hasUnassignedPipes = false;

  for (const edge of asArray(network?.edges)) {
    const data = elementData(edge);
    const systemId = pipeSystemId(edge);
    if (!systemId) {
      hasUnassignedPipes = true;
      continue;
    }
    systemIds.add(String(systemId));
    connected.add(data.source);
    connected.add(data.target);
  }

  const assetNodes = asArray(network?.nodes).map(elementData).filter((data) => data.assetId);
  return {
    systemIds: Array.from(systemIds),
    hasUnassignedPipes,
    hasUnconnectedAssets: assetNodes.some((data) => !connected.has(data.id)),
  };
}

/** Only the pipes in `canSee`'s systems and the nodes they connect. */
export function partialNetworkElements(network, canSee) {
  const edges = asArray(network?.edges).filter((edge) => {
    const systemId = pipeSystemId(edge);
    return Boolean(systemId) && canSee(String(systemId));
  });
  const nodeIds = new Set(edges.flatMap((edge) => [elementData(edge).source, elementData(edge).target]));
  const nodes = asArray(network?.nodes).filter((node) => {
    const data = elementData(node);
    return nodeIds.has(data.id || node.id);
  });
  return { nodes, edges };
}

/** Saved asset ids referenced by a network's nodes. */
export function networkAssetIds(network) {
  return asArray(network?.nodes).map(elementData).map((data) => data.assetId).filter(Boolean).map(String);
}

/** A pipe's system id, or undefined. */
export { pipeSystemId };
