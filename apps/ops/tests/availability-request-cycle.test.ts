import { beforeEach, describe, expect, it, vi } from 'vitest';

// A stand-in for the live reads: the cycles and this person's prefs rows, as the database would return them.
const tables: Record<string, Record<string, unknown>[]> = {};
vi.mock('@/lib/daily-db', () => ({
  readRows: vi.fn(async (table: string) => tables[table] ?? []),
}));

const { requestCycle } = await import('@/lib/availability-today');
const { loadAvailabilityItem } = await import('@/lib/availability-load');

const TODAY = '2026-11-02';
const draft = { id: 'd1', status: 'draft', created_at: '2026-11-20T12:00:00+00:00', closes_at: '2027-03-01T04:59:00Z', interview_start: '2027-03-05', interview_end: '2027-03-12' };
const published = { id: 'p1', status: 'published', created_at: '2026-09-01T12:00:00+00:00', closes_at: '2026-11-07T04:59:00Z', interview_start: '2026-11-10', interview_end: '2026-11-20' };
const archived = { id: 'a1', status: 'archived', created_at: '2026-12-01T12:00:00+00:00', closes_at: '2026-11-07T04:59:00Z', interview_start: '2026-11-10', interview_end: '2026-11-20' };

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
});

describe('requestCycle (the Availability page pick)', () => {
  it('takes the newest published cycle, never a newer draft or archived one', () => {
    expect(requestCycle([draft, archived, published])?.id).toBe('p1');
    const older = { ...published, id: 'p0', created_at: '2026-01-01T00:00:00+00:00' };
    expect(requestCycle([older, published])?.id).toBe('p1');
  });
  it('is null with no published cycle', () => {
    expect(requestCycle([draft, archived])).toBeNull();
    expect(requestCycle([])).toBeNull();
  });
});

describe('loadAvailabilityItem (Tasks request)', () => {
  it('asks for the published cycle even when a newer draft exists', async () => {
    tables.cycles = [draft, published];
    tables.board_interview_prefs = [];
    const item = await loadAvailabilityItem('u1', TODAY);
    expect(item?.row.id).toBe('availability-p1');
  });
  it('shows no request when no cycle is published (no link to a page without dates)', async () => {
    tables.cycles = [draft, archived];
    tables.board_interview_prefs = [];
    expect(await loadAvailabilityItem('u1', TODAY)).toBeNull();
  });
  it('shows no request once this person sent their times for the published cycle', async () => {
    tables.cycles = [draft, published];
    tables.board_interview_prefs = [{ cycle_id: 'p1', availability_sent_at: '2026-11-01T12:00:00Z' }];
    expect(await loadAvailabilityItem('u1', TODAY)).toBeNull();
  });
});
