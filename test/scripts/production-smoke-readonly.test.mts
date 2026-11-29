import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { selectConsoleEntry } from '../../scripts/production-smoke-readonly.mjs';

const fixture = (name: string) => readFile(new URL(`../fixtures/production-smoke/${name}`, import.meta.url), 'utf8');

test('selects the built module entry instead of an earlier non-module script', async () => {
  assert.equal(selectConsoleEntry(await fixture('console-index.html')), '/assets/index-DhRfWX1A.js');
});

test('does not treat a non-module script as the console entry', async () => {
  assert.equal(selectConsoleEntry(await fixture('no-module-script.html')), undefined);
});

test('skips a module script that has no src attribute', () => {
  assert.equal(selectConsoleEntry('<script type="module">main()</script>'), undefined);
});
