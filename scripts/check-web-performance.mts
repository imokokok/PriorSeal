import { readFile, readdir, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = new URL('../web/dist/', import.meta.url);
const assets = new URL('assets/', root);
const files = await readdir(assets);

type BudgetKind = 'raw' | 'gzip';
type BudgetLimits = Partial<Record<BudgetKind, number>>;

async function measurement(pattern: RegExp, label: string, limits: BudgetLimits) {
  const matches = files.filter((file) => pattern.test(file));
  if (matches.length !== 1) throw new Error(`${label}: expected one matching asset, found ${matches.length}`);
  const file = matches[0];
  const body = await readFile(new URL(`assets/${file}`, root));
  const values = { raw: body.length, gzip: gzipSync(body, { level: 9 }).length };
  const failures = (Object.entries(limits) as [BudgetKind, number][]).filter(([kind, limit]) => values[kind] > limit);
  return { label, file, ...values, failures };
}

const checks = await Promise.all([
  // The agent-facing public site uses a larger shared entry; keep the cap close to the measured build.
  measurement(/^index-.*\.js$/, 'public application entry', { raw: 475_000, gzip: 145_000 }),
  measurement(/^VerifyPage-.*\.js$/, 'offline receipt verifier route', { raw: 32_000, gzip: 10_000 }),
  measurement(/^index-.*\.css$/, 'entry CSS', { raw: 78_000, gzip: 16_000 }),
  measurement(/^KeysPage-.*\.css$/, 'agent key registry CSS', { raw: 4_800, gzip: 1_500 }),
  measurement(/^SdkPage-.*\.css$/, 'SDK guide CSS', { raw: 4_500, gzip: 1_500 }),
  measurement(/^ApiReferencePage-.*\.css$/, 'API reference CSS', { raw: 4_500, gzip: 1_500 }),
  measurement(/^DeveloperHubPage-.*\.css$/, 'agent developer guide CSS', { raw: 2_000, gzip: 800 }),
  measurement(/^CapabilitiesPage-.*\.css$/, 'capability guide CSS', { raw: 5_400, gzip: 1_600 }),
  measurement(/^solutions-page-.*\.css$/, 'solutions page CSS', { raw: 8_400, gzip: 2_200 }),
  measurement(/^McpPage-.*\.css$/, 'MCP integration CSS', { raw: 10_500, gzip: 2_800 }),
  measurement(/^PrivacyPage-.*\.css$/, 'privacy page CSS', { raw: 5_200, gzip: 1_700 }),
  measurement(/^OutcomePages-.*\.css$/, 'public not-found CSS', { raw: 2_000, gzip: 900 }),
  measurement(/^VerifyPage-.*\.css$/, 'receipt verifier CSS', { raw: 9_500, gzip: 2_500 }),
]);

const initial = checks.filter(({ label }) => ['public application entry', 'entry CSS'].includes(label));
const fontFiles = files.filter((file) => file.endsWith('.woff2'));
const fontBytes = (await Promise.all(fontFiles.map((file) => stat(new URL(`assets/${file}`, root))))).reduce((total, item) => total + item.size, 0);
const mobileInitialBytes = initial.reduce((total, item) => total + item.gzip, 0) + fontBytes;

const failures = checks.flatMap((check) => check.failures.map(([kind, limit]) => `${check.label} ${kind} is ${check[kind]} bytes (budget ${limit})`));
if (mobileInitialBytes > 430_000) failures.push(`estimated mobile initial transfer is ${mobileInitialBytes} bytes (budget 430000)`);

for (const check of checks) console.log(`${check.label.padEnd(20)} ${basename(check.file).padEnd(36)} raw ${String(check.raw).padStart(7)}  gzip ${String(check.gzip).padStart(7)}`);
console.log(`${'mobile initial'.padEnd(20)} ${'estimated transfer'.padEnd(36)}      ${String(mobileInitialBytes).padStart(7)}`);
if (failures.length) throw new Error(`Web performance budget exceeded:\n- ${failures.join('\n- ')}`);
