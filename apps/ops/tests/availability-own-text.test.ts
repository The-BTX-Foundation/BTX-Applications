// Your availability, live: the typed text (which may name students) comes from my_interview_prefs() once migration
// 20261203120100 is applied, and from the table before it. A missing function falls back; any other failure is the
// page's load error, never an empty note.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadLiveAvailability, type AvReader, type Row } from '@/lib/availability-live';

const NOW = new Date('2026-11-02T15:00:00Z');
const me = { id: 'u-me', initials: 'DM' };
const CYCLE = { id: 'c1', term: 'Fall 2026', closes_at: '2026-11-06T04:59:00Z', interview_start: '2026-11-10', interview_end: '2026-11-20' };
const MINE = { max_interviews: 4, availability_text: 'Weekday evenings', availability_sent_at: '2026-11-02T23:14:00Z' };

// A stand-in reader: the tables, plus an optional database function answer (rows, or an error code to throw).
function reader(fn?: { rows?: Row[]; code?: string }) {
  const calls: string[] = [];
  const tables: Record<string, Row[]> = { cycles: [CYCLE], board_free_ranges: [], board_interview_prefs: [MINE], board_conflicts: [] };
  const read = async (table: string, select: string) => {
    calls.push(`${table}:${select}`);
    return tables[table] ?? [];
  };
  const r: AvReader = { rows: read, all: read };
  if (fn) {
    r.rpc = async (name: string) => {
      calls.push(`rpc:${name}`);
      if (fn.code) throw { code: fn.code, message: 'Weekday evenings' };
      return fn.rows ?? [];
    };
  }
  return { r, calls };
}

afterEach(() => vi.restoreAllMocks());

describe('the owner reads their own typed text', () => {
  it('through my_interview_prefs when it exists, without reading the text column', async () => {
    const { r, calls } = reader({ rows: [MINE] });
    const v = await loadLiveAvailability(r, me, NOW);
    expect(v.loadFailed).toBe(false);
    expect(v.text).toBe('Weekday evenings');
    expect(v.maxInterviews).toBe(4);
    expect(v.sentAt).toBe('2026-11-02T23:14:00Z');
    expect(calls).toContain('rpc:my_interview_prefs');
    expect(calls.some((c) => c.startsWith('board_interview_prefs:'))).toBe(false);
  });

  it('shows an empty note and no limit when the function returns no row (nothing saved yet)', async () => {
    const { r } = reader({ rows: [] });
    const v = await loadLiveAvailability(r, me, NOW);
    expect(v.loadFailed).toBe(false);
    expect(v.text).toBe('');
    expect(v.maxInterviews).toBeNull();
  });

  it.each(['PGRST202', '42883'])('falls back to the table when the function is missing (%s, migration not applied)', async (code) => {
    const { r, calls } = reader({ code });
    const v = await loadLiveAvailability(r, me, NOW);
    expect(v.loadFailed).toBe(false);
    expect(v.text).toBe('Weekday evenings');
    expect(calls).toContain('board_interview_prefs:max_interviews, availability_text, availability_sent_at');
  });

  it('treats any other function failure as the load error, logging the code only', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { r } = reader({ code: '42501' });
    const v = await loadLiveAvailability(r, me, NOW);
    expect(v.loadFailed).toBe(true);
    expect(v.text).toBe('');
    expect(log).toHaveBeenCalledWith('[availability] read failed', { table: 'board_interview_prefs', code: '42501' });
    expect(JSON.stringify(log.mock.calls)).not.toContain('Weekday');
  });

  it('reads the table directly when the reader has no function call (tests and older readers)', async () => {
    const { r } = reader();
    const v = await loadLiveAvailability(r, me, NOW);
    expect(v.text).toBe('Weekday evenings');
  });
});
