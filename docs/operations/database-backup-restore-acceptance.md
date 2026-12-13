# PriorSeal database backup and isolated restore acceptance

**Status: NOT ACCEPTED.** The current audit found no durable backup artifact or isolated-restore proof for the current target data. This document defines the evidence required before a backup is called recoverable. It does not record a backup or restore run.

## Current source-of-record matrix

| Area | Committed reference / known fact | Live or provider evidence |
| --- | --- | --- |
| Production database backend | [wrangler.jsonc](../../wrangler.jsonc) sets PRIORSEAL_DATABASE_BACKEND=d1 and binds DB to priorseal-production (5d1d57aa-0a67-48e6-a60f-8015b079d3bb). | Confirm the deployed Worker environment and effective D1 ID with an approved read-only readback before any run: **TBD**. The committed config alone does not prove the active binding. |
| Staging database | The committed staging environment declares priorseal-staging (2a1ac01a-af10-4f2d-918e-41e8c13d39da). | Deployment state and suitability for restore isolation: **TBD**. Do not use it as a restore target without a separate isolation and ownership check. |
| Expected schema source | [d1/migrations/](../../d1/migrations/) contains migrations through 0013_mcp_wallet_oauth.sql; [CHANGELOG.md](../../CHANGELOG.md) records the production persistence cutover to Cloudflare D1. | Applied migration ledger and live schema manifest: **TBD**. Reconcile the actual source before export. |
| Backup artifact destination | No approved destination is established by this checklist. R2 and Neon Object Storage are candidates only. | Provider, account/bucket or project, durable retention, access policy, configuration, write/readback, and restore access: **TBD**. No R2 or Neon Object Storage backup configuration or test is claimed. |
| Encryption key custody | No approved key version or independent recovery path is established here. | Secret-manager identity, independent custody, recovery/rotation procedure, and authorized custodians: **TBD**. |
| Backup and restore evidence | No durable artifact, successful readback, isolated restore, or reconciliation evidence has been identified. | **TBD / not run**. |

Migration 0012_evidence_archive_r2_index.sql describes an optional R2-backed product evidence archive. That application feature is separate from backup storage and is not evidence that a backup bucket, retention policy, credentials, key custody, or restore path is configured or tested.

## Acceptance checklist

A named run owner completes these gates in order. Any unknown, mismatch, missing evidence, or capacity overrun blocks acceptance. A production restore is never a drill target.

### 1. Coordinate and freeze the source

- [ ] Assign one accountable owner, one operator, and one independent reviewer. Record the run ID, approval, time window, contact/escalation path, and an explicit single-flight check showing no overlapping backup, restore, or maintenance run.
- [ ] Capture the repository commit, Worker deployment/version, environment, provider account reference, database name, and effective source database ID. Verify the ID using the deployed binding and an approved read-only provider readback; compare it to the committed configuration above. Stop on any mismatch. Do not include credentials or connection strings in evidence.
- [ ] From the same consistent source snapshot used for the export, capture the applied migration ledger and a complete schema manifest: every included table, column and type, primary/foreign keys, indexes, triggers, and views. Record exclusions with a reason. Reconcile the live manifest to the repository migration chain through the applied version; investigate drift before continuing.
- [ ] Record snapshot start/end timestamps with an explicit UTC offset, snapshot consistency method, source identity, and the source evidence location. Do not combine counts or fingerprints from a different snapshot.

### 2. Approve durable encrypted storage and independent key custody

- [ ] Obtain approval for a durable artifact destination. Record its provider, account/project, bucket/container, region or residency, immutable object prefix, retention and deletion controls, access principals, and the evidence supporting each setting. Keep the destination **TBD** until this approval and readback exist. Do not assume R2 or Neon Object Storage is ready.
- [ ] Approve encryption before upload and record the algorithm/format version. Verify the encryption key is held in an approved secret manager with recovery and rotation procedures independent of the database, artifact account, repository, and operator's workstation. Record only a non-secret key version/reference and the authorized custodians; never record key bytes, credentials, plaintext dumps, or production personal data in logs.
- [ ] Confirm that the restore operator can retrieve the artifact and recover the required key through the approved independent custody process. Missing or untested recovery access blocks acceptance.

### 3. Generate and publish a verifiable backup

- [ ] Create a manifest bound to the frozen snapshot. For every table, record its schema fingerprint, primary-key definition, exact row count, deterministic primary-key-ordered content fingerprint (algorithm and version), and key-range boundaries where applicable. Include schema/migration fingerprints, source IDs, snapshot time, export tool/version, and explicit scope/exclusions.
- [ ] Bound and record work before starting: tables and rows scanned, rows returned, query/read units, bytes read and written, export size, concurrency, duration, retries, and provider limits/usage before and after with observation timestamps and sources. Use bounded pages and timeouts where supported. Set approved per-run ceilings; stop rather than retry without bound. Distinguish measured provider usage from application estimates.
- [ ] Encrypt the export before it leaves the approved source boundary. Record encrypted artifact byte size, ciphertext SHA-256, format version, object key/version, write timestamp, and source snapshot timestamp in the manifest.
- [ ] Write to the approved destination without overwriting an existing artifact. Read the object back using the recovery path; verify object identity, exact size, and ciphertext SHA-256. Decrypt in a controlled non-production workspace, authenticate the encryption format, and validate the archive and manifest. A successful write response without readback is not a pass.

### 4. Restore in an isolated non-production environment

- [ ] Select or provision a separately identified non-production database. Record its provider/account and database ID, owner, environment, and isolation evidence. Verify it cannot route writes to production and that production credentials, payment/facilitator calls, wallet actions, scheduled jobs, and other external side effects are disabled or safely stubbed.
- [ ] Restore only into that isolated target. Record tool/version, start/end timestamps, schema/migration outcome, warnings, and restore result. Never point restore commands at the production ID.
- [ ] Recompute the schema manifest, exact row counts, and deterministic fingerprints for every included table from the restored snapshot. Compare each value to the source manifest. Require exact matches or a documented, approved, table-specific reconciliation; any unexplained difference blocks acceptance.
- [ ] Verify the application starts against the isolated database, passes health and representative read/write checks using synthetic test data, and observes the expected schema capability. Clean up only the synthetic test data through the approved isolated procedure.
- [ ] Check authentication and authorization behavior with a synthetic test identity created for this drill. Verify issuer/audience and environment-specific configuration separately; inspect secret names/presence only and never copy production signing keys, bearer tokens, OAuth grants, or credentials into the restore. Do not use a real customer identity or production session. Record tested flows and results, or mark an inapplicable external Auth dependency with its owner and evidence.

### 5. Review evidence and accept

- [ ] Attach or reference the manifest, encrypted-object metadata, write/readback verification, controlled decrypt/archive validation, isolated-target identity, restore log, schema/count/fingerprint comparison, application/Auth results, and capacity/cost evidence. Redact credentials and personal data; retain raw provider evidence only in an approved access-controlled location.
- [ ] For every evidence item, record its observation timestamp with timezone, source system or command/workflow, run ID, operator, and immutable evidence URI or artifact digest. Record unknown/unavailable measurements as **TBD** with an owner and next evidence step; do not convert missing data into zero or success.
- [ ] Have the independent reviewer verify the source/target IDs, complete manifest coverage, artifact integrity, key-recovery path, exact reconciliation, isolation, resource ceilings, and evidence provenance. Record reviewer, decision, timestamp, and any exceptions.
- [ ] Mark **ACCEPTED** only after every applicable gate passes and the reviewer signs the evidence record. Until then, status remains **NOT ACCEPTED** and the artifact must not be described as a proven recovery point.

## Evidence record template

| Field | Value |
| --- | --- |
| Run ID / approval | TBD |
| Owner / operator / independent reviewer | TBD |
| Start and end time (RFC 3339 with offset) | TBD |
| Repository SHA / Worker deployment version | TBD |
| Source environment / provider account / database name and ID | TBD |
| Applied migration version / schema manifest digest | TBD |
| Snapshot method / snapshot timestamp | TBD |
| Artifact destination / object key and version | TBD |
| Encryption format / key version reference (no key material) | TBD |
| Artifact bytes / ciphertext SHA-256 / readback evidence | TBD |
| Isolated restore environment / database ID | TBD |
| Schema, per-table count, and fingerprint comparison | TBD |
| Application and synthetic Auth checks | TBD |
| Capacity, cost, limits, metric timestamps, and evidence sources | TBD |
| Exceptions / reviewer decision / acceptance timestamp | TBD |
