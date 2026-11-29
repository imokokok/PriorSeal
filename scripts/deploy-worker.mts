import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

type WorkerVersion = {
  id: string;
  number: number;
  annotations?: Record<string, string>;
};

type WorkerDeployment = {
  id: string;
  created_on: string;
  versions?: Array<{ version_id: string; percentage: number }>;
};

type PublicVersion = { service?: unknown; version?: unknown };

function parseWorkerDeployments(value: unknown): WorkerDeployment[] {
  if (!Array.isArray(value)) throw new Error('Wrangler returned an invalid deployment list');
  return value.map((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Wrangler deployment ${index + 1} is not an object`);
    const entry = item as Record<string, unknown>;
    const createdOn = entry.created_on;
    if (typeof createdOn !== 'string' || !Number.isFinite(Date.parse(createdOn))) {
      throw new Error(`Wrangler deployment ${index + 1} has an invalid creation timestamp`);
    }
    const versions = entry.versions;
    if (!Array.isArray(versions)) throw new Error(`Wrangler deployment ${index + 1} has no versions list`);
    return {
      id: typeof entry.id === 'string' ? entry.id : '',
      created_on: createdOn,
      versions: versions.map((version, versionIndex) => {
        if (version === null || typeof version !== 'object' || Array.isArray(version)) throw new Error(`Wrangler deployment ${index + 1} version ${versionIndex + 1} is not an object`);
        const entry = version as Record<string, unknown>;
        if (typeof entry.version_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(entry.version_id)
          || typeof entry.percentage !== 'number' || !Number.isFinite(entry.percentage) || entry.percentage < 0 || entry.percentage > 100) {
          throw new Error(`Wrangler deployment ${index + 1} version ${versionIndex + 1} has invalid identity or traffic`);
        }
        return { version_id: entry.version_id, percentage: entry.percentage };
      }),
    };
  });
}

function parseWorkerVersions(value: unknown): WorkerVersion[] {
  if (!Array.isArray(value)) throw new Error('Wrangler returned an invalid Worker versions list');
  return value.map((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Wrangler version ${index + 1} is not an object`);
    const version = item as Record<string, unknown>;
    if (typeof version.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(version.id)
      || typeof version.number !== 'number' || !Number.isSafeInteger(version.number)) {
      throw new Error(`Wrangler version ${index + 1} has invalid identity or number`);
    }
    const annotations = version.annotations;
    if (annotations !== undefined && (annotations === null || typeof annotations !== 'object' || Array.isArray(annotations)
      || Object.values(annotations).some((entry) => typeof entry !== 'string'))) {
      throw new Error(`Wrangler version ${index + 1} has invalid annotations`);
    }
    return { id: version.id, number: version.number, ...(annotations ? { annotations: annotations as Record<string, string> } : {}) };
  });
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
if (git('status', '--porcelain')) throw new Error('Refusing to deploy a dirty worktree; commit the exact release contents first');
try {
  execFileSync('git', ['fetch', 'origin', 'main', '--quiet'], { stdio: 'inherit' });
} catch {
  throw new Error('Refusing to deploy without a fresh origin/main reference');
}
const revision = git('rev-parse', 'HEAD');
if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('Could not determine the release Git SHA');
const mainRevision = git('rev-parse', 'origin/main');
if (revision !== mainRevision) throw new Error(`Refusing to deploy ${revision}: production must deploy the exact origin/main commit ${mainRevision}`);

const readWranglerJson = <T,>(args: string[]): T => {
  const inspection = spawnSync('npm', ['exec', '--', 'wrangler', ...args, '--json'], {
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (inspection.error) throw inspection.error;
  if ((inspection.status ?? 1) !== 0) throw new Error(`Wrangler ${args.join(' ')} failed while inspecting the current release`);
  try {
    return JSON.parse(inspection.stdout.trim()) as T;
  } catch {
    throw new Error(`Wrangler ${args.join(' ')} returned invalid JSON while inspecting the current release`);
  }
};

const previousDeployments = parseWorkerDeployments(readWranglerJson<unknown>(['deployments', 'list', '--env', '']));
const latestDeploymentTimestamp = Math.max(...previousDeployments.map((deployment) => Date.parse(deployment.created_on)));
const latestDeployments = previousDeployments.filter((deployment) => Date.parse(deployment.created_on) === latestDeploymentTimestamp);
if (latestDeployments.length > 1) {
  throw new Error('Refusing to deploy because multiple Cloudflare deployments share the latest creation timestamp');
}
const latestDeployment = latestDeployments[0];
if (latestDeployment) {
  console.log(`Selected latest Cloudflare deployment ${latestDeployment.id} created ${latestDeployment.created_on} for production identity checks`);
}
const latestActiveVersions = latestDeployment?.versions?.filter((entry) => entry.percentage === 100) ?? [];
if (previousDeployments.length > 0 && latestActiveVersions.length !== 1) {
  throw new Error('Refusing to deploy because the latest production deployment does not have exactly one active 100% version');
}
const previousActive = latestActiveVersions[0];
let previousWorkerVersionId = '';
let previousReleaseSha = '';
let previousBaselineDrift = '';
if (previousActive) {
  if (!/^[0-9a-f-]{36}$/i.test(previousActive.version_id)) throw new Error('The active Cloudflare Worker version ID is invalid');
  const response = await fetch('https://priorseal.xyz/v1/version', {
    headers: { accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Could not verify the current production version before deploy (HTTP ${response.status})`);
  let payload: PublicVersion;
  try {
    const value: unknown = await response.json();
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    payload = value as PublicVersion;
  } catch {
    throw new Error('The current production version endpoint returned invalid JSON before deploy');
  }
  if (payload.service !== 'priorseal' || typeof payload.version !== 'string' || !/^[0-9a-f]{40}$/.test(payload.version)) {
    throw new Error('The current production version endpoint did not identify an immutable PriorSeal release');
  }
  const priorVersions = parseWorkerVersions(readWranglerJson<unknown>(['versions', 'list', '--env', '']));
  const priorVersion = priorVersions.find((candidate) => candidate.id === previousActive.version_id);
  if (!priorVersion) throw new Error('Could not inspect the latest active Cloudflare Worker version before deploy');
  const priorTag = priorVersion.annotations?.['workers/tag'];
  if (priorTag && /^[0-9a-f]{40}$/.test(priorTag) && priorTag !== payload.version) {
    const authorizedDrift = previousActive.version_id === 'f0698b45-5467-43d6-8020-49bf12c55970'
      && priorTag === 'ca3015ce1108627508305adb5000b6e0c2c5561e'
      && payload.version === '9dc29c0e279b116f0c92e7a2b8d65bf967cbbc01';
    if (!authorizedDrift) {
      throw new Error(`The public release SHA (${payload.version}) does not match the latest active Cloudflare Worker version tag (${priorTag}; version ${previousActive.version_id}); refusing to deploy until production identity drift is resolved`);
    }
    previousBaselineDrift = `workerVersion=${previousActive.version_id};workerTag=${priorTag};publicSha=${payload.version}`;
    console.log(`::warning::One-time authorized baseline reconciliation: ${previousBaselineDrift}; the ambiguous prior version will not be used for automatic rollback`);
  } else {
    previousWorkerVersionId = previousActive.version_id;
    previousReleaseSha = payload.version;
  }
}

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `previous_worker_version_id=${previousWorkerVersionId}\nprevious_release_sha=${previousReleaseSha}\nprevious_baseline_drift=${previousBaselineDrift}\n`);
}
console.log(previousWorkerVersionId
  ? `Captured rollback target ${previousWorkerVersionId} serving release ${previousReleaseSha}`
  : previousBaselineDrift
    ? 'The previous production identity is ambiguous; this one-time baseline release has no automatic rollback target'
    : 'No prior 100% Worker deployment exists; this release has no automatic rollback target');

const result = spawnSync('npm', ['exec', '--', 'wrangler', 'deploy', '--env', '', '--tag', revision, '--var', `PRIORSEAL_BUILD_VERSION:${revision}`, '--message', `Git ${revision}`], {
  encoding: 'utf8',
  env: process.env,
  stdio: ['inherit', 'pipe', 'pipe'],
});
if (result.error) throw result.error;
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
const status = result.status ?? 1;
if (status !== 0) {
  process.exitCode = status;
} else {
  const deployedVersionId = result.stdout.match(/Current Version ID:\s*([0-9a-f-]{36})/i)?.[1];
  if (!deployedVersionId) throw new Error('Wrangler deploy did not report the uploaded version ID; refusing to verify an ambiguous release');

  const verifyPublishedRelease = async () => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      try {
        const versions = parseWorkerVersions(readWranglerJson<unknown>(['versions', 'list', '--env', '']));
        const version = versions.find((candidate) => candidate.id === deployedVersionId && candidate.annotations?.['workers/tag'] === revision);
        if (!version) throw new Error(`No Cloudflare Worker version is tagged with ${revision}`);

        const deployments = parseWorkerDeployments(readWranglerJson<unknown>(['deployments', 'list', '--env', '']));
        const activeDeployment = deployments.find((deployment) => deployment.versions?.some((entry) => entry.version_id === version.id && entry.percentage === 100));
        if (!activeDeployment) throw new Error(`Cloudflare Worker version ${version.number} is not deployed at 100%`);

        console.log(`Verified uploaded Cloudflare Worker version ${version.number} (${version.id}) at 100% with Git SHA ${revision}`);
        if (process.env.GITHUB_OUTPUT) {
          appendFileSync(process.env.GITHUB_OUTPUT, `worker_version_id=${version.id}\nworker_version_number=${version.number}\n`);
        }
        return;
      } catch (error) {
        lastError = error;
        if (attempt < 5) await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    throw lastError;
  };

  await verifyPublishedRelease();
}
