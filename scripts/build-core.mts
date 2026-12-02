import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import ts from 'typescript';

const check = process.argv[2] === '--check';
const testsOnly = process.argv[2] === '--tests-only';
const testsWithOperations = process.argv[2] === '--tests-with-operations';
const generatorsOnly = process.argv[2] === '--generators-only';
const toolsOnly = process.argv[2] === '--tools-only';
const operationsOnly = process.argv[2] === '--operations-only';
if (process.argv.length > 3 || (process.argv.length === 3 && !check && !testsOnly && !testsWithOperations && !generatorsOnly && !toolsOnly && !operationsOnly)) {
  throw new Error('Usage: node scripts/build-core.mjs [--check|--tests-only|--tests-with-operations|--generators-only|--tools-only|--operations-only]');
}

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const sourceRoot = join(projectRoot, 'src');
// These published fixture runtimes are content-addressed evidence. Keep their
// original bytes pinned while compiling the TypeScript sources to separate
// .reference.mjs entry points for maintained examples and tests.
const frozenExamples = new Map<string, string>([
  ['examples/boundaryattest-paired-v0.2/jcs.reference.mts', '4760729fce5f5d7ddabb6b5e1f2c6818abe4e9fa5b48cfcecc18fa57433262cd'],
  ['examples/boundaryattest-paired-v0.2/verify.reference.mts', '2325c0e4e50f2ab91431d095b817d4a68fd6022a9a0a1a19609a00f93d1b67f4'],
  ['examples/insight-boundaryattest-three-object-v0.2/verify.reference.mts', '910c319837899d8646cd339c3f529e424568b518fad75af3863b55f8b5cf16aa'],
  ['examples/thoughtproof-sentinel-paired-v1/verify.reference.mts', '074ff61b3127da51eb59c67fdb6bf0d02730ffcdc4eef4d4ad9864f192334c12'],
  ['examples/thoughtproof-sentinel-paired-v2/verify.reference.mts', '749921c3436a498cf931071ff650d19e8f08470206ebf7a156fbc3a400693e20'],
  ['examples/thoughtproof-sentinel-paired-v2-final/verify.reference.mts', '57265552ea729bea37d5c6ce2c979e2455316c2dcb5e947620a80e504c7574bb'],
  ['examples/web3-agent-kit-base-swap-v1/verify.reference.mts', '906113559b1f471dc499f205ad6c3c42351114b45e980effac48ba19a6f8e408'],
  ['examples/web3-agent-kit-integration-spike-v1/verify.source.reference.mts', '2edf745d403fe89ed24b03e8a18589400c60b97509ff33d63b3ac3c4df1d4cf9'],
]);
const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
const onDemandGeneratorSources = [
  'scripts/generate-insight-boundaryattest-three-object-vectors.mts',
  'scripts/generate-thoughtproof-sentinel-m2-final-pairs.mts',
  'scripts/generate-thoughtproof-sentinel-m2-vectors.mts',
  'scripts/generate-thoughtproof-sentinel-paired-vectors.mts',
  'examples/monad-agent-safety-gate-v1/generate.mts',
  'scripts/generate-web3-agent-kit-base-swap-v2-vectors.mts',
  'scripts/generate-web3-agent-kit-base-swap-vectors.mts',
  'scripts/web3-agent-kit-base-swap-generator.mts',
  'scripts/prepare-wak-p1-run-sheet.mts',
].map((path) => join(projectRoot, path));
const onDemandToolSources = [
  'scripts/check-web-performance.mts',
  'scripts/check-sati-agent.mts',
  'scripts/compile-contracts.mts',
  'scripts/deploy-worker.mts',
  'scripts/preview-web.mts',
  'scripts/verify-rwa-execution-profiles.mts',
  'scripts/verify-wak-base-sepolia-router.mts',
  'scripts/verify-wak-frozen-multicall-sheet.mts',
  'scripts/verify-wak-frozen-multicall-sheet-v4.mts',
  'scripts/verify-interai-d8-03-identity-preflight.mts',
].map((path) => join(projectRoot, path));
const onDemandOperationSources = [
  'scripts/verify-merged-pr-checks.mts',
  'scripts/auto-rollback-cloudflare.mts',
  'scripts/erc4337-pilot-doctor.mts',
  'scripts/erc4337-eip7702-doctor.mts',
  'scripts/monad-agent-safety-gate-live-run.mts',
  'scripts/monad-priorseal-ping.mts',
  'scripts/prepare-transparency-anchor.mts',
  'scripts/record-x402-refund.mts',
  'scripts/record-transparency-anchor.mts',
  'scripts/production-readiness.mts',
  'scripts/production-smoke-readonly.mts',
  'scripts/production-smoke.mts',
  'scripts/summarize-health-diagnostic.mts',
  'scripts/agent-retail-readiness.mts',
  'scripts/mcp-compatibility-proof.mts',
  'scripts/rotation-impact.mts',
  'scripts/x402-bazaar-discovery-check.mts',
  'scripts/x402-production-readiness.mts',
  'scripts/x402-evidence-pack.mts',
  'scripts/x402-staging-bundle-rehearsal.mts',
  'scripts/x402-staging-credit-pack-meter-secret.mts',
  'scripts/x402-staging-credit-pack-rehearsal.mts',
  'scripts/x402-staging-receipt-fixture.mts',
  'scripts/x402-staging-paid-rehearsal.mts',
  'scripts/x402-staging-target-readiness-rehearsal.mts',
  'scripts/x402-staging-readiness.mts',
].map((path) => join(projectRoot, path));
const onDemandPaths = new Set([...onDemandGeneratorSources, ...onDemandToolSources, ...onDemandOperationSources]);
// Ignored script outputs are optional until generated. Once present, verify
// that source edits have not left a stale executable in the workspace.
const existingOnDemandSources = [...onDemandPaths].filter((path) => existsSync(path.replace(/\.mts$/, '.mjs')));

function findSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return ['node_modules', 'dist', '.git'].includes(entry.name) ? [] : findSources(path);
    }
    return entry.isFile() && entry.name.endsWith('.mts') && !entry.name.endsWith('.d.mts') ? [path] : [];
  });
}

const testSources = () => findSources(join(projectRoot, 'test'));
const sources = testsOnly ? testSources() : testsWithOperations ? [...testSources(), ...onDemandOperationSources].sort() : generatorsOnly ? onDemandGeneratorSources : toolsOnly ? onDemandToolSources : operationsOnly ? onDemandOperationSources : [
  ...findSources(sourceRoot),
  ...findSources(join(projectRoot, 'scripts')).filter((path) => !onDemandPaths.has(path)),
  ...findSources(join(projectRoot, 'sdk', 'scripts')),
  ...findSources(join(projectRoot, 'examples')),
  ...(check ? existingOnDemandSources : []),
].sort();
if (sources.length === 0) throw new Error('No TypeScript runtime sources found');
for (const source of testsOnly || testsWithOperations || generatorsOnly || toolsOnly || operationsOnly ? [] : frozenExamples.keys()) {
  if (!existsSync(join(projectRoot, source))) throw new Error(`Frozen TypeScript reference is missing: ${source}`);
}

function runtimePath(sourcePath: string): string {
  // Keep the SDK's existing rfc3161.mjs import and generated declaration file.
  // A same-name .mts would be pulled into the SDK's separate TypeScript rootDir.
  if (sourcePath === join(sourceRoot, 'domain', 'rfc3161-source.mts')) return join(sourceRoot, 'domain', 'rfc3161.mjs');
  return sourcePath.replace(/\.mts$/, '.mjs');
}

const timestampSourcePath = join(sourceRoot, 'domain', 'rfc3161-source.mts');
const timestampDeclarationPath = join(sourceRoot, 'domain', 'rfc3161.d.mts');
if (!testsOnly && !testsWithOperations && !generatorsOnly && !toolsOnly && !operationsOnly) {
  const declaration = ts.transpileDeclaration(readFileSync(timestampSourcePath, 'utf8'), {
    fileName: timestampSourcePath,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext },
  });
  if (declaration.diagnostics?.length) {
    throw new Error(declaration.diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')).join('\n'));
  }
  const declarationOutput = `// Generated from rfc3161-source.mts by npm run core:build. Do not edit directly.\n${declaration.outputText}`;
  if (check) {
    if (!existsSync(timestampDeclarationPath) || readFileSync(timestampDeclarationPath, 'utf8') !== declarationOutput) {
      console.error('src/domain/rfc3161.d.mts is missing or stale; run npm run core:build');
      process.exitCode = 1;
    }
  } else {
    writeFileSync(timestampDeclarationPath, declarationOutput);
  }
}

// esbuild removes types without validating them. Check every maintained source
// project before emitting executable JavaScript, including on test-only builds.
if (!check) {
  const compiler = join(projectRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  for (const project of ['tsconfig.core.json', 'sdk/tsconfig.json', 'tsconfig.maintenance.json']) {
    execFileSync(process.execPath, [compiler, '-p', project, '--noEmit', '--pretty', 'false'], {
      cwd: projectRoot,
      stdio: 'inherit',
    });
  }
}

for (const sourcePath of sources) {
  const outputPath = runtimePath(sourcePath);
  const outputLabel = relative(projectRoot, outputPath).split(sep).join('/');
  const sourceLabel = relative(projectRoot, sourcePath).split(sep).join('/');
  const frozen = frozenExamples.get(sourceLabel);
  if (sourcePath.endsWith('.reference.mts') && !frozen) throw new Error(`Unregistered frozen TypeScript reference: ${sourceLabel}`);
  if (frozen) {
    const historicalRuntimePath = sourcePath.replace(/\.reference\.mts$/, '.mjs');
    if (!existsSync(historicalRuntimePath) || sha256(historicalRuntimePath) !== frozen) {
      console.error(`${sourceLabel}: historical runtime changed; publish a new fixture version`);
      process.exitCode = 1;
    }
  }
  const name = sourcePath.slice(sourcePath.lastIndexOf(sep) + 1, -4);
  const source = readFileSync(sourcePath, 'utf8');
  const compiled = transformSync(source, { loader: 'ts', format: 'esm', target: 'es2022' }).code;
  const command = sourcePath.startsWith(join(projectRoot, 'test') + sep) ? 'core:build:tests'
    : onDemandGeneratorSources.includes(sourcePath) ? 'core:build:generators'
    : onDemandToolSources.includes(sourcePath) ? 'core:build:tools'
    : onDemandOperationSources.includes(sourcePath) ? 'core:build:operations'
    : 'core:build';
  const notice = `// Generated from ${name}.mts by npm run ${command}. Do not edit directly.\n`;
  const shebangEnd = compiled.startsWith('#!') ? compiled.indexOf('\n') + 1 : 0;
  const output = shebangEnd > 0
    ? `${compiled.slice(0, shebangEnd)}${notice}${compiled.slice(shebangEnd)}`
    : `${notice}${compiled}`;

  if (check) {
    if (!existsSync(outputPath) || readFileSync(outputPath, 'utf8') !== output) {
      console.error(`${outputLabel} is missing or stale; run npm run core:build`);
      process.exitCode = 1;
    }
  } else {
    writeFileSync(outputPath, output);
  }
}

// Historical WAK READMEs invoke this Python filename. Its only job is to
// replace itself with the TypeScript-backed Node packager; keep it generated.
if (!testsOnly && !testsWithOperations && !generatorsOnly && !toolsOnly && !operationsOnly) {
  const compatibilityLauncherPath = join(projectRoot, 'scripts', 'package-web3-agent-kit-integration-spike-v1.py');
  const compatibilityLauncher = `#!/usr/bin/env python3
"""Compatibility launcher for the frozen WAK bundle documentation."""

import os
import sys
from pathlib import Path


SCRIPT = Path(__file__).with_suffix(".mjs")
os.execvp("node", ("node", str(SCRIPT), *sys.argv[1:]))
`;
  if (check) {
    if (!existsSync(compatibilityLauncherPath) || readFileSync(compatibilityLauncherPath, 'utf8') !== compatibilityLauncher) {
      console.error('scripts/package-web3-agent-kit-integration-spike-v1.py is missing or stale; run npm run core:build');
      process.exitCode = 1;
    }
  } else {
    writeFileSync(compatibilityLauncherPath, compatibilityLauncher);
  }
}

if (check) {
  const outputs = new Set(sources.map(runtimePath));
  function findRuntimeFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return findRuntimeFiles(path);
      return entry.isFile() && entry.name.endsWith('.mjs') ? [path] : [];
    });
  }
  for (const outputPath of findRuntimeFiles(sourceRoot)) {
    if (!outputs.has(outputPath)) {
      console.error(`src/${relative(sourceRoot, outputPath).split(sep).join('/')} has no TypeScript source`);
      process.exitCode = 1;
    }
  }
}
