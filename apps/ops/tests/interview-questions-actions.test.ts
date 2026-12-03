// lib/actions/interview-questions.ts with the database layer faked: the server picks the page's cycle itself (the
// Questions loader's picker) and refuses a save, removal or move for any other cycle before anything is written; a move
// is one reorder call; the starter count is passed on.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const st = vi.hoisted(() => ({ cycle: { id: 'cur' } as { id: string } | null, cycleThrows: false, calls: [] as unknown[][], starter: { ok: true, added: 12 } as unknown }));
vi.mock('@btx/data', () => ({ hasSupabaseEnv: () => true }));
vi.mock('@/lib/supabase-server', () => ({ sessionClient: async () => ({}) }));
vi.mock('@/lib/questions-db', () => ({
  sessionQnReader: {
    cycle: vi.fn(async () => {
      if (st.cycleThrows) throw { table: 'cycles', code: 'x' };
      return st.cycle;
    }),
  },
}));
vi.mock('@/lib/interview-flow-db', () => ({
  QUESTION_OTHER_CYCLE: 'This is not the current cycle. Reload the page.',
  saveQuestion: vi.fn(async (...a: unknown[]) => (st.calls.push(['save', ...a.slice(1)]), { ok: true, id: 'q-new' })),
  deleteQuestion: vi.fn(async (...a: unknown[]) => (st.calls.push(['delete', ...a.slice(1)]), { ok: true })),
  reorderQuestion: vi.fn(async (...a: unknown[]) => (st.calls.push(['reorder', ...a.slice(1)]), { ok: true })),
  seedStarterQuestions: vi.fn(async () => st.starter),
}));

import { addStarterQuestions, moveInterviewQuestion, removeInterviewQuestion, reorderInterviewQuestion, saveInterviewQuestion } from '@/lib/actions/interview-questions';

beforeEach(() => {
  st.cycle = { id: 'cur' };
  st.cycleThrows = false;
  st.calls = [];
});

describe('the page cycle is the server’s', () => {
  it('saves for the current cycle, with the browser id and the expected text passed through', async () => {
    expect(await saveInterviewQuestion('cur', { newId: 'u1', criterionKey: null, text: ' Hi ' })).toEqual({ ok: true, message: 'Saved.', id: 'q-new' });
    expect(st.calls).toEqual([['save', 'cur', { newId: 'u1', criterionKey: null, text: 'Hi' }]]);
    await saveInterviewQuestion('cur', { id: 'q1', criterionKey: null, text: 'Hi', expectedText: 'Old' });
    expect(st.calls[1]).toEqual(['save', 'cur', { id: 'q1', criterionKey: null, text: 'Hi', expectedText: 'Old' }]);
  });
  it('refuses a save for another cycle and writes nothing', async () => {
    expect(await saveInterviewQuestion('old', { criterionKey: null, text: 'Hi' })).toMatchObject({ ok: false, code: 'other_cycle' });
    st.cycle = null;
    expect(await saveInterviewQuestion('cur', { criterionKey: null, text: 'Hi' })).toMatchObject({ ok: false, code: 'other_cycle' });
    expect(st.calls).toEqual([]);
  });
  it('removes and moves only within the current cycle (the cycle goes to the database layer)', async () => {
    await removeInterviewQuestion('q1');
    await reorderInterviewQuestion('q1', -3);
    expect(st.calls).toEqual([
      ['delete', 'q1', 'cur'],
      ['reorder', 'q1', -3, 'cur'],
    ]);
  });
  it('no current cycle: removal and moves are refused', async () => {
    st.cycle = null;
    expect(await removeInterviewQuestion('q1')).toMatchObject({ ok: false, code: 'other_cycle' });
    expect(await reorderInterviewQuestion('q1', 1)).toMatchObject({ ok: false, code: 'other_cycle' });
    expect(st.calls).toEqual([]);
  });
  it('a failed cycle read is a failed save, not a write', async () => {
    st.cycleThrows = true;
    expect(await saveInterviewQuestion('cur', { criterionKey: null, text: 'Hi' })).toEqual({ ok: false, message: "That didn't save. Try again." });
    expect(st.calls).toEqual([]);
  });
});

describe('moves and the starter count', () => {
  it('a one-place move is a reorder of one step', async () => {
    await moveInterviewQuestion('q1', 'up');
    await moveInterviewQuestion('q1', 'down');
    expect(st.calls).toEqual([
      ['reorder', 'q1', -1, 'cur'],
      ['reorder', 'q1', 1, 'cur'],
    ]);
  });
  it('starter questions only for the current cycle: another cycle, or none, adds nothing', async () => {
    const seed = (await import('@/lib/interview-flow-db')).seedStarterQuestions as unknown as { mock: { calls: unknown[] } };
    const before = seed.mock.calls.length;
    expect(await addStarterQuestions('old')).toMatchObject({ ok: false, code: 'other_cycle' });
    st.cycle = null;
    expect(await addStarterQuestions('cur')).toMatchObject({ ok: false, code: 'other_cycle' });
    expect(seed.mock.calls.length).toBe(before);
  });
  it('passes on how many starter questions the database added, or none when it did not say', async () => {
    expect(await addStarterQuestions('cur')).toMatchObject({ ok: true, added: 12 });
    st.starter = { ok: true, added: null };
    expect(await addStarterQuestions('cur')).toMatchObject({ ok: true, added: null });
  });
});
