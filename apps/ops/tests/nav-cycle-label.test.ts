import { describe, expect, it } from 'vitest';
import { cycleLabel, groupsWithCycle, GROUPS } from '@/lib/nav';
import { NAV_CYCLE_TERM } from '@/mock/nav';

// The sidebar's Cycle entry is named after the current cycle (B37), never a hard-coded term.
const cycleEntry = (term: string | null | undefined) => groupsWithCycle(term).flatMap((g) => g.items).find((i) => i.id === 'cycle');

describe('the Cycle entry label', () => {
  it('uses the current cycle\'s own name', () => {
    expect(cycleLabel('Spring 2027')).toBe('Spring 2027 cycle');
    expect(cycleEntry('Spring 2027')).toEqual({ id: 'cycle', label: 'Spring 2027 cycle', href: '/scholarships/cycle' });
  });
  it('falls back to plain "Cycle" with no cycle or a failed read', () => {
    expect(cycleEntry(null)?.label).toBe('Cycle');
    expect(cycleEntry(undefined)?.label).toBe('Cycle');
    expect(cycleEntry('  ')?.label).toBe('Cycle');
  });
  it('keeps the sample cycle\'s name in mock mode', () => {
    expect(cycleEntry(NAV_CYCLE_TERM)?.label).toBe('Fall 2026 cycle');
  });
  it('changes only the Cycle entry and leaves the shared list alone', () => {
    const before = JSON.stringify(GROUPS);
    const g = groupsWithCycle('Spring 2027');
    expect(g.map((x) => x.id)).toEqual(GROUPS.map((x) => x.id));
    expect(g.flatMap((x) => x.items).filter((i) => i.id !== 'cycle')).toEqual(GROUPS.flatMap((x) => x.items).filter((i) => i.id !== 'cycle'));
    expect(JSON.stringify(GROUPS)).toBe(before);
  });
});
