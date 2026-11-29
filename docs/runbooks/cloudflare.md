# Cloudflare production runbook

PriorSeal deploys the web console and API as one Cloudflare Worker. `wrangler.jsonc` is the reviewed production manifest: the apex and `www` hostnames are Worker Custom Domains; static assets come from `web/dist`; `/mcp`, `/v1/*`, `/health/*`, `/.well-known/*`, and `/openapi/*` execute Worker-first; the `DB` binding points to `priorseal-production` in D1; `priorseal-observations` delivers observation jobs; and the 15-minute cron recovers persisted jobs that need another delivery. D1 is the sole production persistence backend.

## Release

1. After publishing the v2-aware SDK/verifier, apply pending files in `d1/migrations/` to `priorseal-production` using Wrangler's remote D1 migrations command. Check the schema and data before deploying. `npm run db:migrate` and `npm run production:check` apply to the separate PostgreSQL/Node path, not the D1 Worker.
2. Open a pull request and require `release-check` to pass before merging. The production workflow waits for a successful `CI` run on a main push, so it does not repeat the full test, browser, audit, and build suite after merge.
3. Confirm the Worker Secrets named in `wrangler.jsonc` exist. To enable the optional private uploaded-evidence archive, also set `PRIORSEAL_ARCHIVE_CREDENTIALS_JSON` as a Worker secret; configure only token hashes, never raw bearer tokens. The R2-backed archive is not provisioned in this account yet, so new artifacts use the D1 `entry_json` path; if R2 is enabled later, apply D1 migration 0012 before deploying code that expects schema capability 12. Follow [the archive runbook](project-evidence-archive.md) for scoped writer/reviewer credentials. Never copy their values into the manifest, logs, issue trackers, or this runbook.
4. After a successful main-branch CI run, `.github/workflows/deploy-production.yml` deploys the exact CI SHA through `npm run worker:deploy`. That command refreshes `origin/main`, refuses stale or dirty source, tags the Worker version with the full Git SHA, and confirms the uploaded version is receiving 100% traffic. If a newer main commit supersedes the queued run, the workflow skips it; the newer successful CI run owns deployment. Do not deploy with a bare `wrangler deploy`.
5. The workflow runs `npm run mcp:compatibility:check` and `npm run production:smoke -- --read-only` against `https://priorseal.xyz` after deployment. The MCP proof negotiates modern and legacy protocol versions and checks the published tool surface without creating authorizations, observations, signatures, or transactions. The read-only smoke checks the deployed SHA, D1 readiness, key registry, console routes, and static asset identity using GET requests only. The release summary records the Worker version ID; a same-run JSON artifact records the source CI/deploy run IDs, commit/tree SHA, version, verified 100% traffic, and check outcomes for 90 days. Configure `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the GitHub `Production` environment before enabling the workflow.
6. Keep the persisted EIP-712/RFC 3161 smoke as an on-demand check for changes to authorization, timestamping, persistence, or D1 schema. It writes synthetic test rows, so do not run it on every deployment. Use `npm run production:smoke:pending` only when queue or cron behavior changes; its retry can take about ten minutes. If interrupted, resume with `PRIORSEAL_PENDING_JOB_ID` rather than creating another pending job.
7. MCP protocol compatibility is checked automatically on every production deploy. Run it locally before release when MCP transport or tool contracts change. For a no-spend observer compatibility drill, bind a legacy v1 intent to a previously confirmed public EVM transaction and verify the receipt bundle locally with a separately pinned public key.

For the optional `RPC_FINALIZED` criterion, verify that each selected chain's configured RPC supports the `finalized` block tag before requiring it in the production policy. A missing tag leaves the observation pending. External clients using npm `priorseal-sdk@0.8.0` cannot verify intents with the new signed finality constraints; upgrade them to 0.9.0 before opting in. The default confirmation criterion remains compatible with historical intents.

## Read-only release verification

The default `production:smoke` command above deliberately creates a synthetic zero-value authorization and independently checks its stored EIP-712/RFC 3161 evidence. It uses a temporary generated test signer and does not broadcast a transaction. Use the explicit `--read-only` mode when only GET requests are authorized or desired:

```sh
PRIORSEAL_EXPECTED_VERSION=$(git rev-parse HEAD) npm run production:smoke -- --read-only
```

This checks the exact Worker Git tag, D1 readiness, audience/issuer, the exact-call profile, EIP-712 support, the configured RPC for every expected chain, proof mode, the public MCP guide and console pages, and their entry asset against the locally built `web/dist/index.html`. It also compares the deployed MCP-guide, console, exact-call, verifier, archive and quickstart JavaScript chunks byte-for-byte with the current release build. Configuration does not prove current RPC/TSA reachability, and GET-only checks do not create a new timestamp or exercise wallet signing. Keep the existing synthetic authorization smoke as the separate end-to-end proof check when authorized.

Defaults target issuer/audience `priorseal.xyz`, proof mode `rfc3161`, and chain IDs `1,8453,42161`. Override deliberately with `PRIORSEAL_BASE_URL`, `PRIORSEAL_EXPECTED_ISSUER`, `PRIORSEAL_EXPECTED_AUDIENCE`, `PRIORSEAL_EXPECTED_PROOF_MODE`, or `PRIORSEAL_EXPECTED_CHAINS`. To verify `www`, change only the base URL; issuer/audience remain the deployment identity. `PRIORSEAL_EXPECTED_POLICY_FILE=config/authorization-policy.public-beta.json` additionally compares the public capability hash with the reviewed policy. `PRIORSEAL_EXPECTED_HTML_FILE` can identify a separately retained release build's HTML.

The deployed secret policy must allow `CONTRACT_CALL` and must not contain transfer-only `allowedAssets`, `allowedRecipients`, or `maxAmount` constraints if exact-call is advertised. The reviewed public-beta policy supports both transfer and exact-call. The restrictive production policy example intentionally starts with empty allowlists/zero maximum and cannot be copied unchanged while promising router exact-call support. Do not remove customer security controls merely to obtain a green capability check; choose a reviewed compatible profile/policy instead. Base Sepolia is a supported development profile but is not one of the default production policy chains.

To check the private archive without writing evidence, supply a temporary mode-0600 JSON file through `PRIORSEAL_ARCHIVE_SMOKE_CREDENTIALS_FILE`. Its structure is:

```json
{
  "credentials": [
    {
      "token": "<raw scoped token from the operator secret manager>",
      "projectId": "<expected project>",
      "environment": "production",
      "role": "reviewer"
    }
  ]
}
```

Use `PRIORSEAL_REQUIRE_ARCHIVE=1` to require both an enabled archive and a credential file. The script reads scoped metadata/export pages, checks `private, no-store`, and compares hashes of any already-existing artifact; it never uploads one. If credentials for another project are supplied and an existing artifact is available, it checks that cross-project retrieval returns 404. Empty archives cannot demonstrate existing-object isolation, and reviewer upload denial is intentionally not exercised by a GET-only script; those boundaries remain covered by the automated HTTP and D1 tests. Output contains only deployment/scope/check summaries, never tokens or artifact contents. Keep the temporary file outside the repository, deliver credentials privately, and remove the temporary copy after the check.

## Bindings and recovery

The production Worker requires `DB`, `OBSERVATION_QUEUE`, `HTTP_RATE_LIMITER`, `CF_VERSION_METADATA`, and `ASSETS`. Publish the updated offline SDK and move relying clients to its v2-aware verifier before deploying the issuer: older SDK builds reject new Merkle receipts. Cold-start readiness checks the D1 authorization, Merkle, job, receipt, and (when enabled) archive tables. The Rate Limiting binding protects dynamic API routes with a shared per-location counter and fails closed if the binding is unavailable. Queue delivery is at-least-once, so database writes remain idempotent. A nonterminal queue delivery sends a fresh delayed prompt before acknowledging the current message; this keeps future work alive even when a prompt arrives slightly before `next_attempt_at` and avoids coupling the eight business attempts to one Queue message's retry counter. D1 owns job state and lease ownership; the 15-minute cron and queue prompts can reclaim an expired `RUNNING` lease after an interrupted consumer.

If queue deliveries fail, inspect Worker logs without printing request bodies or secrets, fix the dependency, then let the cron recover eligible rows. If D1 is unavailable or its schema check fails, keep readiness failed and do not bypass it. If an RPC endpoint fails, preserve the pending/undetermined distinction and rotate only to another explicitly configured endpoint for the same chain.

Queue consumers handle up to five prompts per invocation and atomically claim only the job named in each message. Each message is acknowledged independently after its terminal state is confirmed or a delayed replacement is sent; a failure retries only that message. The 15-minute cron retains the bounded due-job sweep for lost prompts and expired leases. Queue and cron invocations compose background services without an HTTP server, and the application observation service owns reorg detection and atomic signed-evidence persistence.

## DNS and rollback

Cloudflare is authoritative through `adrian.ns.cloudflare.com` and `tanner.ns.cloudflare.com`. Worker Custom Domains own the active DNS records and certificates. The previous origin values are `A @ 216.24.57.1` and `CNAME www priorseal.xyz`; retain them only as audited rollback data, not as active Cloudflare records. Recursive resolvers can continue using the previous nameservers until their cached delegation expires, so keep the previous hosting service healthy for at least 48 hours after the registrar cutover. Do not remove it until both domains have served the expected Worker build over HTTPS, the production flow has passed, and the overlap window has elapsed.

For a D1 release regression, roll back the Worker code only when its D1 schema contract remains compatible. If data recovery is required, inspect the available D1 Time Travel window or restore a verified export into an isolated database first; never overwrite the active database or switch bindings before reconciling records written after the recovery point. For a separate DNS/origin rollback while Cloudflare remains authoritative, remove the two Worker Custom Domains and recreate the recorded proxied apex A and `www` CNAME origin records. To roll back to another DNS provider, first restore a complete tested zone there, then change nameservers at the registrar. Nameserver changes can take 24–48 hours, so never delete the working Cloudflare zone as a first response.

After stable cutover, remove obsolete provider-specific build artifacts from the repository. The current `Dockerfile`, `docker-compose.yml`, and Node bootstrap are intentionally retained as the supported local-development path; they are provider-neutral and are not used by the Cloudflare production deployment.
