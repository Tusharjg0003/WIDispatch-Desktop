import test from "node:test";
import assert from "node:assert/strict";
import {
  ROLE_RANK, canAccessAsset, canAccessLine, canAccessSystem, canApproveDesktopRecord, canCreateAsset, canDeleteNetwork, canEditAsset, canEditNetwork, canPlaceAsset,
  canManageAssetRegistry, canManageLine, canManageSystems, canPublishPlan, canUseWholeNetwork, canViewAuditLogs,
  canViewNetwork, getAccessibleSystems, getDashboardView, getRoleDisplayName, getViewableAuditLogRoles,
} from "./rbac.js";

const gm = { role: "dispatch_gm", scope: {} };
const manager = { role: "dispatch_manager", scope: { system_ids: ["a"] } };
const operator = { role: "dispatch_operator", scope: { system_ids: ["a"] } };
const empty = { role: "dispatch_manager", scope: { system_ids: [] } };
const stranger = { role: "transmission_gm", scope: { system_ids: ["a"] } };

const facts = (systemIds, extra = {}) => ({ systemIds, hasUnassignedPipes: false, hasUnconnectedAssets: false, ...extra });

test("role ranks and display names", () => {
  assert.deepEqual({ ...ROLE_RANK }, { dispatch_gm: 3, dispatch_manager: 2, dispatch_operator: 1 });
  assert.equal(getRoleDisplayName("dispatch_manager"), "Dispatch Manager");
  assert.equal(getRoleDisplayName("constructor"), "constructor");
});

test("the GM ignores scope; everyone else gets assignments", () => {
  assert.deepEqual(getAccessibleSystems(gm, ["a", "b"]), ["a", "b"]);
  assert.deepEqual(getAccessibleSystems(manager, ["a", "b"]), ["a"]);
  assert.deepEqual(getAccessibleSystems(empty, ["a", "b"]), []);
  assert.equal(canAccessSystem(operator, "b"), false);
});

test("a shared asset is reachable through either system, an unconnected one is GM-only", () => {
  assert.equal(canAccessAsset(manager, ["b", "a"]), true);
  assert.equal(canAccessAsset(manager, []), false);
  assert.equal(canAccessAsset(manager, undefined), false);
  assert.equal(canAccessAsset(gm, undefined), true);
});

test("a role from another portal gets nothing, whatever its scope says", () => {
  assert.equal(canAccessSystem(stranger, "a"), false);
  assert.equal(canAccessAsset(stranger, ["a"]), false);
  assert.equal(canViewNetwork(stranger, facts(["a"])), false);
});

test("registry permissions", () => {
  assert.equal(canManageSystems(manager), false);
  assert.equal(canManageAssetRegistry(manager), false);
  assert.equal(canManageAssetRegistry(gm), true);
  assert.equal(canEditAsset(manager, ["a"]), true);
  assert.equal(canEditAsset(manager, ["b"]), false);
  assert.equal(canEditAsset(operator, ["a"]), false);
});

test("a line without a system is GM-only", () => {
  assert.equal(canAccessLine(manager, ""), false);
  assert.equal(canAccessLine(gm, ""), true);
  assert.equal(canManageLine(manager, "a"), true);
  assert.equal(canManageLine(operator, "a"), false);
});

test("network view and whole-network rules", () => {
  assert.equal(canViewNetwork(manager, facts(["a", "b"])), true);
  assert.equal(canViewNetwork(manager, facts(["b"])), false);
  assert.equal(canUseWholeNetwork(manager, facts(["a"])), true);
  assert.equal(canUseWholeNetwork(manager, facts(["a", "b"])), false);
  assert.equal(canUseWholeNetwork(manager, facts(["a"], { hasUnassignedPipes: true })), false);
  assert.equal(canUseWholeNetwork(manager, facts(["a"], { hasUnconnectedAssets: true })), false);
  assert.equal(canUseWholeNetwork(gm, facts(["z"], { hasUnassignedPipes: true })), true);
  assert.equal(canEditNetwork(operator, facts(["a"])), true);
  assert.equal(canEditNetwork(operator, facts(["a", "b"])), false);
  assert.equal(canDeleteNetwork(operator, facts(["a"])), false);
  assert.equal(canDeleteNetwork(manager, facts(["a"])), true);
  assert.equal(canCreateAsset(operator), true);
  assert.equal(canCreateAsset({ role: "transmission_gm" }), false);
  assert.equal(canManageAssetRegistry(operator), false);
  assert.equal(canPlaceAsset(operator, ["a"]), true);
  assert.equal(canPlaceAsset(operator, []), true);
  assert.equal(canPlaceAsset(operator, ["b"]), false);
  assert.equal(canPlaceAsset({ role: "transmission_gm" }, []), false);
  assert.equal(canEditNetwork(manager, facts(["a"])), true);
});

test("an empty or missing network is GM-only", () => {
  assert.equal(canUseWholeNetwork(manager, facts([])), false);
  assert.equal(canUseWholeNetwork(manager, undefined), false);
  assert.equal(canUseWholeNetwork(gm, undefined), true);
});

test("foreign submitter roles count as operator-level and never crash", () => {
  for (const role of ["city_gate_manager", "constructor", "__proto__", undefined, null, 7]) {
    assert.equal(canApproveDesktopRecord(manager, { submitted_by_role: role }, ["a"]), true, String(role));
    assert.equal(canApproveDesktopRecord(operator, { submitted_by_role: role }, ["a"]), false, String(role));
  }
  assert.equal(canApproveDesktopRecord(manager, {}, ["b"]), false);
});

test("publishing needs Manager rank, the whole network and the submitter's level", () => {
  assert.equal(canPublishPlan(manager, {}, facts(["a"])), true);
  assert.equal(canPublishPlan(operator, {}, facts(["a"])), false);
  assert.equal(canPublishPlan(manager, {}, facts(["a", "b"])), false);
  assert.equal(canPublishPlan(manager, { submitted_by_role: "dispatch_gm" }, facts(["a"])), false);
  assert.equal(canPublishPlan(gm, { submitted_by_role: "dispatch_gm" }, facts(["a"])), true);
});

test("audit visibility follows rank", () => {
  assert.equal(canViewAuditLogs(operator), false);
  assert.deepEqual(getViewableAuditLogRoles(operator), []);
  assert.deepEqual(getViewableAuditLogRoles(manager).sort(), ["dispatch_manager", "dispatch_operator"]);
  assert.equal(getViewableAuditLogRoles(gm).length, 3);
});

test("operators get the focused dashboard", () => {
  assert.equal(getDashboardView(operator).mode, "focused");
  assert.equal(getDashboardView(operator).showFleetComparison, false);
  assert.equal(getDashboardView(manager).mode, "full");
});
