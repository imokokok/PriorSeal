import assert from 'node:assert/strict'
import test from 'node:test'
import { commandOf } from '../src/command-parser.ts'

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
