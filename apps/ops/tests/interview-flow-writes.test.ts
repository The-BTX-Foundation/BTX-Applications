// lib/interview-flow-db.ts writes against an in-memory stand-in for the database: interview questions (an add with the
// browser's id and its retry, the edit's expected text, removal and reorder confined to the page's cycle, the reorder
// function and its fallback, the starter count), a new interview time that opens only itself, and the rebalance's plan
// fingerprint gate (a different plan writes nothing).
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '@/lib/pairing-db';

const st = vi.hoisted(() => ({ booked: [] as unknown[], pairs: new Map<string, unknown>(), staff: [] as unknown[] }));
vi.mock('@/lib/pairing-db', async (orig) => {
  const real = await orig<typeof import('@/lib/pairing-db')>();
  return {
    ...real,
    readInterviews: vi.fn(async () => ({ booked: st.booked, pairs: st.pairs })),
    readStaff: vi.fn(async () => st.staff),
    readCandidates: vi.fn(async () => []),
  };
});

import {
  addTime,
  deleteQuestion,
  QUESTION_CHANGED,
  QUESTION_GONE,
  QUESTION_OTHER_CYCLE,
  QUESTIONS_MOVED,
  rebalanceInterviews,
  reorderQuestion,
  saveQuestion,
  seedStarterQuestions,
} from '@/lib/interview-flow-db';
import { CHANGED } from '@/lib/interviews-map';
import { rebalanceFingerprint } from '@/lib/plan-fingerprint';

type Row = Record<string, unknown>;
type Call = { table: string; op: string; values?: unknown };

/** A small in-memory database: filters, order, limit, insert (23505 on a taken id), update, delete, rpc, the role. */
function memDb(tables: Record<string, Row[]>, o: { role?: string; rpc?: Record<string, (args: Row) => { data?: unknown; error?: unknown }> } = {}) {
  const calls: Call[] = [];
  let seq = 0;
  const db = {
    calls,
    tables,
    auth: { getUser: async () => ({ data: { user: { id: 'me', app_metadata: { role: o.role ?? 'admin' } } } }) },
    rpc: async (name: string, args: Row) => {
      calls.push({ table: name, op: 'rpc', values: args });
      const h = o.rpc?.[name];
      return h ? { data: null, error: null, ...h(args) } : { data: null, error: { code: 'PGRST202', message: 'not found' } };
    },
    from(table: string) {
      const rows = (tables[table] ??= []);
      let op = 'select';
      let values: unknown;
      const filters: ((r: Row) => boolean)[] = [];
      const orders: [string, boolean][] = [];
      let lim = Infinity;
      const run = (): { data: Row[] | null; error: unknown } => {
        if (op === 'insert') {
          const list = (Array.isArray(values) ? values : [values]) as Row[];
          for (const v of list) if (v.id !== undefined && rows.some((r) => r.id === v.id)) return { data: null, error: { code: '23505' } };
          const made = list.map((v) => ({ id: `gen-${++seq}`, created_at: `t${String(++seq).padStart(4, '0')}`, ...v }));
          rows.push(...made);
          return { data: made, error: null };
        }
        let hit = rows.filter((r) => filters.every((f) => f(r)));
        if (op === 'update') {
          for (const r of hit) Object.assign(r, values as Row);
          return { data: hit, error: null };
        }
        if (op === 'delete') {
          for (const r of hit) rows.splice(rows.indexOf(r), 1);
          return { data: hit, error: null };
        }
        for (const [c, asc] of [...orders].reverse()) hit = [...hit].sort((x, y) => (String(x[c]) < String(y[c]) ? -1 : String(x[c]) > String(y[c]) ? 1 : 0) * (asc ? 1 : -1));
        return { data: hit.slice(0, lim), error: null };
      };
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
        is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q),
        in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
        order: (c: string, a: { ascending: boolean }) => (orders.push([c, a.ascending]), q),
        limit: (n: number) => ((lim = n), q),
        insert: (v: unknown) => ((op = 'insert'), (values = v), calls.push({ table, op, values: v }), q),
        update: (v: unknown) => ((op = 'update'), (values = v), calls.push({ table, op, values: v }), q),
        delete: () => ((op = 'delete'), calls.push({ table, op }), q),
        maybeSingle: async () => {
          const r = run();
          return { data: r.data?.[0] ?? null, error: r.error };
        },
        single: async () => {
          const r = run();
          return { data: r.data?.[0] ?? null, error: r.error ?? (r.data?.length ? null : { code: 'PGRST116' }) };
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      };
      return q;
    },
  };
  return db as typeof db & Db;
}

const C = 'cyc-1';
const OTHER = 'cyc-0';
const UUID = '0b6f3c62-5d0e-4c55-9d43-3a1f2f1d9a10';
const qRow = (id: string, key: string | null, position: number, text: string, cycle = C): Row => ({ id, cycle_id: cycle, criterion_key: key, position, text, created_at: `c-${id}` });
const base = () => ({ rubric_criteria: [{ cycle_id: C, key: 'community' }], interview_questions: [qRow('q1', 'community', 1, 'One'), qRow('q2', 'community', 2, 'Two'), qRow('q3', 'community', 3, 'Three'), qRow('x1', 'community', 1, 'Old cycle', OTHER)] });

describe('saveQuestion: add', () => {
  it('inserts the row with the id the browser made', async () => {
    const db = memDb(base());
    expect(await saveQuestion(db, C, { newId: UUID, criterionKey: 'community', text: 'New' })).toEqual({ ok: true, id: UUID });
    expect(db.tables.interview_questions.filter((r) => r.text === 'New')).toEqual([expect.objectContaining({ id: UUID, cycle_id: C, position: 4 })]);
  });
  it('a retry of the same add is success with the same id, and makes no twin', async () => {
    const db = memDb(base());
    await saveQuestion(db, C, { newId: UUID, criterionKey: 'community', text: 'New' });
    expect(await saveQuestion(db, C, { newId: UUID, criterionKey: 'community', text: 'New' })).toEqual({ ok: true, id: UUID });
    expect(db.tables.interview_questions.filter((r) => r.text === 'New')).toHaveLength(1);
  });
  it('a taken id in another cycle is a failed save, not a success', async () => {
    const db = memDb(base());
    db.tables.interview_questions.push(qRow(UUID, 'community', 9, 'Elsewhere', OTHER));
    expect(await saveQuestion(db, C, { newId: UUID, criterionKey: 'community', text: 'New' })).toMatchObject({ ok: false });
  });
  it('refuses an id that is not a uuid, and writes nothing', async () => {
    const db = memDb(base());
    expect(await saveQuestion(db, C, { newId: 'tmp-1', criterionKey: 'community', text: 'New' })).toMatchObject({ ok: false });
    expect(db.calls.some((c) => c.op === 'insert')).toBe(false);
  });
});

describe('saveQuestion: edit with the expected text', () => {
  it('writes while the question still holds the expected words', async () => {
    const db = memDb(base());
    expect(await saveQuestion(db, C, { id: 'q2', criterionKey: 'community', text: 'Deux', expectedText: 'Two' })).toEqual({ ok: true, id: 'q2' });
    expect(db.tables.interview_questions.find((r) => r.id === 'q2')?.text).toBe('Deux');
  });
  it('someone else changed it: nothing written, answered as changed', async () => {
    const db = memDb(base());
    expect(await saveQuestion(db, C, { id: 'q2', criterionKey: 'community', text: 'Deux', expectedText: 'Zwei' })).toEqual({ ok: false, message: QUESTION_CHANGED, code: 'changed' });
    expect(db.tables.interview_questions.find((r) => r.id === 'q2')?.text).toBe('Two');
  });
  it('gone: answered as gone', async () => {
    const db = memDb(base());
    expect(await saveQuestion(db, C, { id: 'q9', criterionKey: 'community', text: 'Deux', expectedText: 'Two' })).toEqual({ ok: false, message: QUESTION_GONE, code: 'gone' });
  });
  it('a repeat that landed late (already these words) is saved', async () => {
    const db = memDb(base());
    db.tables.interview_questions.find((r) => r.id === 'q2')!.text = 'Deux';
    expect(await saveQuestion(db, C, { id: 'q2', criterionKey: 'community', text: 'Deux', expectedText: 'Two' })).toEqual({ ok: true, id: 'q2' });
  });
  it('a question of another cycle is never edited through this cycle', async () => {
    const db = memDb(base());
    expect(await saveQuestion(db, C, { id: 'x1', criterionKey: 'community', text: 'Hijack', expectedText: 'Old cycle' })).toMatchObject({ ok: false, code: 'gone' });
    expect(db.tables.interview_questions.find((r) => r.id === 'x1')?.text).toBe('Old cycle');
  });
});

describe('deleteQuestion with the page cycle', () => {
  it('removes a question of the cycle', async () => {
    const db = memDb(base());
    expect(await deleteQuestion(db, 'q1', C)).toEqual({ ok: true });
    expect(db.tables.interview_questions.some((r) => r.id === 'q1')).toBe(false);
  });
  it('refuses a question of another cycle and leaves it', async () => {
    const db = memDb(base());
    expect(await deleteQuestion(db, 'x1', C)).toEqual({ ok: false, message: QUESTION_OTHER_CYCLE, code: 'other_cycle' });
    expect(db.tables.interview_questions.some((r) => r.id === 'x1')).toBe(true);
  });
  it('a question that no longer exists is already gone', async () => {
    expect(await deleteQuestion(memDb(base()), 'q9', C)).toEqual({ ok: false, message: 'That question is already gone.' });
  });
  it('only admins', async () => {
    expect(await deleteQuestion(memDb(base(), { role: 'board' }), 'q1', C)).toMatchObject({ ok: false });
  });
});

describe('reorderQuestion', () => {
  const order = (db: ReturnType<typeof memDb>) =>
    db.tables.interview_questions
      .filter((r) => r.cycle_id === C)
      .sort((a, b) => Number(a.position) - Number(b.position))
      .map((r) => r.id);
  it('sends the whole group in the new order to the database function, once', async () => {
    const seen: Row[] = [];
    const db = memDb(base(), { rpc: { reorder_interview_questions: (a) => (seen.push(a), { data: 2 }) } });
    expect(await reorderQuestion(db, 'q3', -2, C)).toEqual({ ok: true });
    expect(seen).toEqual([{ p_cycle: C, p_key: 'community', p_ids: ['q3', 'q1', 'q2'] }]);
    expect(db.calls.filter((c) => c.op === 'update')).toEqual([]);
  });
  it('the database refused a stale list: nothing moved, a plain refusal', async () => {
    const db = memDb(base(), { rpc: { reorder_interview_questions: () => ({ error: { code: '40001', message: 'questions_changed' } }) } });
    expect(await reorderQuestion(db, 'q3', -1, C)).toEqual({ ok: false, message: QUESTIONS_MOVED });
    expect(order(db)).toEqual(['q1', 'q2', 'q3']);
  });
  it('before the migration (function missing) it falls back to one-place moves', async () => {
    for (const code of ['PGRST202', '42883']) {
      const db = memDb(base(), { rpc: { reorder_interview_questions: () => ({ error: { code, message: 'missing' } }) } });
      expect(await reorderQuestion(db, 'q3', -2, C)).toEqual({ ok: true });
      expect(order(db)).toEqual(['q3', 'q1', 'q2']);
    }
  });
  it('refuses a question of another cycle, and a gone one', async () => {
    const db = memDb(base(), { rpc: { reorder_interview_questions: () => ({ data: 1 }) } });
    expect(await reorderQuestion(db, 'x1', 1, C)).toMatchObject({ ok: false, code: 'other_cycle' });
    expect(await reorderQuestion(db, 'q9', 1, C)).toMatchObject({ ok: false, code: 'gone' });
    expect(db.calls.some((c) => c.op === 'rpc')).toBe(false);
  });
  it('only admins', async () => {
    expect(await reorderQuestion(memDb(base(), { role: 'board' }), 'q3', -1, C)).toMatchObject({ ok: false });
  });
});

describe('seedStarterQuestions: the count', () => {
  it('passes on the number the database added, 0 included', async () => {
    expect(await seedStarterQuestions(memDb({}, { rpc: { seed_starter_questions: () => ({ data: 12 }) } }), C)).toEqual({ ok: true, added: 12 });
    expect(await seedStarterQuestions(memDb({}, { rpc: { seed_starter_questions: () => ({ data: 0 }) } }), C)).toEqual({ ok: true, added: 0 });
  });
  it('an older function that answers nothing or true gives no count (never a wrong one)', async () => {
    expect(await seedStarterQuestions(memDb({}, { rpc: { seed_starter_questions: () => ({ data: null }) } }), C)).toEqual({ ok: true, added: null });
    expect(await seedStarterQuestions(memDb({}, { rpc: { seed_starter_questions: () => ({ data: true }) } }), C)).toEqual({ ok: true, added: null });
  });
});

describe('addTime opens only the new time', () => {
  const cycle = { id: C, interview_start: '2030-10-15', interview_end: '2030-10-17' };
  const now = new Date('2030-10-01T12:00:00Z');
  const slots = (opened: string | null) => [{ id: 's1', cycle_id: C, starts_at: '2030-10-15T14:00:00Z', ends_at: '2030-10-15T14:30:00Z', opened_at: opened }];
  it('open now: the new time is opened in its own insert and no other time is touched', async () => {
    const db = memDb({ cycles: [cycle], interview_slots: slots(null) });
    const r = await addTime(db, C, '2030-10-16', '18:30', now, { openNow: true });
    expect(r).toMatchObject({ ok: true, opened: true });
    expect(db.calls.filter((c) => c.op === 'update')).toEqual([]);
    expect(db.tables.interview_slots.find((s) => s.id === 's1')?.opened_at).toBeNull();
    expect(db.tables.interview_slots.find((s) => s.id !== 's1')?.opened_at).toEqual(expect.any(String));
  });
  it('times not sent yet and not open now: the new time stays proposed', async () => {
    const db = memDb({ cycles: [cycle], interview_slots: slots(null) });
    expect(await addTime(db, C, '2030-10-16', '18:30', now)).toMatchObject({ ok: true, opened: false });
    expect(db.tables.interview_slots.find((s) => s.id !== 's1')?.opened_at).toBeNull();
  });
  it('times already sent: a new time is opened even when the page did not ask (loaded before the send)', async () => {
    const db = memDb({ cycles: [cycle], interview_slots: slots('2030-10-02T10:00:00Z') });
    expect(await addTime(db, C, '2030-10-16', '18:30', now, { openNow: false })).toMatchObject({ ok: true, opened: true });
    expect(db.tables.interview_slots.find((s) => s.id !== 's1')?.opened_at).toEqual(expect.any(String));
  });
  it('every opened time removed after the send: the booking email log still counts as sent', async () => {
    const db = memDb({ cycles: [cycle], interview_slots: slots(null), email_log: [{ id: 'e1', kind: 'book', cycle_id: C }] });
    expect(await addTime(db, C, '2030-10-16', '18:30', now, { openNow: false })).toMatchObject({ ok: true, opened: true });
    expect(db.tables.interview_slots.find((s) => s.id !== 's1')?.opened_at).toEqual(expect.any(String));
  });
  it('a booking email from another cycle, or another kind, does not count', async () => {
    const db = memDb({ cycles: [cycle], interview_slots: [], email_log: [{ id: 'e1', kind: 'book', cycle_id: OTHER }, { id: 'e2', kind: 'confirmation', cycle_id: C }] });
    expect(await addTime(db, C, '2030-10-16', '18:30', now, { openNow: false })).toMatchObject({ ok: true, opened: false });
    expect(db.tables.interview_slots[0]?.opened_at).toBeNull();
  });
  it('another admin sends the times while this one adds: the recheck after the insert opens the new time', async () => {
    const db = memDb({ cycles: [cycle], interview_slots: slots(null) });
    const from = db.from.bind(db);
    let slotReads = 0;
    // The other admin's "Send times" lands right after this add's first read of the times.
    (db as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      if (t === 'interview_slots' && ++slotReads === 2) db.tables.interview_slots[0].opened_at = '2030-10-02T10:00:00Z';
      return from(t);
    };
    expect(await addTime(db, C, '2030-10-16', '18:30', now)).toMatchObject({ ok: true, opened: true });
    expect(db.tables.interview_slots.find((s) => s.id !== 's1')?.opened_at).toEqual(expect.any(String));
  });
  it('the email log cannot be read: nothing is added', async () => {
    const db = memDb({ cycles: [cycle], interview_slots: [] });
    const from = db.from.bind(db);
    const refused = { select: () => refused, eq: () => refused, limit: async () => ({ data: null, error: { code: '42501' } }) };
    (db as unknown as { from: (t: string) => unknown }).from = (t: string) => (t === 'email_log' ? (refused as unknown as ReturnType<typeof from>) : from(t));
    expect(await addTime(db, C, '2030-10-16', '18:30', now)).toMatchObject({ ok: false });
    expect(db.tables.interview_slots).toEqual([]);
  });
});

describe('rebalanceInterviews: the plan fingerprint gate', () => {
  it('a different plan than the one shown writes nothing and answers changed', async () => {
    const db = memDb({ board_interview_prefs: [] });
    expect(await rebalanceInterviews(db, C, new Date(), 'not-this-plan')).toEqual({ ok: false, message: CHANGED, changed: true });
    expect(db.calls.filter((c) => c.op !== 'select')).toEqual([]);
  });
  it('the same plan runs', async () => {
    const db = memDb({ board_interview_prefs: [] });
    expect(await rebalanceInterviews(db, C, new Date(), rebalanceFingerprint([]))).toMatchObject({ ok: true, moves: [] });
  });
});
