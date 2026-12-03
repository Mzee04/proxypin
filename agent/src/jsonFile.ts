import { open, readFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { json } from './report.ts';

export async function readJson<T>(path: URL): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/// Writes JSON atomically and flushes it before the rename so a crash cannot leave a partial record.
export async function writeJson(path: URL, value: unknown) {
  const temporary = new URL(`.${randomUUID()}.tmp`, path);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(json(value) + '\n', 'utf8');
    await handle.sync();
  } catch (error) {
    await handle.close();
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}
