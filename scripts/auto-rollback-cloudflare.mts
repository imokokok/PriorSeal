import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { activeVersionIdFromLatestDeployment, type CloudflareDeployment } from './cloudflare-deployment-utils.mjs';

type PublicVersion = { service?: unknown; version?: unknown };

const expectedReleaseSha = process.env.PRIORSEAL_EXPECTED_VERSION;
const deployedVersionId = process.env.PRIORSEAL_DEPLOYED_WORKER_VERSION_ID;
const previousVersionId = process.env.PRIORSEAL_PREVIOUS_WORKER_VERSION_ID;
const previousReleaseSha = process.env.PRIORSEAL_PREVIOUS_RELEASE_SHA;
const baseUrl = process.env.PRIORSEAL_BASE_URL ?? 'https://priorseal.xyz';
const workerName = 'priorseal';

function output(values: Record<string, string>): void {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) appendFileSync(outputPath, `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`, 'utf8');
}

function skip(reason: string): void {
  console.log(`Automatic rollback skipped: ${reason}`);
  output({ rollback: 'skipped' });
}

function parseWorkerDeployments(value: unknown): CloudflareDeployment[] {
  if (!Array.isArray(value)) throw new Error('Cloudflare returned an invalid Worker deployment list.');
  return value.map((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Cloudflare deployment ${index + 1} is not an object.`);
    const createdOn = (item as Record<string, unknown>).created_on;
    if (typeof createdOn !== 'string' || !Number.isFinite(Date.parse(createdOn))) throw new Error(`Cloudflare deployment ${index + 1} has an invalid creation timestamp.`);
    const versions = (item as Record<string, unknown>).versions;
    if (!Array.isArray(versions)) throw new Error(`Cloudflare deployment ${index + 1} has no versions list.`);
    return { created_on: createdOn, versions: versions.map((version, versionIndex) => {
      if (version === null || typeof version !== 'object' || Array.isArray(version)) throw new Error(`Cloudflare deployment ${index + 1} version ${versionIndex + 1} is not an object.`);
      const entry = version as Record<string, unknown>;
      if (typeof entry.version_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(entry.version_id)
        || typeof entry.percentage !== 'number' || !Number.isFinite(entry.percentage) || entry.percentage < 0 || entry.percentage > 100) {
        throw new Error(`Cloudflare deployment ${index + 1} version ${versionIndex + 1} has invalid identity or traffic.`);
      }
      return { version_id: entry.version_id, percentage: entry.percentage };
    }) };
  });
}

async function readPublicVersion(): Promise<string | null> {
  try {
    const response = await fetch(new URL('/v1/version', baseUrl), {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const payload = await response.json() as PublicVersion;
    return payload.service === 'priorseal' && typeof payload.version === 'string' && /^[0-9a-f]{40}$/.test(payload.version)
      ? payload.version
      : null;
  } catch {
    return null;
  }
}

function readActiveVersionId(): string | null {
  const inspection = spawnSync('npm', ['exec', '--', 'wrangler', 'deployments', 'list', '--name', workerName, '--json'], {
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (inspection.error || (inspection.status ?? 1) !== 0) return null;
  let deploymentData: unknown;
  try {
    deploymentData = JSON.parse(inspection.stdout.trim()) as unknown;
  } catch {
    return null;
  }
  let deployments: CloudflareDeployment[];
  try {
    deployments = parseWorkerDeployments(deploymentData);
  } catch {
    return null;
  }
  const activeVersionId = activeVersionIdFromLatestDeployment(deployments);
  return activeVersionId && /^[0-9a-f-]{36}$/i.test(activeVersionId) ? activeVersionId : null;
}

async function main(): Promise<void> {
  if (!expectedReleaseSha || !/^[0-9a-f]{40}$/.test(expectedReleaseSha)
    || !deployedVersionId || !/^[0-9a-f-]{36}$/i.test(deployedVersionId)) {
    throw new Error('PRIORSEAL_EXPECTED_VERSION must contain the full release Git SHA.');
  }
  if (!previousVersionId || !/^[0-9a-f-]{36}$/i.test(previousVersionId) || !previousReleaseSha || !/^[0-9a-f]{40}$/.test(previousReleaseSha)) {
    skip('the deploy did not capture a verified previous Worker version and release SHA');
    return;
  }

  const activeVersionId = readActiveVersionId();
  if (activeVersionId !== deployedVersionId) {
    skip('Cloudflare no longer reports this run\'s Worker version as the active 100% deployment');
    return;
  }

  const rollback = spawnSync('npm', [
    'exec', '--', 'wrangler', 'rollback', previousVersionId,
    '--name', workerName,
    '--message', `Automatic rollback after application smoke failure for ${expectedReleaseSha}`,
    '--yes',
  ], { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (rollback.stdout) process.stdout.write(rollback.stdout);
  if (rollback.stderr) process.stderr.write(rollback.stderr);
  if (rollback.error) throw rollback.error;
  if ((rollback.status ?? 1) !== 0) throw new Error('Wrangler could not restore the captured previous Worker version.');

  let lastSha: string | null = null;
  let restored = false;
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    lastSha = await readPublicVersion();
    const inspection = spawnSync('npm', ['exec', '--', 'wrangler', 'deployments', 'list', '--name', workerName, '--json'], {
      encoding: 'utf8',
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (inspection.error) throw inspection.error;
    if ((inspection.status ?? 1) !== 0) throw new Error('Wrangler could not verify the restored Worker deployment.');
    let deploymentData: unknown;
    try {
      deploymentData = JSON.parse(inspection.stdout.trim()) as unknown;
    } catch {
      throw new Error('Wrangler returned invalid JSON while verifying the restored Worker deployment.');
    }
    const deployments = parseWorkerDeployments(deploymentData);
    const active = activeVersionIdFromLatestDeployment(deployments) === previousVersionId;
    if (active && lastSha === previousReleaseSha) {
      restored = true;
      break;
    }
    if (attempt < 10) await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  if (!restored) throw new Error(`Rollback was issued, but public release ${lastSha ?? 'unavailable'} did not converge to the captured prior release.`);

  output({ rollback: 'executed', rollback_worker_version_id: previousVersionId, rollback_release_sha: previousReleaseSha });
  console.log(`Automatic rollback verified: Worker ${previousVersionId} now serves release ${previousReleaseSha} at 100% traffic.`);
}

await main().catch((error: unknown) => {
  console.error(error);
  output({ rollback: 'failed' });
  process.exitCode = 1;
});
