import assert from 'node:assert/strict'
import test from 'node:test'
import { commandMenu, homeKeyboard, homeText, navigationPage } from '../src/navigation.ts'

function callbackDataRows(markup: Record<string, unknown>): string[] {
  const rows = markup.inline_keyboard as Array<Array<Record<string, unknown>>>
  return rows.flat().flatMap((button) => typeof button.callback_data === 'string' ? [button.callback_data] : [])
}

function assertNoDashPunctuation(value: string): void {
  assert.doesNotMatch(value, /[\u2012-\u2015\u2E3A\u2E3B]/u)
}

test('home explains the two independent products and the optional combined workflow concisely', () => {
  const text = homeText('en')
  assertNoDashPunctuation(text)
  assertNoDashPunctuation(homeText('zh'))
  assert.match(text, /Insight Pre-Trade/)
  assert.match(text, /PriorSeal Verify Action/)
  assert.match(text, /attach an Insight report/)
  assert.match(text, /never authorizes a transaction/)
  assert.ok(text.length < 400)
  assert.deepEqual(callbackDataRows(homeKeyboard('en')), [
    'product:insight', 'product:priorseal', 'product:combined', 'product:account', 'language:zh',
  ])
})

test('Insight presents four user scenarios and nests prediction venues beneath one scenario', () => {
  const insight = navigationPage('product:insight', 'en', {
    actionAvailable: false,
    scenarioAvailability: { base_lending: false, dex_swap: false, hyperliquid_perps: false },
  })!
  assertNoDashPunctuation(insight.text)
  assert.deepEqual(callbackDataRows(insight.replyMarkup), [
    'scenario:prediction', 'scene-unavailable:base_lending', 'scene-unavailable:dex_swap',
    'scene-unavailable:hyperliquid_perps', 'navigation:home',
  ])
  const prediction = navigationPage('scenario:prediction', 'en', { actionAvailable: false })!
  assertNoDashPunctuation(prediction.text)
  assert.deepEqual(callbackDataRows(prediction.replyMarkup), ['venue:polymarket', 'venue:kalshi', 'product:insight'])
  const kalshi = navigationPage('venue:kalshi', 'en', { actionAvailable: false })!
  assertNoDashPunctuation(kalshi.text)
  assert.match(kalshi.text, /Kalshi/)
  assert.match(kalshi.text, /\/kalshi <ticker>/)
  assert.deepEqual(callbackDataRows(kalshi.replyMarkup), ['scenario:prediction', 'navigation:home'])
})

test('PriorSeal action entry is conditional while receipt verification is always available', () => {
  const unavailable = navigationPage('product:priorseal', 'zh', { actionAvailable: false })!
  assertNoDashPunctuation(unavailable.text)
  assert.match(unavailable.text, /尚未启用行动交接/)
  assert.deepEqual(callbackDataRows(unavailable.replyMarkup), ['navigation:home'])

  const ready = navigationPage('product:priorseal', 'en', { actionAvailable: true })!
  assertNoDashPunctuation(ready.text)
  assert.deepEqual(callbackDataRows(ready.replyMarkup), ['action:help', 'navigation:home'])
  const buttons = (ready.replyMarkup.inline_keyboard as Array<Array<Record<string, unknown>>>).flat()
  const receiptUrl = buttons.find(({ url }) => typeof url === 'string')?.url
  assert.equal(receiptUrl, 'https://priorseal.xyz/verify')
})

test('localized BotFather menus expose only the core navigation and controls', () => {
  for (const locale of ['en', 'zh'] as const) {
    const commands = commandMenu(locale)
    for (const { description } of commands) assertNoDashPunctuation(description)
    assert.deepEqual(commands.map(({ command }) => command), [
      'start', 'menu', 'help', 'language', 'account', 'usage', 'privacy', 'authorize', 'cancel',
    ])
    assert.ok(commands.every(({ description }) => description.length <= 80))
  }
})
