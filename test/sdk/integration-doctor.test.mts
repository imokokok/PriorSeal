import test from 'node:test';
import assert from 'node:assert/strict';
import { integrationDoctor } from '../../scripts/integration-doctor.mjs';

type FetchInput = Parameters<typeof fetch>[0];
const requestUrl = (input: FetchInput) => typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

test('PriorSeal doctor checks public health and capabilities without credentials or billable probes', async () => {
  const calls: Array<{ url: string; options: Parameters<typeof fetch>[1] }> = [];
  const result = await integrationDoctor({ fetcher: async (input, options) => {
    const url = requestUrl(input);
    calls.push({ url, options });
    if (url.endsWith('/v1/capabilities')) return Response.json({ audience: 'fixture' });
    return Response.json({ status: url.endsWith('/health/live') ? 'ok' : 'ready' });
  } });
  assert.equal(result.offer, 'priorseal');
  assert.equal(result.ok, true);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.url.startsWith('https://priorseal.xyz/')));
  assert.ok(calls.every(call => Object.keys(call.options?.headers ?? {}).length === 0));
  assert.deepEqual(result.checks.map(check => check.path), ['/health/live', '/health/ready', '/v1/capabilities']);
});

test('independent public health checks run concurrently and retain their documented order', async () => {
  let active = 0;
  let maxActive = 0;
  const result = await integrationDoctor({ fetcher: async input => {
    const url = requestUrl(input);
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 10));
    active -= 1;
    return Response.json(url.endsWith('/v1/capabilities') ? { audience: 'fixture' } : { status: url.endsWith('/health/live') ? 'ok' : 'ready' });
  } });
  assert.equal(maxActive, 3);
  assert.equal(result.ok, true);
  assert.deepEqual(result.checks.map(check => check.path), ['/health/live', '/health/ready', '/v1/capabilities']);
});

test('unsafe remote origins and malformed responses cannot pass readiness', async () => {
  await assert.rejects(integrationDoctor({ priorsealUrl: 'http://remote.invalid' }), /HTTPS/);
  const result = await integrationDoctor({ fetcher: async () => Response.json([]) });
  assert.equal(result.ok, false);
  assert.deepEqual(result.checks.map(check => check.ok), [false, false, false]);
});

test('health checks retry bounded transient transport and upstream failures', async () => {
  const attempts = new Map<string, number>();
  const result = await integrationDoctor({ fetcher: async input => {
    const url = requestUrl(input);
    const count = (attempts.get(url) ?? 0) + 1;
    attempts.set(url, count);
    if (url.endsWith('/health/live') && count === 1) throw new TypeError('simulated connection reset');
    if (url.endsWith('/health/ready') && count === 1) return new Response(JSON.stringify({ status: 'temporarily unavailable' }), { status: 503 });
    if (url.endsWith('/v1/capabilities')) return Response.json({ audience: 'fixture' });
    return Response.json({ status: url.endsWith('/health/live') ? 'ok' : 'ready' });
  } });
  assert.equal(result.ok, true);
  assert.equal(attempts.get('https://priorseal.xyz/health/live'), 2);
  assert.equal(attempts.get('https://priorseal.xyz/health/ready'), 2);
  assert.equal(attempts.get('https://priorseal.xyz/v1/capabilities'), 1);
});
