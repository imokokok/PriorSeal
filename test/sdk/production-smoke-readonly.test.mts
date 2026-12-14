import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runReadOnlySmoke } from '../../scripts/production-smoke-readonly.mjs';

const currentEntry = '/assets/index-current.js';
const currentHtml = `<!doctype html><html><head><title>PriorSeal</title></head><body><script type="module" src="${currentEntry}"></script></body></html>`;
const routeAssets = [
  'ApiReferencePage-current.js',
  'DeveloperHubPage-current.js',
  'McpPage-current.js',
  'SdkPage-current.js',
  'VerifyPage-current.js',
];

async function createSmokeHarness({ stalePath, staleResponses = 0, staleAssetPath, staleAssetResponses = 0 }: { stalePath?: string; staleResponses?: number; staleAssetPath?: string; staleAssetResponses?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'priorseal-production-smoke-'));
  const assetsDirectory = join(root, 'assets');
  await mkdir(assetsDirectory);
  await writeFile(join(root, 'index.html'), currentHtml);
  const assets = new Map<string, string>([[currentEntry, 'export const current = true;']]);
  for (const name of routeAssets) assets.set(`/assets/${name}`, `export const asset = '${name}';`);
  for (const [path, body] of assets) await writeFile(join(assetsDirectory, path.slice('/assets/'.length)), body);

  const pageReads = new Map<string, number>();
  const assetReads = new Map<string, number>();
  const pauses: number[] = [];
  const expectedVersion = 'a'.repeat(40);
  const pagePaths = new Set(['/', '/developers', '/integrations/mcp', '/verify', '/api', '/sdk', '/capabilities', '/keys', '/privacy', '/terms', '/support']);
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/health/live') return Response.json({ status: 'ok' });
    if (url.pathname === '/health/ready') return Response.json({ status: 'ready', storage: 'd1' });
    if (url.pathname === '/v1/version') return Response.json({ service: 'priorseal', version: expectedVersion });
    if (url.pathname === '/.well-known/priorseal-keys.json') return Response.json({ issuer: 'priorseal.xyz', keys: [{ issuer: 'priorseal.xyz', status: 'active' }] });
    if (url.pathname === '/v1/capabilities') return Response.json({
      schema: 'priorseal.capabilities.v1',
      issuer: 'priorseal.xyz',
      audience: 'priorseal.xyz',
      executionProfiles: ['priorseal.execution-profile.exact-call.v1'],
      authorizers: ['eip712'],
      proofMode: 'rfc3161',
      workflowReady: true,
      dependencies: { issuer: 'configured', storage: 'available' },
      chains: [1, 8453, 42161],
      chainReadiness: [1, 8453, 42161].map((chainId) => ({ chainId, rpc: 'configured' })),
    });
    if (pagePaths.has(url.pathname)) {
      const count = (pageReads.get(url.pathname) ?? 0) + 1;
      pageReads.set(url.pathname, count);
      const isStale = url.pathname === stalePath && count <= staleResponses;
      const body = isStale ? currentHtml.replace(currentEntry, '/assets/index-previous.js') : currentHtml;
      return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    if (url.pathname === '/v1/archive') return Response.json({}, { status: 404 });
    const asset = assets.get(url.pathname);
    if (asset !== undefined) {
      const count = (assetReads.get(url.pathname) ?? 0) + 1;
      assetReads.set(url.pathname, count);
      const isStale = url.pathname === staleAssetPath && count <= staleAssetResponses;
      return new Response(isStale ? currentHtml : asset, { headers: { 'content-type': isStale ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' } });
    }
    throw new Error(`Unexpected smoke request: ${url.pathname}`);
  };

  return {
    env: {
      ...process.env,
      PRIORSEAL_BASE_URL: 'https://priorseal.test',
      PRIORSEAL_EXPECTED_VERSION: expectedVersion,
      PRIORSEAL_EXPECTED_HTML_FILE: join(root, 'index.html'),
    },
    fetcher,
    pageReads,
    assetReads,
    pauses,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

test('read-only smoke rejects a malformed health envelope before trusting deployment data', async () => {
  const requests: string[] = [];
  await assert.rejects(runReadOnlySmoke({
    env: { ...process.env, PRIORSEAL_EXPECTED_VERSION: 'a'.repeat(40) },
    log: () => {},
    fetcher: async (input, init) => {
      assert.equal(init?.method, 'GET');
      requests.push(String(input));
      return Response.json([]);
    },
  }), /Liveness response must be a JSON object/);
  assert.equal(requests.length, 1);
});

test('read-only smoke retries a stale version briefly while Cloudflare propagates a release', async () => {
  const pauses: number[] = [];
  let versionReads = 0;
  await assert.rejects(runReadOnlySmoke({
    env: { ...process.env, PRIORSEAL_EXPECTED_VERSION: 'a'.repeat(40) },
    log: () => {},
    pause: async (durationMs) => { pauses.push(durationMs); },
    fetcher: async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/health/live') return Response.json({ status: 'ok' });
      if (path === '/health/ready') return Response.json({ status: 'ready', storage: 'd1' });
      if (path === '/v1/version') {
        versionReads += 1;
        return Response.json({ service: 'priorseal', version: versionReads === 1 ? 'b'.repeat(40) : 'a'.repeat(40) });
      }
      if (path === '/.well-known/priorseal-keys.json') return Response.json({ issuer: 'priorseal.xyz', keys: [] });
      if (path === '/v1/capabilities') return Response.json({});
      return Response.json([]);
    },
  }), /Expected issuer has no published active key/);
  assert.equal(versionReads, 2);
  assert.deepEqual(pauses, [2_000]);
});

test('read-only smoke still rejects a version mismatch after its bounded propagation wait', async () => {
  const pauses: number[] = [];
  let versionReads = 0;
  await assert.rejects(runReadOnlySmoke({
    env: { ...process.env, PRIORSEAL_EXPECTED_VERSION: 'a'.repeat(40) },
    log: () => {},
    pause: async (durationMs) => { pauses.push(durationMs); },
    fetcher: async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/health/live') return Response.json({ status: 'ok' });
      if (path === '/health/ready') return Response.json({ status: 'ready', storage: 'd1' });
      if (path === '/v1/version') {
        versionReads += 1;
        return Response.json({ service: 'priorseal', version: 'b'.repeat(40) });
      }
      if (path === '/.well-known/priorseal-keys.json') return Response.json({ issuer: 'priorseal.xyz', keys: [] });
      if (path === '/v1/capabilities') return Response.json({});
      throw new Error(`Unexpected request: ${path}`);
    },
  }), /Production version does not match the exact requested SHA/);
  assert.equal(versionReads, 8);
  assert.equal(pauses.length, 7);
  assert(pauses.every((durationMs) => durationMs === 2_000));
});

test('read-only smoke retries a stale static page while the release assets propagate', async () => {
  const harness = await createSmokeHarness({ stalePath: '/developers', staleResponses: 1 });
  try {
    const result = await runReadOnlySmoke({ ...harness, log: () => {}, pause: async (durationMs) => { harness.pauses.push(durationMs); } });
    assert.equal(result.ok, true);
    assert.equal(harness.pageReads.get('/developers'), 2);
    assert.deepEqual(harness.pauses, [2_000]);
  } finally {
    await harness.cleanup();
  }
});

test('read-only smoke still fails when a static page never references the release assets', async () => {
  const harness = await createSmokeHarness({ stalePath: '/developers', staleResponses: 10 });
  try {
    await assert.rejects(runReadOnlySmoke({ ...harness, log: () => {}, pause: async (durationMs) => { harness.pauses.push(durationMs); } }), /Static page \/developers does not reference the current build/);
    assert.equal(harness.pageReads.get('/developers'), 8);
    assert.deepEqual(harness.pauses, Array(7).fill(2_000));
  } finally {
    await harness.cleanup();
  }
});

test('read-only smoke retries a stale route asset while Cloudflare propagates the release', async () => {
  const staleAssetPath = '/assets/DeveloperHubPage-current.js';
  const harness = await createSmokeHarness({ staleAssetPath, staleAssetResponses: 1 });
  try {
    const result = await runReadOnlySmoke({ ...harness, log: () => {}, pause: async (durationMs) => { harness.pauses.push(durationMs); } });
    assert.equal(result.ok, true);
    assert.equal(harness.assetReads.get(staleAssetPath), 2);
    assert.deepEqual(harness.pauses, [2_000]);
  } finally {
    await harness.cleanup();
  }
});

test('read-only smoke still fails when a route asset never matches the release build', async () => {
  const staleAssetPath = '/assets/DeveloperHubPage-current.js';
  const harness = await createSmokeHarness({ staleAssetPath, staleAssetResponses: 10 });
  try {
    await assert.rejects(runReadOnlySmoke({ ...harness, log: () => {}, pause: async (durationMs) => { harness.pauses.push(durationMs); } }), /Deployed route asset DeveloperHubPage-current\.js does not match the current release build/);
    assert.equal(harness.assetReads.get(staleAssetPath), 8);
    assert.deepEqual(harness.pauses, Array(7).fill(2_000));
  } finally {
    await harness.cleanup();
  }
});
