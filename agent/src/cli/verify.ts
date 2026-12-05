/// `npm run verify` — keyless, read-only verification for judges.
/// Reads only public Celo mainnet state. It never loads .env, never reads a private key, and never signs or sends.
/// Options: --rpc <url> (tried first; CELO_RPC_URL also works), --json <path> (write the report, e.g. docs/verify-report.json).
import { writeFile } from 'node:fs/promises';
import { DEFAULT_RPCS, verifyAll } from '../verify/checks.ts';

const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const first = option('--rpc') ?? process.env.CELO_RPC_URL;
const urls = first ? [first, ...DEFAULT_RPCS.filter(url => url !== first)] : DEFAULT_RPCS;

const report = await verifyAll(urls);
let group = '';
for (const check of report.checks) {
  if (check.group !== group) {
    group = check.group;
    console.log(`\n${group}${check.link && group.includes('…') ? `\n  ${check.link}` : ''}`);
  }
  console.log(`  ${check.pass ? 'PASS' : 'FAIL'}  ${check.name} — ${check.detail}`);
}
const failed = report.checks.filter(check => !check.pass);
console.log(`\n${report.checks.length - failed.length}/${report.checks.length} checks passed at ${report.checkedAt} (no keys used; RPCs tried in order: ${urls.join(', ')})`);
const jsonPath = option('--json');
if (jsonPath) {
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Wrote ${jsonPath}`);
}
if (failed.length) process.exit(1);
