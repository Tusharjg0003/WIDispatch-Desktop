// Role + transmission-system permissions for WIDispatch Desktop.
//
// Pure functions with no imports: the frontend re-exports this file
// (frontend/src/lib/rbac.js) so the UI and the API can't disagree. The backend
// stays the authority; the UI only hides what the API would refuse.
//
// Role hierarchy:
//   3 Dispatch General Manager  every system in their company
//   2 Dispatch Manager          assigned systems (scope.system_ids)
//   1 Dispatch Operator         assigned systems, read-only
//
// `facts` below is what analyzeNetwork() in systemScope.js reports about a saved
// network: { systemIds, hasUnassignedPipes, hasUnconnectedAssets }.

export const ROLE_RANK = Object.freeze({
  dispatch_gm: 3,
  dispatch_manager: 2,
  dispatch_operator: 1,
});

const OPERATOR_RANK = ROLE_RANK.dispatch_operator;
const MANAGER_RANK = ROLE_RANK.dispatch_manager;
const GM_RANK = ROLE_RANK.dispatch_gm;

const ROLE_NAMES = {
  dispatch_gm: "Dispatch General Manager",
  dispatch_manager: "Dispatch Manager",
  dispatch_operator: "Dispatch Operator",
};

// hasOwn, because role strings on shared records come from other portals and
// plain indexing would resolve "constructor" to a function.
const knownRank = (role) => (Object.hasOwn(ROLE_RANK, String(role)) ? ROLE_RANK[role] : null);

/** A user's rank; 0 for no user or a role this portal doesn't know. */
const userRank = (user) => knownRank(user?.role) ?? 0;

/** A submitter's rank. Missing and other-portal roles count as operator-level. */
const submitterRank = (role) => knownRank(role) ?? OPERATOR_RANK;

const isGm = (user) => userRank(user) === GM_RANK;
const assignedSystems = (user) => (userRank(user) > 0 ? user.scope?.system_ids || [] : []);

export function getRoleDisplayName(role) {
  return Object.hasOwn(ROLE_NAMES, String(role)) ? ROLE_NAMES[role] : role;
}

/** Home page mode: operators get a focused view without fleet comparisons. */
export function getDashboardView(user) {
  const operator = userRank(user) === OPERATOR_RANK;
  return {
    mode: operator ? "focused" : "full",
    showRegion: !operator,
    showEntity: !operator,
    showPlant: true,
    showFleetComparison: !operator,
  };
}

/** Manager or GM: the role half of every write. Scope is checked with the record. */
export function hasManagerAccess(user) {
  return userRank(user) >= MANAGER_RANK;
}

// ── Scope ────────────────────────────────────────────────────────────────────

export function getAccessibleSystems(user, allSystemIds) {
  if (isGm(user)) return allSystemIds;
  const assigned = new Set(assignedSystems(user));
  return allSystemIds.filter((id) => assigned.has(id));
}

export function canAccessSystem(user, systemId) {
  if (isGm(user)) return true;
  return assignedSystems(user).includes(systemId);
}

/** The GM sees every asset; anyone else needs one of its systems. Unconnected assets are GM-only. */
export function canAccessAsset(user, assetSystemIds) {
  if (isGm(user)) return true;
  const assigned = assignedSystems(user);
  return (assetSystemIds || []).some((id) => assigned.includes(id));
}

/** Asset ids from an `assetId → systemIds` map that the user can reach. */
export function getAccessibleAssets(user, assetSystems) {
  return Array.from(assetSystems.keys()).filter((id) => canAccessAsset(user, assetSystems.get(id)));
}

// ── Registry ─────────────────────────────────────────────────────────────────

export function canManageSystems(user) {
  return isGm(user);
}

export function canManageAssetRegistry(user) {
  return isGm(user);
}

/** Every Dispatch role can add assets through the Network Builder's Insert. */
export function canCreateAsset(user) {
  return userRank(user) >= OPERATOR_RANK;
}

/**
 * The Builder's library and network saves: anything in the user's systems, plus
 * assets not on any system yet. An asset only on other systems stays hidden.
 */
export function canPlaceAsset(user, assetSystemIds) {
  if (userRank(user) < OPERATOR_RANK) return false;
  return !assetSystemIds?.length || canAccessAsset(user, assetSystemIds);
}

export function canEditAsset(user, assetSystemIds) {
  return userRank(user) >= MANAGER_RANK && canAccessAsset(user, assetSystemIds);
}

/** A line without a system (see getLineSystemId) is GM-only. */
export function canAccessLine(user, lineSystemId) {
  if (isGm(user)) return true;
  return Boolean(lineSystemId) && canAccessSystem(user, lineSystemId);
}

export function canCreateLine(user, lineSystemId) {
  return userRank(user) >= OPERATOR_RANK && canAccessLine(user, lineSystemId);
}

export function canManageLine(user, lineSystemId) {
  return userRank(user) >= MANAGER_RANK && canAccessLine(user, lineSystemId);
}

// ── Networks ─────────────────────────────────────────────────────────────────

export function canViewNetwork(user, facts) {
  if (isGm(user)) return true;
  return (facts?.systemIds || []).some((id) => canAccessSystem(user, id));
}

/**
 * Every system on the network is in scope, and nothing on it sits outside a
 * system. A network with no systems at all is GM-only, like any other asset or
 * pipe without one.
 */
export function canUseWholeNetwork(user, facts) {
  if (isGm(user)) return true;
  if (!facts?.systemIds?.length || facts.hasUnassignedPipes || facts.hasUnconnectedAssets) return false;
  return facts.systemIds.every((id) => canAccessSystem(user, id));
}

export function canEditNetwork(user, facts) {
  return userRank(user) >= OPERATOR_RANK && canUseWholeNetwork(user, facts);
}

export function canDeleteNetwork(user, facts) {
  return userRank(user) >= MANAGER_RANK && canUseWholeNetwork(user, facts);
}

// ── Approvals and publishing ─────────────────────────────────────────────────

const atOrAboveSubmitter = (user, record) => userRank(user) >= submitterRank(record?.submitted_by_role);

export function canApproveDesktopRecord(user, record, assetSystemIds) {
  return userRank(user) >= MANAGER_RANK && atOrAboveSubmitter(user, record) && canAccessAsset(user, assetSystemIds);
}

/** Plans without a recorded submitter count as operator-level. */
export function canPublishPlan(user, plan, facts) {
  return userRank(user) >= MANAGER_RANK && atOrAboveSubmitter(user, plan) && canUseWholeNetwork(user, facts);
}

// ── Audit logs ───────────────────────────────────────────────────────────────

export function canViewAuditLogs(user) {
  return userRank(user) >= MANAGER_RANK;
}

export function canClearAuditLogs(user) {
  return isGm(user);
}

/** The roles whose entries a user may read: their own rank and below. */
export function getViewableAuditLogRoles(user) {
  if (!canViewAuditLogs(user)) return [];
  return Object.keys(ROLE_RANK).filter((role) => ROLE_RANK[role] <= userRank(user));
}
