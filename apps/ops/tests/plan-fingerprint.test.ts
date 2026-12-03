// lib/plan-fingerprint.ts: a plan's fingerprint ignores order and changes with any id that decides what happens.
import { describe, expect, it } from 'vitest';
import { rebalanceFingerprint, teamsFingerprint } from '@/lib/plan-fingerprint';

const a = { slotId: 's1', from: 'u1', to: 'u2' };
const b = { slotId: 's2', from: 'u3', to: 'u4' };

describe('rebalanceFingerprint', () => {
  it('is a SHA-256 hex string, the same for the same moves in any order', () => {
    expect(rebalanceFingerprint([a, b])).toMatch(/^[0-9a-f]{64}$/);
    expect(rebalanceFingerprint([a, b])).toBe(rebalanceFingerprint([b, a]));
  });
  it('ignores names and times (only the ids count)', () => {
    expect(rebalanceFingerprint([{ ...a, fromName: 'Ana', startsAt: 'x' } as typeof a])).toBe(rebalanceFingerprint([a]));
  });
  it('changes with any changed id, a move added or a move dropped', () => {
    const base = rebalanceFingerprint([a, b]);
    expect(rebalanceFingerprint([{ ...a, slotId: 's9' }, b])).not.toBe(base);
    expect(rebalanceFingerprint([{ ...a, from: 'u9' }, b])).not.toBe(base);
    expect(rebalanceFingerprint([{ ...a, to: 'u9' }, b])).not.toBe(base);
    expect(rebalanceFingerprint([a])).not.toBe(base);
    expect(rebalanceFingerprint([a, b, { slotId: 's3', from: 'u1', to: 'u4' }])).not.toBe(base);
    expect(rebalanceFingerprint([])).not.toBe(base);
  });
  it('does not mix up who moves off and who moves on', () => {
    expect(rebalanceFingerprint([{ slotId: 's1', from: 'u2', to: 'u1' }])).not.toBe(rebalanceFingerprint([a]));
  });
});

describe('teamsFingerprint', () => {
  it('is the same for the same interviews in any order', () => {
    expect(teamsFingerprint(['s1', 's2'])).toBe(teamsFingerprint(['s2', 's1']));
  });
  it('changes when an interview is added, dropped or swapped', () => {
    const base = teamsFingerprint(['s1', 's2']);
    expect(teamsFingerprint(['s1'])).not.toBe(base);
    expect(teamsFingerprint(['s1', 's2', 's3'])).not.toBe(base);
    expect(teamsFingerprint(['s1', 's3'])).not.toBe(base);
    expect(teamsFingerprint([])).not.toBe(base);
  });
  it('a Teams plan never matches a rebalance plan', () => {
    expect(teamsFingerprint([])).not.toBe(rebalanceFingerprint([]));
  });
});
