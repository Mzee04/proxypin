import { spawnSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const check = spawnSync(process.execPath, ['--check', 'web/status.js'], { cwd: root, stdio: 'inherit' });
if (check.status !== 0) process.exit(check.status ?? 1);

const dest = new URL('../dist/web/', import.meta.url);
await mkdir(dest, { recursive: true });
for (const file of ['index.html', 'status.js', 'style.css', 'favicon.svg']) {
  await copyFile(new URL(`../web/${file}`, import.meta.url), new URL(file, dest));
}
console.log('Built web assets in dist/web');
