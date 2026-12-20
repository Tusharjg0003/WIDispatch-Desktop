// The Asset Registry's webhook: it POSTs here when one of its assets changes
// (asset.created/updated/retired/restored, assets.changed for an import or bulk
// edit). The delivery says only *that* something changed, so this answers 204
// and runs the usual pull (syncAssets) a moment later; a burst of deliveries
// runs it once. WIDispatch doesn't copy registry history, so `history.imported`
// (and `ping`) are acknowledged and do nothing. The hourly timer still runs the
// pull, for anything a delivery missed.
//
// REGISTRY_WEBHOOK_SECRET is the `whsec_…` secret the registry printed when the
// webhook was made (its `npm run webhook:create`). Without it, or without the
// registry sync's settings, the route answers 503 and the registry retries later.
import { createHmac, timingSafeEqual } from "node:crypto";
import { isRegistrySyncEnabled, syncAssets } from "./assetRegistrySync.js";

const TOLERANCE_SEC = 300;
const IGNORED_EVENTS = new Set(["ping", "history.imported"]);

export const registryWebhookSecret = (env = process.env) => String(env.REGISTRY_WEBHOOK_SECRET ?? "").trim();

/**
 * Null when `signature` is the registry's `sha256=<hex HMAC(secret, "<timestamp>.<body>")>`
 * and the timestamp is within 5 minutes of `now`; otherwise why it is refused.
 */
export function verifyRegistryWebhook({ secret, timestamp, signature, body, now = Date.now() }) {
  const ts = Number(timestamp);
  if (!/^\d+$/.test(String(timestamp ?? "")) || Math.abs(now / 1000 - ts) > TOLERANCE_SEC) return "stale or missing timestamp";
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`);
  const given = Buffer.from(String(signature ?? ""));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return "bad signature";
  return null;
}

/** Whether a delivery asks for an asset pull. */
export const wantsPull = (event) => !IGNORED_EVENTS.has(event?.type);

/**
 * Runs `run()` once, `delayMs` after the first request() of a burst. A request
 * while it runs (or a run skipped because the timer's pull holds the lease)
 * schedules one more. Returns { request, stop }.
 */
export function createSyncTrigger({ run = () => syncAssets(), delayMs = 2000, log = console } = {}) {
  let timer = null;
  let running = null;
  let again = false;
  let stopped = false;
  const schedule = () => {
    if (stopped || timer) return;
    timer = setTimeout(start, delayMs);
    timer.unref?.();
  };
  const start = () => {
    timer = null;
    again = false;
    running = Promise.resolve()
      .then(() => run())
      .then((r) => {
        if (r?.skipped === "already running") {
          again = true;
          return;
        }
        if (r && !r.skipped) log.log(`asset registry webhook: synced (${r.inserted ?? 0} new, ${r.updated ?? 0} updated, ${r.retired ?? 0} retired)`);
      })
      .catch((err) => log.error(`asset registry webhook sync failed: ${err.message}`))
      .finally(() => {
        running = null;
        if (again) schedule();
      });
  };
  return {
    request() {
      if (running) again = true;
      else schedule();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}

let shared = null;
/** The API process's one trigger (server.js stops it on shutdown). */
export const registrySyncTrigger = () => (shared ??= createSyncTrigger());

/** The route's handler: needs the raw body (express.raw) to check the signature. */
export function registryWebhookHandler({ trigger = registrySyncTrigger } = {}) {
  return (req, res) => {
    const secret = registryWebhookSecret();
    if (!secret || !isRegistrySyncEnabled()) {
      return res.status(503).json({ error: "The Asset Registry webhook is not set up on this server" });
    }
    const body = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
    const refused = verifyRegistryWebhook({
      secret, body, timestamp: req.get("x-webhook-timestamp"), signature: req.get("x-webhook-signature"),
    });
    if (refused) return res.status(401).json({ error: `Webhook refused: ${refused}` });
    let event = null;
    try { event = JSON.parse(body); } catch { return res.status(400).json({ error: "The webhook body is not valid JSON" }); }
    if (wantsPull(event)) (typeof trigger === "function" ? trigger() : trigger).request();
    return res.status(204).end();
  };
}
