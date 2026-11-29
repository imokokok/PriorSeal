import assert from 'node:assert/strict'
import test from 'node:test'
import { parseScenarioMiniAppData } from '../src/scenario-mini-app-api.ts'

const envelope = (scenario: string, input: Record<string, unknown>) =>
  JSON.stringify({ type: 'insight_telegram_scenario_v1', scenario, input })

test('Telegram Mini App accepts reviewed lending, perp, and DEX inputs', () => {
  assert.equal(
    parseScenarioMiniAppData(envelope('base_lending', {
      protocolId: 'compound-v3-base', action: 'borrow', collateralSymbol: 'WETH', loanSymbol: 'USDC', collateralValueUsd: 5_000, debtValueUsd: 1_200,
    }))?.scenario,
    'base_lending',
  )
  assert.equal(
    parseScenarioMiniAppData(envelope('hyperliquid_perps', {
      protocolId: 'hyperliquid-perps-mainnet', action: 'open_short', assetSymbol: 'ETH', marginAssetSymbol: 'USDC', sizeUsd: 600, marginValueUsd: 300,
    }))?.scenario,
    'hyperliquid_perps',
  )
  for (const profileId of [
    'base-aerodrome-slipstream-weth-usdc-cl100',
    'base-aerodrome-slipstream-usdc-usdt-cl1',
    'base-weth-usdc',
    'base-uniswap-v3-weth-usdc-500',
    'base-pancakeswap-v3-usdc-usdt',
    'bnb-pancakeswap-v3-usdt-usdc',
    'bnb-pancakeswap-v3-usdt-wbnb',
    'monad-wmon-usdc',
  ]) {
    const payload = parseScenarioMiniAppData(envelope('dex_swap', {
      profileId, direction: 'token0-to-token1', amountIn: '0.01',
    }))
    assert.equal(payload?.scenario, 'dex_swap', profileId)
  }
})

test('Telegram Mini App rejects unknown fields, profiles, values, and oversized payloads', () => {
  const validInput = { profileId: 'base-weth-usdc', direction: 'token0-to-token1', amountIn: '0.01' }
  assert.equal(parseScenarioMiniAppData('{'), null)
  assert.equal(parseScenarioMiniAppData('x'.repeat(4_097)), null)
  assert.equal(parseScenarioMiniAppData(envelope('dex_swap', { ...validInput, recipient: '0x1111111111111111111111111111111111111111' })), null)
  assert.equal(parseScenarioMiniAppData(envelope('dex_swap', { ...validInput, profileId: 'ethereum-unreviewed-pool' })), null)
  assert.equal(parseScenarioMiniAppData(envelope('dex_swap', { ...validInput, amountIn: '0' })), null)
  assert.equal(parseScenarioMiniAppData(envelope('hyperliquid_perps', {
    protocolId: 'hyperliquid-perps-mainnet', action: 'open_long', assetSymbol: 'HYPE', marginAssetSymbol: 'USDC', sizeUsd: 600, marginValueUsd: 300,
  })), null)
})
