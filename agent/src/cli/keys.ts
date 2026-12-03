import { constants } from 'node:fs';
import { open, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { ENV_PATH, readSecret, ROOT } from '../config.ts';
import { walletPath, writeJson } from '../state.ts';

export const ADMIN_FIELD = 'ALTANA_ADMIN_PRIVATE_KEY';
export const SESSION_FIELD = 'AGENT_SESSION_PRIVATE_KEY';

export function privateKey(value: string | undefined, field: string): `0x${string}` {
  if (!value || !/^0x[\da-f]{64}$/i.test(value)) throw new Error(`Set ${field} in .env.`);
  return value as `0x${string}`;
}

/// Loads one signing key. Revoke and direct transactions ask for the admin field only.
export function signingKey(field: typeof ADMIN_FIELD | typeof SESSION_FIELD) {
  return privateKey(readSecret(field), field);
}

export async function newKeys() {
  const handle = await open(ENV_PATH, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  });
  let source: string;
  try {
    source = handle ? await handle.readFile('utf8') : await readFile(new URL('.env.example', ROOT), 'utf8');
  } finally {
    await handle?.close();
  }
  const original = parseEnv(source);
  const keys = new Map([ADMIN_FIELD, SESSION_FIELD].map(field => [
    field, original[field] ? privateKey(original[field], field) : generatePrivateKey(),
  ]));
  const admin = privateKeyToAccount(keys.get(ADMIN_FIELD)!).address;
  const session = privateKeyToAccount(keys.get(SESSION_FIELD)!).address;
  if (admin === session) throw new Error('Admin and session keys must be different.');
  for (const [field, key] of keys) {
    if (original[field]) continue;
    const line = new RegExp(`^\\s*(?:export\\s+)?${field}\\s*=.*$`, 'm');
    source = line.test(source) ? source.replace(line, `${field}=${key}`) : `${source.trimEnd()}\n${field}=${key}\n`;
  }
  if (!handle) {
    await writeFile(ENV_PATH, source, { mode: 0o600, flag: 'wx' });
  } else {
    const destination = await open(ENV_PATH, constants.O_WRONLY | constants.O_NOFOLLOW);
    try {
      await destination.chmod(0o600);
      if (!original[ADMIN_FIELD] || !original[SESSION_FIELD]) {
        await destination.writeFile(source, 'utf8');
        await destination.truncate(Buffer.byteLength(source));
        await destination.sync();
      }
    } finally {
      await destination.close();
    }
  }
  await writeJson(walletPath, { wallet: admin, sessionAddress: session });
  console.log(`Admin ${admin}\nSession ${session}\nAltana wallet ${admin}`);
}
