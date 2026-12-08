import assert from 'node:assert/strict'
import test from 'node:test'
import { commandOf } from '../src/command-parser.ts'
import { privateBetaStartMessage } from '../src/start-access.ts'

test('/authorize parses its JSON payload as a bot command', () => {
  const args = '{"transaction":{"chainId":8453}}'
  assert.deepEqual(commandOf(`/authorize ${args}`), { command: 'authorize', args })
})

test('Telegram bot-suffixed commands are parsed case-insensitively', () => {
  assert.deepEqual(commandOf('/Authorize@PriorSealBot {"transaction":{}}'), {
    command: 'authorize',
    args: '{"transaction":{}}',
  })
})

test('unregistered commands do not enter bot command handling', () => {
  assert.equal(commandOf('/not-a-command'), null)
})

test('private beta /start denial text is localized and includes the chat ID', () => {
  assert.equal(privateBetaStartMessage('en', 222), 'This Telegram chat is not enabled for the private beta yet. Contact the bot owner and provide your chat ID: 222.')
  assert.equal(privateBetaStartMessage('zh', 222), '此 Telegram 聊天尚未获准使用本 Bot。请联系管理员开通，并提供你的 Chat ID：222。')
})
