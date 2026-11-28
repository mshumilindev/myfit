import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM without types
import { checkRequest } from '../devflow/dashboard/server/guard.mjs';
// @ts-expect-error plain ESM without types
import { cleanOp } from '../devflow/dashboard/server/queue-push.mjs';

const base = {
  url: '/api/queue',
  remote: '127.0.0.1',
  headers: {
    host: '127.0.0.1:5174',
    origin: 'http://127.0.0.1:5174',
    'content-type': 'application/json',
  },
};

describe('queue write guard', () => {
  it('accepts a same-origin JSON POST to /api/queue only', () => {
    expect(checkRequest({ ...base, method: 'POST' }, 5174).ok).toBe(true);
    expect(checkRequest({ ...base, method: 'POST', url: '/api/snapshot' }, 5174).ok).toBe(false);
    expect(checkRequest({ ...base, method: 'DELETE' }, 5174).ok).toBe(false);
  });
  it('refuses foreign origin, missing origin and non-JSON', () => {
    const h = base.headers;
    expect(
      checkRequest({ ...base, method: 'POST', headers: { ...h, origin: 'http://evil.test' } }, 5174)
        .ok,
    ).toBe(false);
    const noOrigin = Object.fromEntries(Object.entries(h).filter(([k]) => k !== 'origin'));
    expect(checkRequest({ ...base, method: 'POST', headers: noOrigin }, 5174).ok).toBe(false);
    expect(
      checkRequest(
        { ...base, method: 'POST', headers: { ...h, 'content-type': 'text/plain' } },
        5174,
      ).ok,
    ).toBe(false);
  });
  it('still refuses a remote socket', () => {
    expect(checkRequest({ ...base, method: 'POST', remote: '10.0.0.2' }, 5174).ok).toBe(false);
  });
});

describe('cleanOp', () => {
  it('cleans and bounds an enqueue', () => {
    const op = cleanOp({
      op: 'enqueue',
      task: 'SPO-639',
      text: `  a\n b ${'x'.repeat(400)}`,
      stage: 'Design',
    });
    expect(op.text.length).toBe(300);
    expect(op.text.startsWith('a b ')).toBe(true);
    expect(op.stage).toBe('Design');
    expect(op.path).toBeUndefined();
  });
  it('rejects unknown ops, unsafe ids and empty text', () => {
    expect(cleanOp({ op: 'drop', task: 'T-1' })).toBeNull();
    expect(cleanOp({ op: 'enqueue', task: '../x', text: 'a' })).toBeNull();
    expect(cleanOp({ op: 'enqueue', task: 'T-1', text: '   ' })).toBeNull();
    expect(cleanOp({ op: 'cancel', task: 'T-1', item: 'a/b' })).toBeNull();
    expect(cleanOp({ op: 'move', task: 'T-1', item: 'Q.1' })).toBeNull();
    expect(cleanOp({ op: 'cancel', task: 'T-1', item: 'Q.1' })?.item).toBe('Q.1');
  });
});
