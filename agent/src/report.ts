const LONG_HEX = /(?:0x)?[\da-f]{64,}/gi;

export function redact(message: string) {
  return message.replace(LONG_HEX, '[redacted]');
}

export function safeError(error: unknown) {
  return redact(error instanceof Error ? error.message : 'Unknown error.');
}

export function json(value: unknown) {
  return JSON.stringify(value, (_key, entry: unknown) => typeof entry === 'bigint' ? entry.toString() : entry, 2);
}
