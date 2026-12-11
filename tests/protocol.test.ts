import { describe, expect, it } from 'vitest';
import { isRpcRequestEnvelope } from '../src/shared/protocol';

describe('protocol guards', () => {
  it('accepts valid RPC request envelopes and rejects malformed payloads', () => {
    expect(isRpcRequestEnvelope({ id: '1', request: { type: 'listRepos' } })).toBe(true);
    expect(isRpcRequestEnvelope({ id: 123, request: { type: 'listRepos' } })).toBe(false);
    expect(isRpcRequestEnvelope({ id: '1', request: {} })).toBe(false);
    expect(isRpcRequestEnvelope(null)).toBe(false);
  });
});
