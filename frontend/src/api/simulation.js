import { apiRequest } from "./client";

// The simulation routes return a useful `error` string (unknown network, bad
// date range, nothing approved to dispatch), which apiRequest surfaces.
const request = (path, method = "GET", payload, signal) =>
  apiRequest(path, { method, signal, ...(payload === undefined ? {} : { body: payload }) });

export function fetchSimulationConfigs() {
  return request("/api/simulation-configs");
}

export function fetchSimulationConfig(id) {
  return request(`/api/simulation-configs/${encodeURIComponent(id)}`);
}

export function createSimulationConfig(body) {
  return request("/api/simulation-configs", "POST", body);
}

export function updateSimulationConfig(id, body) {
  return request(`/api/simulation-configs/${encodeURIComponent(id)}`, "PUT", body);
}

export function deleteSimulationConfig(id) {
  return request(`/api/simulation-configs/${encodeURIComponent(id)}`, "DELETE");
}

export function runSimulation(id, body = {}) {
  return request(`/api/simulation-configs/${encodeURIComponent(id)}/run`, "POST", body);
}

/**
 * Dispatch a config without storing a plan, to fill the tables while the
 * operator picks a network and dates. `networkId` may be an unsaved pick.
 */
export function previewSimulation(id, body = {}, { signal } = {}) {
  return request(`/api/simulation-configs/${encodeURIComponent(id)}/run`, "POST", { ...body, preview: true }, signal);
}

export function fetchDispatchPlan(id) {
  return request(`/api/dispatch-plans/${encodeURIComponent(id)}`);
}

export function publishDispatchPlan(id) {
  return request(`/api/dispatch-plans/${encodeURIComponent(id)}/publish`, "POST", {});
}

export function updateDispatchDecisions(id, body) {
  return request(`/api/dispatch-plans/${encodeURIComponent(id)}/decisions`, "PUT", body);
}
