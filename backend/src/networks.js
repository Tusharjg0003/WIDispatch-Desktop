import { sanitizeCanvasArea } from "./networkCanvasArea.js";
import { canAccessSystem, canDeleteNetwork, canEditNetwork, canManageSystems, canPlaceAsset, canUseWholeNetwork, canViewNetwork } from "./rbac.js";
import { resolveAssetSystems } from "./access.js";
import { writeAudit } from "./auditLog.js";
import { badRequest, forbidden, notFound } from "./httpErrors.js";
import { analyzeNetwork, networkAssetIds, partialNetworkElements, pipeSystemId } from "./systemScope.js";

// Persisted network-builder graphs. Each document is a saved canvas: a set of
// placed asset nodes (with positions + a metadata snapshot) and the pipes/edges
// the user drew between them. Stored normalized (not raw cytoscape json) so it
// stays readable server-side and stable across cytoscape versions.
//
// Saved networks also define access: an asset belongs to the systems of the
// pipes touching it, here and in the Transmission portal. So a save must never
// widen anyone's reach. The check on the request body is the one that matters.
const COLLECTION = "networks";

// Body fields kept verbatim on create/update. `nodes`/`edges` are handled
// separately so we can normalize/default them.
const META_FIELDS = ["name", "description"];

const LIST_PROJECTION = {
  _id: 0,
  id: 1,
  name: 1,
  description: 1,
  nodes: 1,
  edges: 1,
  createdAt: 1,
  updatedAt: 1,
};

const DETAIL_PROJECTION = { _id: 0 };

const asArray = (v) => (Array.isArray(v) ? v : []);

/** The network a dispatch plan ran over, when the plan itself records it. */
export const planNetworkId = (plan) => plan?.networkId || plan?.network?.id || null;

/** network id → rbac.js facts, for checks across many networks. */
export async function networkFactsById(db) {
  const rows = await db.collection(COLLECTION).find({}, { projection: { _id: 0, id: 1, nodes: 1, edges: 1 } }).toArray();
  return new Map(rows.map((row) => [row.id, analyzeNetwork(row)]));
}

/** What this user may see of a network: all of it, or just their systems' pipes. */
function viewFor(user, network, facts) {
  if (canUseWholeNetwork(user, facts)) return { nodes: asArray(network.nodes), edges: asArray(network.edges), partial: false };
  return { ...partialNetworkElements(network, (id) => canAccessSystem(user, id)), partial: true };
}

// Lightweight list for the "Load" picker: name/description + counts only,
// never the full node/edge bodies.
export async function listNetworks(ctx) {
  const rows = await ctx.db
    .collection(COLLECTION)
    .find({}, { projection: LIST_PROJECTION })
    .sort({ updatedAt: -1 })
    .toArray();

  const networks = [];
  for (const row of rows) {
    const facts = analyzeNetwork(row);
    if (!canViewNetwork(ctx.user, facts)) continue;
    const view = viewFor(ctx.user, row, facts);
    networks.push({
      id: row.id,
      name: row.name,
      description: row.description || "",
      nodeCount: view.nodes.length,
      edgeCount: view.edges.length,
      updatedAt: row.updatedAt,
      readOnly: !canEditNetwork(ctx.user, facts),
      canDelete: canDeleteNetwork(ctx.user, facts),
    });
  }

  return { networks, total: networks.length };
}

export async function getNetwork(ctx, id) {
  const doc = await ctx.db.collection(COLLECTION).findOne({ id }, { projection: DETAIL_PROJECTION });
  if (!doc) throw notFound("Network not found");
  const facts = analyzeNetwork(doc);
  if (!canViewNetwork(ctx.user, facts)) throw forbidden("You do not have access to this network");
  const { nodes, edges, partial } = viewFor(ctx.user, doc, facts);
  return { ...doc, nodes, edges, partial, readOnly: !canEditNetwork(ctx.user, facts) };
}

/**
 * Validates what a save would leave behind, from the request body. Pipes must
 * name a system in scope, and asset nodes must be in scope or on no system yet.
 * Only the GM can add a system or an asset that belongs to another system.
 *
 * The result must also stay editable by the person saving it, or a Manager's
 * half-finished network would become GM-only the moment it's stored.
 */
async function assertSaveAllowed(ctx, next, stored = null) {
  const { user } = ctx;
  if (canManageSystems(user)) return;

  for (const edge of next.edges) {
    const systemId = pipeSystemId(edge);
    if (!systemId) throw forbidden("Every pipe must be assigned to a transmission system in your scope");
    if (!canAccessSystem(user, String(systemId))) throw forbidden("A pipe uses a transmission system outside your scope");
  }
  // A network may still hold an asset deleted since; only a new id has to exist.
  const alreadyPlaced = new Set(stored ? networkAssetIds(stored) : []);
  for (const assetId of new Set(networkAssetIds(next))) {
    const { exists, systemIds } = await resolveAssetSystems(ctx, assetId);
    if (!exists && !alreadyPlaced.has(assetId)) throw badRequest("An asset on this network doesn't exist");
    if (!canPlaceAsset(user, systemIds)) throw forbidden("An asset on this network is outside your scope");
  }

  const facts = analyzeNetwork(next);
  if (!facts.systemIds.length) throw badRequest("Add a pipe assigned to one of your transmission systems before saving");
  if (facts.hasUnconnectedAssets) throw badRequest("Connect every asset to a pipe before saving");
  if (!canEditNetwork(user, facts)) throw forbidden("You cannot save this network");
}

/** Applies to every role, the GM included: a save must never empty a network. */
function assertNotBlank(next, stored = null) {
  if (!next.nodes.length && !next.edges.length) {
    throw badRequest("A blank canvas can't be saved. Add an asset or pipe first");
  }
  if (asArray(stored?.edges).length && !next.edges.length) {
    throw badRequest("This save would remove every pipe from the network. Reload it and try again");
  }
}

export async function createNetwork(ctx, body = {}) {
  if (!body.name || !String(body.name).trim()) {
    throw badRequest("Network name is required");
  }

  const now = new Date().toISOString();
  const doc = {
    id: `net_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name: String(body.name).trim(),
    description: body.description ? String(body.description) : "",
    nodes: asArray(body.nodes),
    edges: asArray(body.edges),
    // The drawing area (size + grid, in px); older clients send none.
    canvas: sanitizeCanvasArea(body.canvas),
    createdAt: now,
    updatedAt: now,
  };
  assertNotBlank(doc);
  await assertSaveAllowed(ctx, doc);

  await ctx.db.collection(COLLECTION).insertOne(doc);
  await writeAudit(ctx, {
    action: "network_created",
    targetType: "network",
    targetId: doc.id,
    targetName: doc.name,
    systemIds: analyzeNetwork(doc).systemIds,
  });
  const { _id, ...clean } = doc;
  return { ...clean, partial: false, readOnly: false };
}

export async function updateNetwork(ctx, id, body = {}) {
  const collection = ctx.db.collection(COLLECTION);
  const stored = await collection.findOne({ id }, { projection: DETAIL_PROJECTION });
  if (!stored) throw notFound("Network not found");
  // PUT replaces every node and edge, so a partial view can never be saved back.
  const storedFacts = analyzeNetwork(stored);
  if (!canEditNetwork(ctx.user, storedFacts)) throw forbidden("You cannot edit this network");

  const set = { updatedAt: new Date().toISOString() };
  for (const f of META_FIELDS) {
    if (body[f] != null) set[f] = f === "name" ? String(body[f]).trim() : String(body[f]);
  }
  if (set.name != null && !set.name) throw badRequest("Network name cannot be empty");
  if (Array.isArray(body.nodes)) set.nodes = body.nodes;
  if (Array.isArray(body.edges)) set.edges = body.edges;
  if (body.canvas !== undefined) set.canvas = sanitizeCanvasArea(body.canvas);

  const next = { nodes: asArray(set.nodes ?? stored.nodes), edges: asArray(set.edges ?? stored.edges) };
  if (set.nodes || set.edges) assertNotBlank(next, stored);
  await assertSaveAllowed(ctx, next, stored);

  const result = await collection.findOneAndUpdate(
    { id },
    { $set: set },
    { returnDocument: "after", projection: DETAIL_PROJECTION },
  );

  // Driver v6 returns the doc directly; older shapes wrap it in `.value`.
  const doc = result && (result.value !== undefined ? result.value : result);
  if (!doc || !doc.id) throw notFound("Network not found");
  await writeAudit(ctx, {
    action: "network_updated",
    targetType: "network",
    targetId: doc.id,
    targetName: doc.name,
    systemIds: [...storedFacts.systemIds, ...analyzeNetwork(doc).systemIds],
  });
  return { ...doc, partial: false, readOnly: false };
}

export async function deleteNetwork(ctx, id) {
  const collection = ctx.db.collection(COLLECTION);
  const stored = await collection.findOne({ id }, { projection: DETAIL_PROJECTION });
  if (!stored) throw notFound("Network not found");
  const facts = analyzeNetwork(stored);
  if (!canDeleteNetwork(ctx.user, facts)) throw forbidden("You cannot delete this network");
  const result = await collection.deleteOne({ id });
  if (result.deletedCount === 0) throw notFound("Network not found");
  await writeAudit(ctx, {
    action: "network_deleted",
    targetType: "network",
    targetId: id,
    targetName: stored.name,
    systemIds: facts.systemIds,
  });
}
