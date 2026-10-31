// What a signed-in user leaves in this browser, and how it's kept from the next
// one. Tabs, handed-over windows and recovered canvases can hold records from
// systems the next user can't see; theme and layout preferences stay.

export const OWNER_KEY = "widispatch.dataOwner";

const USER_DATA_KEYS = new Set(["widispatch.windows", "widispatch.home.filters"]);
const USER_DATA_PREFIXES = ["widispatch.tabs.", "widispatch.window.", "widispatch.windowReturnPending."];

export const isUserDataKey = (key) =>
  USER_DATA_KEYS.has(key) || USER_DATA_PREFIXES.some((prefix) => key.startsWith(prefix));

export function clearUserStorage(storage) {
  const keys = [];
  for (let index = 0; index < storage.length; index += 1) keys.push(storage.key(index));
  keys.filter((key) => key && isUserDataKey(key)).forEach((key) => storage.removeItem(key));
}

async function clearCanvasDatabase() {
  const { CanvasDatabase, isIndexedDbAvailable } = await import("../canvas/persistence/canvasDb.ts");
  if (!isIndexedDbAvailable()) return;
  const db = new CanvasDatabase();
  try {
    await Promise.all([db.workspaces.clear(), db.session.clear()]);
  } finally {
    db.close();
  }
}

/** Removes everything user-specific. Storage failures never block sign-in or sign-out. */
export async function clearUserData() {
  try {
    clearUserStorage(window.localStorage);
    window.localStorage.removeItem(OWNER_KEY);
  } catch (error) {
    console.warn("[auth] could not clear stored tabs", error);
  }
  try {
    await clearCanvasDatabase();
  } catch (error) {
    console.warn("[auth] could not clear recovered canvases", error);
  }
}

/**
 * Before the app renders for `userId`: anything not known to be theirs goes.
 * Clearing on sign-out alone isn't enough, because a closing page can flush
 * pending writes after the clear. Returns true when data was cleared.
 */
export async function claimUserData(userId) {
  let owner = null;
  try {
    owner = window.localStorage.getItem(OWNER_KEY);
  } catch {
    owner = null;
  }
  if (owner === userId) return false;
  await clearUserData();
  try {
    window.localStorage.setItem(OWNER_KEY, userId);
  } catch {
    // Storage blocked: nothing persisted to protect, either.
  }
  return true;
}
