// Cycle settings against migration 20261203120100 (B37): the true application count (cycle_application_count, admin
// only) with a fallback to the submitted count while the function is missing, a failed count that stays a refusal, and
// the date-order checks the database now holds, in the page's own words.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CycleRow } from '@/lib/cycle-settings';
import { rowToForm, validateForm } from '@/lib/cycle-settings';
import { cycleApplicationCount, type CountClient } from '@/lib/cycle-settings-count';
import { CS_VIEW } from '@/mock/cycle-settings-view';

type Err = { code?: string; message?: string } | null;
const h = vi.hoisted(() => ({
  role: 'admin' as string,
  cycle: null as null | Record<string, unknown>,
  rpc: { data: 0 as unknown, error: null as Err },
  rpcCalls: [] as { fn: string; args: unknown }[],
  submitted: 0,
  write: null as null | { data: unknown; error: Err },
  updates: [] as unknown[],
}));

vi.mock('@btx/data', () => ({ hasSupabaseEnv: () => true }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase-server', () => ({
  sessionClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { app_metadata: { role: h.role } } } }) },
    rpc: async (fn: string, args: unknown) => (h.rpcCalls.push({ fn, args }), h.rpc),
    from: (table: string) => {
      let payload: unknown;
      const result = () => {
        if (payload !== undefined) {
          h.updates.push(payload);
          return h.write ?? { data: [{ ...h.cycle, ...(payload as object) }], error: null };
        }
        if (table === 'applications') return { count: h.submitted, error: null };
        if (table === 'bookings') return { count: 0, error: null };
        return { data: table === 'cycles' && h.cycle ? [h.cycle] : [], error: null };
      };
      const b = {
        select: () => b,
        update: (p: unknown) => ((payload = p), b),
        eq: () => b,
        neq: () => b,
        order: () => b,
        limit: () => b,
        maybeSingle: async () => ({ data: h.cycle, error: null }),
        then: (ok: (r: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, no),
      };
      return b;
    },
  }),
}));

const { saveCycleFields, unpublishCycleNow } = await import('@/lib/cycle-settings-actions');

const ID = '33333333-3333-4333-8333-333333333333';
const STAMP = '2026-11-10T13:00:00.000000+00:00';
const PUB = { ...CS_VIEW.cycle!, id: ID, updated_at: STAMP } as CycleRow & { updated_at: string };
const BEFORE_OPEN = Date.parse(PUB.opens_at!) - 60_000;

beforeEach(() => {
  h.role = 'admin';
  h.cycle = { ...PUB };
  h.rpc = { data: 0, error: null };
  h.rpcCalls = [];
  h.submitted = 0;
  h.write = null;
  h.updates = [];
  vi.restoreAllMocks();
});
afterEach(() => vi.useRealTimers());

// A stand-in client for the helper alone.
function client(rpc: { data: unknown; error: Err } | null, submitted: { count: number | null; error: Err }): CountClient & { calls: string[] } {
  const calls: string[] = [];
  const c: CountClient & { calls: string[] } = {
    calls,
    from: () => ({ select: () => ({ eq: async () => (calls.push('submitted'), submitted) }) }),
  };
  if (rpc) c.rpc = async (fn) => (calls.push(fn), rpc);
  return c;
}

describe('cycleApplicationCount', () => {
  it('gives an admin the true count (drafts too) from the function', async () => {
    const c = client({ data: 3, error: null }, { count: 1, error: null });
    expect(await cycleApplicationCount(c, ID, true)).toEqual({ count: 3, exact: true });
    expect(c.calls).toEqual(['cycle_application_count']);
  });
  it.each(['PGRST202', '42883'])('falls back to the submitted count when the function is missing (%s)', async (code) => {
    const c = client({ data: null, error: { code } }, { count: 1, error: null });
    expect(await cycleApplicationCount(c, ID, true)).toEqual({ count: 1, exact: false });
  });
  it('gives anyone but an admin the submitted count, without calling the function', async () => {
    const c = client({ data: 3, error: null }, { count: 1, error: null });
    expect(await cycleApplicationCount(c, ID, false)).toEqual({ count: 1, exact: false });
    expect(c.calls).toEqual(['submitted']);
  });
  it('throws (never zero) when the function refuses or fails', async () => {
    await expect(cycleApplicationCount(client({ data: null, error: { code: '42501' } }, { count: 0, error: null }), ID, true)).rejects.toMatchObject({ code: '42501' });
    await expect(cycleApplicationCount(client({ data: null, error: null }, { count: 0, error: null }), ID, true)).rejects.toBeTruthy();
  });
  it('throws (never zero) when the submitted count fails or comes back empty', async () => {
    await expect(cycleApplicationCount(client(null, { count: null, error: { code: '42501' } }), ID, true)).rejects.toMatchObject({ code: '42501' });
    await expect(cycleApplicationCount(client(null, { count: null, error: null }), ID, true)).rejects.toBeTruthy();
  });
});

describe('Unpublish with the true count', () => {
  it('refuses when a student has started an application the submitted count cannot see', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE_OPEN);
    h.rpc = { data: 1, error: null };
    h.submitted = 0;
    expect(await unpublishCycleNow(ID)).toEqual({ ok: false, message: 'Students have started applications, so this cycle stays published. To stop early, move the deadline.' });
    expect(h.rpcCalls).toEqual([{ fn: 'cycle_application_count', args: { p_cycle: ID } }]);
    expect(h.updates).toEqual([]);
  });
  it('unpublishes when the true count is zero', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE_OPEN);
    expect(await unpublishCycleNow(ID)).toMatchObject({ ok: true, row: { status: 'draft' } });
  });
  it('keeps today\'s submitted check while the function is missing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE_OPEN);
    h.rpc = { data: null, error: { code: 'PGRST202' } };
    h.submitted = 2;
    expect(await unpublishCycleNow(ID)).toEqual({ ok: false, message: 'Students have submitted applications, so this cycle stays published. To stop early, move the deadline.' });
  });
  it('refuses when the count fails, logging the code only', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE_OPEN);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.rpc = { data: null, error: { code: '42501', message: 'not_allowed' } };
    expect(await unpublishCycleNow(ID)).toEqual({ ok: false, message: "That didn't save. Try again." });
    expect(log).toHaveBeenCalledWith('[cycle-settings] write failed', { table: 'cycles', code: '42501' });
    expect(h.updates).toEqual([]);
  });
});

describe('the Cycle settings page counts', () => {
  it('shows an admin the true count', async () => {
    h.rpc = { data: 4, error: null };
    h.submitted = 1;
    const { loadLiveCycleSettings, sessionCycleReader } = await import('@/lib/cycle-settings-live');
    const v = await loadLiveCycleSettings(sessionCycleReader, ID);
    expect(v.loadFailed).toBe(false);
    expect(v.applications).toBe(4);
  });
  it('shows a board member the submitted count (the function is admin only)', async () => {
    h.role = 'board';
    h.rpc = { data: 4, error: null };
    h.submitted = 1;
    const { loadLiveCycleSettings, sessionCycleReader } = await import('@/lib/cycle-settings-live');
    const v = await loadLiveCycleSettings(sessionCycleReader, ID);
    expect(v.applications).toBe(1);
    expect(h.rpcCalls).toEqual([]);
  });
  it('shows the load error, not zero, when the count fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.rpc = { data: null, error: { code: '57014' } };
    const { loadLiveCycleSettings, sessionCycleReader } = await import('@/lib/cycle-settings-live');
    const v = await loadLiveCycleSettings(sessionCycleReader, ID);
    expect(v.loadFailed).toBe(true);
  });
});

describe('date order: the page and the database say the same rules', () => {
  const form = rowToForm(PUB);
  it('interviews start on or after the deadline\'s (Eastern) day', () => {
    expect(validateForm({ ...form, interviewStart: '2026-11-05' }).interviewStart).toBe('Interviews start on or after the deadline.');
    // The deadline is Fri Nov 6, 11:59 PM Eastern (Nov 7 in UTC): the same day is allowed.
    expect(validateForm({ ...form, interviewStart: '2026-11-06' }).interviewStart).toBeUndefined();
  });
  it('the decision comes on or after the last interview', () => {
    expect(validateForm({ ...form, decisionDate: '2026-11-19' }).decisionDate).toBe('The decision comes on or after the last interview.');
    expect(validateForm({ ...form, decisionDate: '2026-11-20' }).decisionDate).toBeUndefined();
  });
  it.each([
    ['cycles_interviews_after_deadline', 'Interviews start on or after the deadline.'],
    ['cycles_decision_after_interviews', 'The decision comes on or after the last interview.'],
  ])('a save the database refuses with %s answers in the page\'s words', async (name, words) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.write = { data: null, error: { code: '23514', message: `new row for relation "cycles" violates check constraint "${name}"` } };
    expect(await saveCycleFields(ID, { awardName: 'Legacy Award' }, { awardName: 'Legacy Scholarship' })).toEqual({ ok: false, message: words });
  });
  it('any other broken rule keeps the general line', async () => {
    h.write = { data: null, error: { code: '23514', message: 'violates check constraint "cycles_published_needs_settings"' } };
    expect(await saveCycleFields(ID, { awardName: 'Legacy Award' }, { awardName: 'Legacy Scholarship' })).toEqual({ ok: false, message: 'That change breaks a cycle rule. Reload to see the latest.' });
  });
});
