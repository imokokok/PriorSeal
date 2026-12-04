import { hashJson } from '../../domain/hashing.mjs';
import { matchX402Route, type X402Config } from '../../infrastructure/payments/x402-exact-evm.mjs';

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export type X402CreditPack = {
  packId: string;
  credits: string;
  priceUsd: string;
  checkoutPath: string;
};

export type X402CreditPacks = {
  schema: 'priorseal.x402-credit-packs.v1';
  packs: X402CreditPack[];
  findByPath: (path: string) => X402CreditPack | undefined;
};

/**
 * x402 is the checkout rail, while credits remain the write-workflow meter.
 * This parser deliberately accepts only fixed pack SKUs: callers cannot
 * choose arbitrary prices or credit quantities in a request.
 */
export function parseX402CreditPacks(value: unknown, x402: X402Config | undefined): X402CreditPacks | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (!x402) throw new TypeError('PRIORSEAL_X402_CREDIT_PACKS_JSON requires x402 to be configured');
  const root = record(value, 'PRIORSEAL_X402_CREDIT_PACKS_JSON');
  exactKeys(root, ['packs', 'schema'], 'PRIORSEAL_X402_CREDIT_PACKS_JSON');
  if (root.schema !== 'priorseal.x402-credit-packs.v1' || !Array.isArray(root.packs) || root.packs.length < 1 || root.packs.length > 16) throw new TypeError('PRIORSEAL_X402_CREDIT_PACKS_JSON has an invalid shape');
  const seen = new Set<string>();
  const packs = root.packs.map((value, index): X402CreditPack => {
    const pack = record(value, `x402 credit pack ${index}`);
    exactKeys(pack, ['credits', 'packId', 'priceUsd'], `x402 credit pack ${index}`);
    if (typeof pack.packId !== 'string' || !IDENTIFIER.test(pack.packId) || seen.has(pack.packId) || typeof pack.credits !== 'string' || !positiveUint(pack.credits) || typeof pack.priceUsd !== 'string' || !positiveUsd(pack.priceUsd)) {
      throw new TypeError(`x402 credit pack ${index} is invalid`);
    }
    seen.add(pack.packId);
    const checkoutPath = `/v1/verified-action?operation=${encodeURIComponent(pack.packId)}`;
    const routeUrl = new URL(checkoutPath, 'http://priorseal.local');
    const route = matchX402Route(x402, 'GET', routeUrl.pathname, checkoutPath);
    if (!route || route.method !== 'GET' || route.price !== `$${pack.priceUsd}`) throw new TypeError(`x402 credit pack ${pack.packId} requires a Verified Action operation priced $${pack.priceUsd}`);
    return { packId: pack.packId, credits: pack.credits, priceUsd: pack.priceUsd, checkoutPath };
  });
  return {
    schema: 'priorseal.x402-credit-packs.v1', packs,
    findByPath: (requestUrl) => {
      let url: URL;
      try { url = new URL(requestUrl, 'http://priorseal.local'); } catch { return undefined; }
      if (url.pathname !== '/v1/verified-action' || url.searchParams.getAll('operation').length !== 1) return undefined;
      return packs.find(pack => url.searchParams.get('operation') === pack.packId && [...url.searchParams.keys()].every(key => key === 'operation'));
    },
  };
}

/** Derive a durable, non-secret purchase id from the payment ledger identity. */
export function x402CreditPurchaseId(paymentLedgerId: string) {
  if (!/^xpl_[0-9a-f]{32}$/.test(paymentLedgerId)) throw new TypeError('Invalid x402 payment ledger identifier');
  return `xcp_${hashJson({ paymentLedgerId }).slice(0, 32)}`;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function exactKeys(value: Record<string, unknown>, keys: string[], label: string) {
  if (Object.keys(value).sort().join(',') !== keys.sort().join(',')) throw new TypeError(`${label} has unknown or missing fields`);
}
function positiveUint(value: string) { return /^(?:0|[1-9][0-9]*)$/.test(value) && BigInt(value) > 0n && BigInt(value) <= 9_007_199_254_740_991n; }
function positiveUsd(value: string) { return /^(?:0|[1-9][0-9]{0,4})\.[0-9]{1,6}$/.test(value) && BigInt(value.replace('.', '')) > 0n; }
