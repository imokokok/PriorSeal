type ScenarioPayload = {
  scenario: 'base_lending' | 'hyperliquid_perps' | 'dex_swap'
  request: Record<string, unknown>
}

const DEX_PROFILES = new Set([
  'base-aerodrome-slipstream-weth-usdc-cl100',
  'base-aerodrome-slipstream-usdc-usdt-cl1',
  'base-weth-usdc',
  'base-uniswap-v3-weth-usdc-500',
  'base-pancakeswap-v3-usdc-usdt',
  'bnb-pancakeswap-v3-usdt-usdc',
  'bnb-pancakeswap-v3-usdt-wbnb',
  'monad-wmon-usdc',
  'monad-pancakeswap-v3-wmon-usdc-500',
])
const LENDING_PROTOCOL_CHAIN: Record<string, number> = {
  'aave-v3-base': 8453, 'morpho-blue-base': 8453, 'compound-v3-base': 8453, 'moonwell-base': 8453,
  'aave-v3-polygon': 137, 'morpho-blue-polygon': 137,
  'aave-v3-arbitrum': 42161, 'compound-v3-arbitrum': 42161, 'morpho-blue-arbitrum': 42161,
  'euler-v2-arbitrum': 42161, 'dolomite-arbitrum': 42161, 'fluid-vault-t1-arbitrum': 42161,
  'aave-v3-bnb': 56, 'venus-core-bnb': 56, 'lista-moolah-bnb': 56,
  'euler-v2-base': 8453, 'fluid-vault-t1-base': 8453,
  'morpho-blue-hyperevm': 999, 'euler-v2-hyperevm': 999, 'hyperlend-core-hyperevm': 999,
  'aave-v3-monad': 143, 'morpho-blue-monad': 143, 'euler-v2-monad': 143,
}
const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/
const MORPHO_MARKET_ID = /^0x[a-fA-F0-9]{64}$/
const UINT = /^(?:0|[1-9][0-9]*)$/

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key))
}

function boundedAmount(value: unknown, allowZero = false): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= (allowZero ? 0 : Number.MIN_VALUE) && value <= 1_000_000_000_000
}

/** Parse the untrusted string sent through Telegram WebApp.sendData. */
export function parseScenarioMiniAppData(raw: unknown): ScenarioPayload | null {
  if (typeof raw !== 'string' || raw.length > 4_096) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(parsed) || parsed.type !== 'insight_telegram_scenario_v1' || !isObject(parsed.input)) return null
  const input = parsed.input

  if (parsed.scenario === 'base_lending') {
    const protocolId = typeof input.protocolId === 'string' ? input.protocolId : ''
    const requiresMarketId = protocolId.startsWith('morpho-blue-') || protocolId === 'lista-moolah-bnb'
    const requiresMarketAddress = protocolId.startsWith('euler-v2-') || protocolId.startsWith('fluid-vault-t1-')
    const requiresDolomite = protocolId === 'dolomite-arbitrum'
    const expectedKeys = ['chainId', 'protocolId', 'action', 'collateralSymbol', 'loanSymbol', 'collateralValueUsd', 'debtValueUsd',
      ...(requiresMarketId ? ['marketId'] : []), ...(requiresMarketAddress ? ['marketAddress'] : []),
      ...(protocolId.startsWith('euler-v2-') && input.action === 'borrow' ? ['collateralVaultAddress'] : []),
      ...(requiresDolomite ? ['collateralMarketId', 'loanMarketId', 'accountNumber'] : [])]
    if (
      !hasOnlyKeys(parsed, ['type', 'scenario', 'input']) ||
      !hasOnlyKeys(input, expectedKeys) ||
      typeof input.protocolId !== 'string' ||
      !(protocolId in LENDING_PROTOCOL_CHAIN) ||
      input.chainId !== LENDING_PROTOCOL_CHAIN[protocolId] ||
      !['supply', 'borrow'].includes(String(input.action)) ||
      (protocolId.startsWith('fluid-vault-t1-') && input.action !== 'supply') ||
      typeof input.collateralSymbol !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9.-]{0,15}$/.test(input.collateralSymbol) ||
      typeof input.loanSymbol !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9.-]{0,15}$/.test(input.loanSymbol) ||
      !boundedAmount(input.collateralValueUsd) ||
      !boundedAmount(input.debtValueUsd, true) ||
      (requiresMarketId && (typeof input.marketId !== 'string' || !MORPHO_MARKET_ID.test(input.marketId))) ||
      (requiresMarketAddress && (typeof input.marketAddress !== 'string' || !EVM_ADDRESS.test(input.marketAddress))) ||
      (protocolId.startsWith('euler-v2-') && input.action === 'borrow' && (typeof input.collateralVaultAddress !== 'string' || !EVM_ADDRESS.test(input.collateralVaultAddress))) ||
      (requiresDolomite && (![input.collateralMarketId, input.loanMarketId, input.accountNumber].every((value) => typeof value === 'string' && UINT.test(value))))
    )
      return null
    return { scenario: 'base_lending', request: { scenario: 'base_lending', input } }
  }

  if (parsed.scenario === 'hyperliquid_perps') {
    if (
      !hasOnlyKeys(parsed, ['type', 'scenario', 'input']) ||
      !hasOnlyKeys(input, ['protocolId', 'action', 'assetSymbol', 'marginAssetSymbol', 'sizeUsd', 'marginValueUsd']) ||
      !['hyperliquid-perps-mainnet', 'synthetix-perps-v3-base', 'aster-perps-bnb-mainnet', 'perpl-perps-monad-mainnet', 'drift-v2-mainnet'].includes(String(input.protocolId)) ||
      !['open_long', 'open_short'].includes(String(input.action)) ||
      !/^[A-Z][A-Z0-9.-]{0,15}$/.test(String(input.assetSymbol)) ||
      !['USDC', 'USDT', 'AUSD'].includes(String(input.marginAssetSymbol)) ||
      (input.protocolId === 'hyperliquid-perps-mainnet' && (!['BTC', 'ETH'].includes(String(input.assetSymbol)) || input.marginAssetSymbol !== 'USDC')) ||
      (input.protocolId === 'synthetix-perps-v3-base' && (!['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'PEPE'].includes(String(input.assetSymbol)) || input.marginAssetSymbol !== 'USDC')) ||
      (input.protocolId === 'aster-perps-bnb-mainnet' && (!['BTC', 'ETH'].includes(String(input.assetSymbol)) || input.marginAssetSymbol !== 'USDT')) ||
      (input.protocolId === 'perpl-perps-monad-mainnet' && (!['BTC', 'ETH', 'SOL', 'MON'].includes(String(input.assetSymbol)) || input.marginAssetSymbol !== 'AUSD')) ||
      (input.protocolId === 'drift-v2-mainnet' && (!['BTC', 'ETH', 'SOL'].includes(String(input.assetSymbol)) || input.marginAssetSymbol !== 'USDC')) ||
      !boundedAmount(input.sizeUsd) ||
      !boundedAmount(input.marginValueUsd)
    )
      return null
    return { scenario: 'hyperliquid_perps', request: { scenario: 'hyperliquid_perps', input } }
  }

  if (parsed.scenario === 'dex_swap') {
    if (
      !hasOnlyKeys(parsed, ['type', 'scenario', 'input']) ||
      !Object.keys(input).every((key) => ['profileId', 'direction', 'amountIn', 'recipient', 'maxSlippageBps'].includes(key)) ||
      !['profileId', 'direction', 'amountIn'].every((key) => key in input) ||
      typeof input.profileId !== 'string' ||
      !DEX_PROFILES.has(input.profileId) ||
      !['token0-to-token1', 'token1-to-token0'].includes(String(input.direction)) ||
      typeof input.amountIn !== 'string' ||
      input.amountIn.length > 32 ||
      !/^(?:0\.(?:0*[1-9][0-9]*)|[1-9][0-9]*(?:\.[0-9]+)?)$/.test(input.amountIn) ||
      (input.recipient !== undefined && (typeof input.recipient !== 'string' || !EVM_ADDRESS.test(input.recipient))) ||
      (input.maxSlippageBps !== undefined && input.maxSlippageBps !== 50) ||
      (input.recipient !== undefined && !['base-aerodrome-slipstream-weth-usdc-cl100', 'base-aerodrome-slipstream-usdc-usdt-cl1', 'base-pancakeswap-v3-usdc-usdt', 'bnb-pancakeswap-v3-usdt-usdc', 'bnb-pancakeswap-v3-usdt-wbnb', 'monad-pancakeswap-v3-wmon-usdc-500'].includes(input.profileId))
    )
      return null
    return { scenario: 'dex_swap', request: { scenario: 'dex_swap', input } }
  }

  return null
}
