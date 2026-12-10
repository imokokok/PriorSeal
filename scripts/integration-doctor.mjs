// Generated from integration-doctor.mts by npm run core:build. Do not edit directly.
import { pathToFileURL } from "node:url";
const MAX_REQUEST_ATTEMPTS = 3;
const RETRYABLE_STATUSES = /* @__PURE__ */ new Set([408, 425, 429, 500, 502, 503, 504]);
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function origin(value) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("Use a base origin without credentials, path or query");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error("HTTPS is required outside loopback");
  return url.origin;
}
async function integrationDoctor(options = {}) {
  const base = origin(options.priorsealUrl ?? process.env.PRIORSEAL_BASE_URL ?? "https://priorseal.xyz");
  const fetcher = options.fetcher ?? fetch;
  const read = async (path) => {
    const startedAt = performance.now();
    for (let attempt = 1; attempt <= MAX_REQUEST_ATTEMPTS; attempt += 1) {
      try {
        const response = await fetcher(`${base}${path}`, { redirect: "error", signal: AbortSignal.timeout(3e4) });
        const body = record(await response.json());
        if ((RETRYABLE_STATUSES.has(response.status) || body === null) && attempt < MAX_REQUEST_ATTEMPTS) {
          await response.body?.cancel();
          await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** (attempt - 1)));
          continue;
        }
        return {
          check: { path, status: response.status, durationMs: Math.round(performance.now() - startedAt), ok: response.ok && body !== null },
          body
        };
      } catch {
        if (attempt < MAX_REQUEST_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** (attempt - 1)));
          continue;
        }
        return { check: { path, ok: false, status: null, durationMs: Math.round(performance.now() - startedAt), error: "REQUEST_UNAVAILABLE" }, body: null };
      }
    }
    throw new Error(`Health request failed after ${MAX_REQUEST_ATTEMPTS} attempts`);
  };
  const [live, ready, capabilities] = await Promise.all([
    read("/health/live"),
    read("/health/ready"),
    read("/v1/capabilities")
  ]);
  live.check.ok &&= live.body?.status === "ok";
  ready.check.ok &&= ready.body?.status === "ready";
  capabilities.check.capabilities = capabilities.body;
  capabilities.check.ok &&= typeof capabilities.body?.audience === "string";
  const checks = [live.check, ready.check, capabilities.check];
  return {
    schema: "workflow.integration-diagnostic.v1",
    checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
    offer: "priorseal",
    ok: checks.every((check) => check.ok),
    scope: "PUBLIC_HEALTH_AND_CONFIGURATION_ONLY",
    checks
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await integrationDoctor();
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
export {
  integrationDoctor
};
