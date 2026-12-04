import { AltanaError } from '@altananetwork/sdk';
import { describe, expect, it } from 'vitest';
import { expectedQuoteRejection, permissionRefusal, pinErrorName, refusalStatus } from '../src/errors.ts';

const altana = (code: 'call_not_permitted' | 'spend_limit_exceeded' | 'session_expired' | 'relay_unreachable', message = 'Try again.') =>
  new AltanaError({ code, statement: message, action: 'Review the session.', relayMessage: message });

describe('relay error classification', () => {
  it('reads permission codes before the message text', () => {
    const error = altana('call_not_permitted', 'The relay could not price this.');
    expect(permissionRefusal(error)).toBe(true);
    expect(expectedQuoteRejection(error)).toBe(true);
    expect(permissionRefusal({ cause: { code: 'spend_limit_exceeded', message: 'no phrase' } })).toBe(true);
  });

  it('reads pin selectors and names from structured fields and causes', () => {
    expect(pinErrorName({ name: 'ProxyCodehashMismatch', message: 'execution reverted' })).toBe('ProxyCodehashMismatch');
    expect(pinErrorName({ message: 'execution reverted', cause: { data: '0x8c8e763b' + 'ab'.repeat(32) } })).toBe('ProxyCodehashMismatch');
    expect(pinErrorName(new Error('Pin check failed: NoPin'))).toBe('NoPin');
    expect(pinErrorName(new Error(`unrelated ${'0x8c8e763b' + 'ab'.repeat(28)} hash`))).toBeUndefined();
    expect(pinErrorName(new Error('selector 0x8c8e763b'))).toBe('ProxyCodehashMismatch');
  });

  it('reads a refusal status from the error before falling back to the relay sentence', () => {
    expect(refusalStatus({ statusCode: 409, message: 'no phrase' })).toBe(409);
    expect(refusalStatus({ statusCode: 500, message: 'FAILED (status code 409) with no receipt on any chain' })).toBeUndefined();
    expect(refusalStatus(new Error('The relay reported this transaction FAILED (status code 422) with no receipt on any chain'))).toBe(422);
    expect(refusalStatus(new Error('FAILED (status code 500) with no receipt on any chain'))).toBeUndefined();
    expect(refusalStatus({ cause: { status: '404' } })).toBe(404);
  });

  it('keeps the message fallback for key, permission and pin refusals only', () => {
    expect(expectedQuoteRejection(new Error('key hash 0xabc is unknown'))).toBe(true);
    expect(expectedQuoteRejection(new Error('Key hash [redacted] is unknown. Try again; the debug log has the whole failure.'))).toBe(true);
    expect(expectedQuoteRejection({ reason: 'PinCheck reverted with ProxyCodehashMismatch. Try again.' })).toBe(true);
    expect(expectedQuoteRejection({ message: 'An error occurred while executing calls.', cause: { data: '0x8c8e763b' } })).toBe(true);
    expect(expectedQuoteRejection(altana('session_expired', 'The key is no longer current.'))).toBe(true);
    expect(expectedQuoteRejection({ relayMessage: 'not permitted for this session' })).toBe(true);
    expect(expectedQuoteRejection(new Error('socket hang up'))).toBe(false);
    expect(expectedQuoteRejection(new Error('Simulation reverted'))).toBe(false);
    expect(expectedQuoteRejection(new Error('execution reverted: ERC20: transfer amount exceeds balance'))).toBe(false);
    expect(expectedQuoteRejection({ relayMessage: 'Simulation failed: out of gas' })).toBe(false);
    expect(expectedQuoteRejection(new Error('caller is not authorized to upgrade'))).toBe(false);
    expect(expectedQuoteRejection(altana('relay_unreachable', 'The network dropped the request.'))).toBe(false);
  });
});
