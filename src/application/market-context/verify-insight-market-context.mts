import { verifyInsightScenarioContext, type VerifiedReadOnlyMarketContext } from '../../domain/insight-scenario-context.mjs';
import { PriorSealError } from '../../domain/errors.mjs';

export const INSIGHT_KEY_REGISTRY_URL = 'https://www.oracleinsight.xyz/.well-known/oracle-keys.json';
const KEY_REGISTRY_MAX_BYTES = 128 * 1024;

async function readBoundedJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > KEY_REGISTRY_MAX_BYTES) throw new PriorSealError('INSIGHT_KEY_REGISTRY_INVALID', 'Insight key registry is too large');
  if (!response.body) throw new PriorSealError('INSIGHT_KEY_REGISTRY_UNAVAILABLE', 'Insight key registry is unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > KEY_REGISTRY_MAX_BYTES) {
      await reader.cancel();
      throw new PriorSealError('INSIGHT_KEY_REGISTRY_INVALID', 'Insight key registry is too large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new PriorSealError('INSIGHT_KEY_REGISTRY_INVALID', 'Insight key registry is not valid JSON');
  }
}

export async function verifyInsightReadOnlyMarketContext(input: {
  request: unknown;
  decision: unknown;
  now?: number;
  fetcher?: typeof fetch;
}): Promise<VerifiedReadOnlyMarketContext> {
  const fetcher = input.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetcher(INSIGHT_KEY_REGISTRY_URL, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    throw new PriorSealError('INSIGHT_KEY_REGISTRY_UNAVAILABLE', 'Insight key registry is unavailable');
  }
  if (!response.ok) throw new PriorSealError('INSIGHT_KEY_REGISTRY_UNAVAILABLE', 'Insight key registry is unavailable');
  const keyRegistry = await readBoundedJson(response);
  let verified;
  try {
    verified = await verifyInsightScenarioContext({ request: input.request, decision: input.decision, keyRegistry, now: input.now });
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'SCENARIO_ATTESTATION_INVALID';
    throw new PriorSealError('MARKET_CONTEXT_INVALID', `Insight market context verification failed: ${reason}`);
  }
  if (!verified.marketContext) throw new PriorSealError('MARKET_CONTEXT_INVALID', 'Insight response is not a verified DEX market context');
  return verified.marketContext;
}
