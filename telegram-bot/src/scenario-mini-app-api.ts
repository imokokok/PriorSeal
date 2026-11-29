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
])
const BASE_LENDING_PROTOCOLS = new Set(['aave-v3-base', 'compound-v3-base'])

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
    if (
      !hasOnlyKeys(parsed, ['type', 'scenario', 'input']) ||
      !hasOnlyKeys(input, ['protocolId', 'action', 'collateralSymbol', 'loanSymbol', 'collateralValueUsd', 'debtValueUsd']) ||
      typeof input.protocolId !== 'string' ||
      !BASE_LENDING_PROTOCOLS.has(input.protocolId) ||
      !['supply', 'borrow'].includes(String(input.action)) ||
      typeof input.collateralSymbol !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9.-]{0,11}$/.test(input.collateralSymbol) ||
      typeof input.loanSymbol !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9.-]{0,11}$/.test(input.loanSymbol) ||
      !boundedAmount(input.collateralValueUsd) ||
      !boundedAmount(input.debtValueUsd, true)
    )
      return null
    return { scenario: 'base_lending', request: { scenario: 'base_lending', input } }
  }

  if (parsed.scenario === 'hyperliquid_perps') {
    if (
      !hasOnlyKeys(parsed, ['type', 'scenario', 'input']) ||
      !hasOnlyKeys(input, ['protocolId', 'action', 'assetSymbol', 'marginAssetSymbol', 'sizeUsd', 'marginValueUsd']) ||
      input.protocolId !== 'hyperliquid-perps-mainnet' ||
      !['open_long', 'open_short'].includes(String(input.action)) ||
      !['BTC', 'ETH'].includes(String(input.assetSymbol)) ||
      input.marginAssetSymbol !== 'USDC' ||
      !boundedAmount(input.sizeUsd) ||
      !boundedAmount(input.marginValueUsd)
    )
      return null
    return { scenario: 'hyperliquid_perps', request: { scenario: 'hyperliquid_perps', input } }
  }

  if (parsed.scenario === 'dex_swap') {
    if (
      !hasOnlyKeys(parsed, ['type', 'scenario', 'input']) ||
      !hasOnlyKeys(input, ['profileId', 'direction', 'amountIn']) ||
      typeof input.profileId !== 'string' ||
      !DEX_PROFILES.has(input.profileId) ||
      !['token0-to-token1', 'token1-to-token0'].includes(String(input.direction)) ||
      typeof input.amountIn !== 'string' ||
      input.amountIn.length > 32 ||
      !/^(?:0\.(?:0*[1-9][0-9]*)|[1-9][0-9]*(?:\.[0-9]+)?)$/.test(input.amountIn)
    )
      return null
    return { scenario: 'dex_swap', request: { scenario: 'dex_swap', input } }
  }

  return null
}
