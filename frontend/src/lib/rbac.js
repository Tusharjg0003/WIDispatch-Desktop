// One permission module for the API and the UI, so they can't disagree. The
// backend stays the authority; this only decides what to show.
export * from "../../../backend/src/rbac.js";
