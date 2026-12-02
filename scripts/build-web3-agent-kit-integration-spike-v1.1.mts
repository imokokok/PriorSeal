import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('..', import.meta.url))
const check = process.argv[2] === '--check'
if (!check && process.argv.length !== 2) throw new Error('Usage: node scripts/build-web3-agent-kit-integration-spike-v1.1.mjs [--check]')
const bundle = join(root, 'examples/web3-agent-kit-integration-spike-v1.1')
const verifierPath = join(bundle, 'verify.mjs')
const frozenVerifierSha256 = '32d5f0374782979f1c97497e3f3605aceaaf9a288a566fb7b28b91a5abd2c195'
const frozenManifestSha256 = '41985e31eeb18fd6ba297f612ba18e1b9ea0ac84ec559128c9e2edbaf6d9b8a8'
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')

execFileSync(process.execPath, [join(root, 'scripts/build-core.mjs'), '--check'], { stdio: 'inherit' })

const built = check ? null : await build({
  entryPoints: [join(bundle, 'verify.source.mjs')],
  outfile: verifierPath,
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['node:*'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  legalComments: 'inline',
})
const output = built?.outputFiles?.find((file) => file.path === verifierPath)
if (!check && !output) throw new Error('Standalone verifier was not produced')
// A published portable verifier is immutable. Check its pinned bytes rather
// than rebuilding it against a later version of the live core protocol.
const verifier = check ? await readFile(verifierPath, 'utf8') : output!.text.replace(/[ \t]+$/gm, '')
if (sha256(verifier) !== frozenVerifierSha256) throw new Error('Frozen v1.1 verifier changed; publish a new version instead')

const files: Record<string, string> = {}
for (const relative of [
  'fixture/baseline.json',
  'fixture/cases.json',
  'fixture/trust-roots.json',
  'verify.mjs',
]) {
  const bytes = relative === 'verify.mjs' ? Buffer.from(verifier) : await readFile(join(bundle, relative))
  files[relative] = sha256(bytes)
}
const manifest = `${JSON.stringify({
  schema: 'wak-insight-priorseal.fixture-manifest.v1',
  version: 'v1.1',
  reportContractVersion: 'v1',
  files,
}, null, 2)}\n`
if (sha256(manifest) !== frozenManifestSha256) throw new Error('Frozen v1.1 manifest changed; publish a new version instead')
if (check) {
  if (await readFile(join(bundle, 'fixture/manifest.json'), 'utf8') !== manifest) throw new Error('Frozen v1.1 manifest is stale')
} else {
  await writeFile(verifierPath, verifier)
  await writeFile(join(bundle, 'fixture/manifest.json'), manifest)
}
process.stdout.write(`${JSON.stringify({ status: check ? 'CHECKED' : 'BUILT', version: 'v1.1', files: Object.keys(files).length })}\n`)
