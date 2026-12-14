import test from 'node:test';
import assert from 'node:assert/strict';
import { runReadOnlySmoke } from '../../scripts/production-smoke-readonly.mjs';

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
