import { altanaErrorOf, type AltanaErrorCode } from '@altananetwork/sdk';

/// PinCheck custom-error selectors. The relay often returns them as hex inside revert data.
export const PIN_ERRORS: Record<string, string> = {
  '0x8c8e763b': 'ProxyCodehashMismatch',
  '0x12b09d77': 'NoPin',
  '0x2458f139': 'GetterFailed',
  '0x760025c7': 'ImplMismatch',
  '0x895275c9': 'AdminMismatch',
  '0x49b47fc1': 'ImplCodehashMismatch',
};

const PIN_NAMES = new Set(Object.values(PIN_ERRORS));
const PERMISSION_CODES = new Set<AltanaErrorCode>(['call_not_permitted', 'spend_limit_exceeded']);
const QUOTE_CODES = new Set<AltanaErrorCode>(['call_not_permitted', 'spend_limit_exceeded', 'session_expired']);

/// Key and permission phrases the relay uses when a quote never becomes a transaction.
/// A bare revert or simulation failure is not listed: it can be an empty balance, gas or an RPC fault.
/// Reverts count only when they carry a PinCheck error, which `pinErrorName` reads first.
const QUOTE_REJECTION = /\bkeynot(?:found|valid|registered)\b|\bkeydoesnotexist\b|\binvalid (?:session )?key\b|\bkey hash \S+ is unknown\b|\bnot found in the account\b|\bnot permitted for this session\b/i;

type ErrorNode = {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  status?: unknown;
  statusCode?: unknown;
  selector?: unknown;
  data?: unknown;
  raw?: unknown;
  reason?: unknown;
  details?: unknown;
  shortMessage?: unknown;
  relayMessage?: unknown;
  statement?: unknown;
  detail?: unknown;
  metaMessages?: unknown;
  cause?: unknown;
  errors?: unknown;
};

function nodes(error: unknown): ErrorNode[] {
  const out: ErrorNode[] = [];
  const seen = new Set<unknown>();
  const visit = (current: unknown) => {
    if (!current || typeof current !== 'object' || seen.has(current)) return;
    seen.add(current);
    const node = current as ErrorNode;
    out.push(node);
    if (Array.isArray(node.errors)) for (const child of node.errors) visit(child);
    if (Array.isArray(node.metaMessages)) {
      for (const child of node.metaMessages) {
        if (child && typeof child === 'object') visit(child);
      }
    }
    visit(node.cause);
  };
  visit(error);
  return out;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function collectText(error: unknown) {
  const parts: string[] = [];
  for (const node of nodes(error)) {
    for (const value of [node.message, node.shortMessage, node.details, node.reason, node.relayMessage, node.statement, node.detail, node.data, node.raw, node.selector]) {
      const text = textOf(value);
      if (text) parts.push(text);
    }
    if (Array.isArray(node.metaMessages)) {
      for (const line of node.metaMessages) {
        const text = textOf(line);
        if (text) parts.push(text);
      }
    }
  }
  if (!parts.length && error instanceof Error) parts.push(error.message);
  return parts.join(' ');
}

function normalize(value: string) {
  return value.toLowerCase().replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+/g, ' ');
}

function namedPin(value: unknown) {
  return typeof value === 'string' && PIN_NAMES.has(value) ? value : undefined;
}

/// A selector is only a pin error when it is the whole token or the head of revert data, not a slice of a longer hash.
function selectorFrom(value: unknown) {
  const text = textOf(value)?.toLowerCase();
  if (!text) return undefined;
  if (PIN_ERRORS[text]) return text;
  const data = text.match(/^0x[0-9a-f]{8}(?:[0-9a-f]{2})*$/);
  if (data && PIN_ERRORS[data[0].slice(0, 10)]) return data[0].slice(0, 10);
  const token = text.match(/(?:^|[^0-9a-f])0x[0-9a-f]{8}(?![0-9a-f])/);
  const selector = token?.[0].match(/0x[0-9a-f]{8}/)?.[0];
  return selector && PIN_ERRORS[selector] ? selector : undefined;
}

function statusOf(value: unknown) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^[1-5]\d\d$/.test(value)) return Number(value);
  return undefined;
}

/// Pin mismatch name, preferring error names, codes, revert data, and causes over free text.
export function pinErrorName(error: unknown) {
  for (const node of nodes(error)) {
    const named = namedPin(node.name) ?? namedPin(node.code) ?? namedPin(node.selector) ?? namedPin(node.reason);
    if (named) return named;
    for (const value of [node.selector, node.data, node.raw, node.reason, node.shortMessage, node.details]) {
      const selector = selectorFrom(value);
      if (selector) return PIN_ERRORS[selector];
      const label = namedPin(value);
      if (label) return label;
    }
  }
  const text = collectText(error);
  for (const name of PIN_NAMES) {
    if (new RegExp(`\\b${name}\\b`).test(text)) return name;
  }
  const selector = selectorFrom(normalize(text));
  return selector ? PIN_ERRORS[selector] : undefined;
}

/// Session permission refusal, from an Altana code on the error or its cause.
export function permissionRefusal(error: unknown) {
  const altana = altanaErrorOf(error);
  if (altana && PERMISSION_CODES.has(altana.code)) return true;
  return nodes(error).some(node => typeof node.code === 'string' && PERMISSION_CODES.has(node.code as AltanaErrorCode));
}

/// HTTP-style refusal before inclusion. Structured status fields win over the relay sentence.
export function refusalStatus(error: unknown) {
  for (const node of nodes(error)) {
    const code = statusOf(node.statusCode) ?? statusOf(node.status);
    if (code !== undefined && code >= 300 && code < 500) return code;
    if (code !== undefined && code >= 500 && code < 600) return undefined;
  }
  const match = normalize(collectText(error)).match(/failed \(status code ([34]\d\d)\) with no receipt on any chain/);
  return match ? Number(match[1]) : undefined;
}

/// A quote the demo can record as blocked: pin, permission, expired session, or a simulator/key refusal.
export function expectedQuoteRejection(error: unknown) {
  if (permissionRefusal(error) || pinErrorName(error)) return true;
  const altana = altanaErrorOf(error);
  if (altana && QUOTE_CODES.has(altana.code)) return true;
  for (const node of nodes(error)) {
    if (typeof node.code === 'string' && QUOTE_CODES.has(node.code as AltanaErrorCode)) return true;
    for (const value of [node.relayMessage, node.detail, node.statement, node.reason, node.data]) {
      const text = textOf(value);
      if (text && QUOTE_REJECTION.test(normalize(text))) return true;
    }
  }
  return QUOTE_REJECTION.test(normalize(collectText(error)));
}
