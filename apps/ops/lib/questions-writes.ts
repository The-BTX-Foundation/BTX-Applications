// The Interview questions page's writes, called from the browser (components/questions/questions-board.tsx). Live mode
// calls the page's existing server actions exactly as the old page did (lib/actions/interview-questions.ts: admin only,
// row-level security applies; nothing here changes them) and adds, around them:
//
// - a 15-second limit on every call: past it the answer is "timeout" (the write may still have gone through), never a
//   resend;
// - the edit guard: right before an edit is written, the question is read again as the signed-in person (browser client,
//   RLS) and the edit is refused when its text is no longer the text the person started from, so one board member never
//   silently overwrites another's newer edit (lib/questions-flow.ts guardEdit). The save then sends the words that read
//   found as `expectedText`, and the server writes only while the row still holds them, so the window between the read
//   and the write is closed too ("changed" comes back as a conflict, "gone" as gone; the page then reads the server);
// - an add sends the id the page made for it (lib/tasks-ids.ts newId); a retry of a failed add sends the same id, and the
//   server answers a duplicate id with success, so a first try that saved but lost its answer is never sent twice. A kept
//   add from before ids were sent (no `newId`) still reads the group first (lib/questions-flow.ts retryAdd);
// - a drag is one reorder call (the server moves the question in one database transaction; before the migration is
//   applied the server falls back to one-place moves itself);
// - an edit whose question already holds the person's words (a first try that saved but lost its answer) counts as saved;
// - Undo of an add reads the question first and removes it only while it still holds the added words;
// - the starter questions' saved line says how many the database added; when the database does not say (an older
//   function), the count comes from reads of the cycle's questions before and after.
//
// Mock mode writes nothing: the board keeps the change in its own state; `?demo=failsave|conflict|timeout` make the
// mock writer answer with that failure. The actions and the reader are passed in so tests can stand in.
import { getBrowserClient } from '@btx/data';
import { addStarterQuestions, moveInterviewQuestion, removeInterviewQuestion, reorderInterviewQuestion, saveInterviewQuestion } from './actions/interview-questions';
import { readAllPages } from './calendar-paging';
import { ERR_SAVE, ERR_UNDO_CHANGED, guardEdit, guardUndoAdd, retryAdd, withTimeout, type NotSaved, type WriteOutcome } from './questions-flow';
import { CLOSE_KEY, gkOf } from './questions-map';
import type { QnGroup, QnMockWrite } from './questions-view';

/** One call's time limit. */
export const WRITE_MS = 15_000;

/** An action's answer; `code` marks the server's "changed or gone" refusals. */
type Msg = { ok: boolean; message: string; code?: string };

/** The server actions, as the page calls them. */
export type QnActions = {
  /** Add (`newId`, no `id`) or edit (`id`, with `expectedText`: the words the guard read). */
  save: (cycleId: string, q: { id?: string; newId?: string; criterionKey: string | null; text: string; expectedText?: string }) => Promise<Msg & { id?: string }>;
  remove: (id: string) => Promise<Msg>;
  move: (id: string, direction: 'up' | 'down') => Promise<Msg>;
  /** Moves a question `steps` places in one call (negative = up). Absent: the one-place moves are used. */
  reorder?: (id: string, steps: number) => Promise<Msg>;
  /** `added`: how many the database added, when it said (a number); otherwise the writer counts from its reads. */
  starter: (cycleId: string) => Promise<Msg & { added?: number | null }>;
};

/** The real actions. */
export const REAL_ACTIONS: QnActions = {
  save: saveInterviewQuestion,
  remove: removeInterviewQuestion,
  move: moveInterviewQuestion,
  reorder: reorderInterviewQuestion,
  starter: addStarterQuestions,
};

/** A question as the guard and the retry check read it. */
export type PeekRow = { id: string; criterionKey: string | null; text: string };

/** The reads the guard and the retry check make (null = gone; 'failed' = could not read). */
export type QnPeek = {
  one: (id: string) => Promise<{ text: string } | null | 'failed'>;
  list: (cycleId: string) => Promise<PeekRow[] | 'failed'>;
};

type Res = { data: Record<string, unknown>[] | null; error: unknown };
type Q = PromiseLike<Res> & {
  eq: (c: string, v: unknown) => Q;
  order: (c: string, o: { ascending: boolean }) => Q;
  limit: (n: number) => Q;
  range: (a: number, b: number) => Q;
  abortSignal: (s: AbortSignal) => Q;
};
type Loose = { from: (t: string) => { select: (c: string) => Q } };

/** The browser client's reads (the signed-in person, row-level security applies). */
export function browserPeek(client: () => Loose = () => getBrowserClient() as unknown as Loose): QnPeek {
  return {
    async one(id) {
      try {
        const r = await client().from('interview_questions').select('id, text').eq('id', id).limit(1).abortSignal(AbortSignal.timeout(WRITE_MS));
        if (r.error) return 'failed';
        const row = (r.data ?? [])[0];
        return row ? { text: String(row.text ?? '') } : null;
      } catch {
        return 'failed';
      }
    },
    async list(cycleId) {
      try {
        const rows = await readAllPages('interview_questions', async (from, to) => {
          const r = await client()
            .from('interview_questions')
            .select('id, criterion_key, text')
            .eq('cycle_id', cycleId)
            .order('position', { ascending: true })
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to)
            .abortSignal(AbortSignal.timeout(WRITE_MS));
          if (r.error) throw r.error;
          return r.data ?? [];
        });
        return rows.map((x) => ({ id: String(x.id), criterionKey: x.criterion_key == null ? null : String(x.criterion_key), text: String(x.text ?? '') }));
      } catch {
        return 'failed';
      }
    },
  };
}

/** A read of the cycle's questions as groups keyed like the page's (names do not matter to the retry check). */
export function peekGroups(rows: PeekRow[]): QnGroup[] {
  const by = new Map<string, QnGroup>();
  for (const r of rows) {
    const gk = gkOf(r.criterionKey);
    if (!by.has(gk)) by.set(gk, { key: r.criterionKey, name: gk, weight: null, questions: [] });
    by.get(gk)?.questions.push({ id: r.id, text: r.text });
  }
  return [...by.values()];
}

/** The database key of a group key (CLOSE_KEY = null). */
export const keyOf = (gk: string): string | null => (gk === CLOSE_KEY ? null : gk);

/** Everything the page writes. */
export type QnWriter = {
  edit: (cycleId: string, gk: string, id: string, words: string, fromText: string) => Promise<WriteOutcome>;
  /** `newId`: the id the page made for this add (sent as the row's id). */
  add: (cycleId: string, gk: string, words: string, newId?: string) => Promise<WriteOutcome>;
  /** A retry of a failed add: the same id again when the add kept one; otherwise reads the group first and sends only if
   * the words are not there yet. */
  retryAdd: (cycleId: string, n: Extract<NotSaved, { kind: 'add' }>) => Promise<WriteOutcome | { ok: true; already: true }>;
  remove: (id: string) => Promise<WriteOutcome>;
  /** Undo of an add: removes the question only while it still holds `words`. */
  undoAdd: (id: string, words: string) => Promise<WriteOutcome>;
  /** A move of `moves` one-place steps: one reorder call (all or nothing), or, without one, the steps one after another,
   * stopping at the first that fails. `done` = how many steps went through. */
  move: (id: string, moves: ('up' | 'down')[]) => Promise<WriteOutcome & { done: number }>;
  starter: (cycleId: string) => Promise<WriteOutcome>;
};

// An action's answer as an outcome: 'timeout' when it took too long, 'failed' with its plain message when it said no.
async function run<T extends Msg>(p: () => Promise<T>): Promise<WriteOutcome> {
  try {
    const r = await withTimeout(p(), WRITE_MS);
    if (r === 'timeout') return { ok: false, kind: 'timeout', message: '' };
    if (r.ok) return { ok: true, id: (r as { id?: string }).id };
    // The server's own "changed or gone" answers (an edit whose words someone else changed, a question removed).
    if (r.code === 'changed') return { ok: false, kind: 'conflict', message: r.message };
    if (r.code === 'gone' || /gone/i.test(r.message)) return { ok: false, kind: 'gone', message: r.message };
    return { ok: false, kind: 'failed', message: r.message || ERR_SAVE };
  } catch {
    return { ok: false, kind: 'failed', message: ERR_SAVE };
  }
}

/** The live writer: the existing server actions (unchanged), the guard read and the retry read. */
export function liveWriter(actions: QnActions = REAL_ACTIONS, peek: QnPeek = browserPeek()): QnWriter {
  return {
    async edit(cycleId, gk, id, words, fromText) {
      const current = await peek.one(id);
      const verdict = guardEdit(current, fromText, words);
      if (verdict === 'saved') return { ok: true };
      if (verdict === 'failed') return { ok: false, kind: 'failed', message: ERR_SAVE };
      if (verdict === 'gone') return { ok: false, kind: 'gone', message: '' };
      if (verdict === 'changed') return { ok: false, kind: 'conflict', message: '' };
      // The words exactly as the database held them a moment ago: the server writes only while they are still there.
      const expectedText = current !== null && current !== 'failed' ? current.text : fromText;
      return run(() => actions.save(cycleId, { id, criterionKey: keyOf(gk), text: words, expectedText }));
    },
    add(cycleId, gk, words, newId) {
      return run(() => actions.save(cycleId, { ...(newId ? { newId } : {}), criterionKey: keyOf(gk), text: words }));
    },
    async retryAdd(cycleId, n) {
      // The add kept its id: send it again; a first try that saved answers as success (never a twin).
      if (n.newId) return run(() => actions.save(cycleId, { newId: n.newId, criterionKey: keyOf(n.gk), text: n.words }));
      const fresh = await peek.list(cycleId);
      const d = retryAdd(n, fresh === 'failed' ? 'failed' : peekGroups(fresh));
      if (d === 'failed') return { ok: false, kind: 'failed', message: ERR_SAVE };
      if (d === 'already') return { ok: true, already: true };
      return run(() => actions.save(cycleId, { criterionKey: keyOf(n.gk), text: n.words }));
    },
    async remove(id) {
      const o = await run(() => actions.remove(id));
      // Already gone is what a removal wants (a repeat after a lost answer): it counts as done.
      return !o.ok && o.kind === 'gone' ? { ok: true } : o;
    },
    async undoAdd(id, words) {
      const verdict = guardUndoAdd(await peek.one(id), words);
      if (verdict === 'gone') return { ok: true };
      if (verdict === 'failed') return { ok: false, kind: 'failed', message: ERR_SAVE };
      if (verdict === 'changed') return { ok: false, kind: 'failed', message: ERR_UNDO_CHANGED };
      const o = await run(() => actions.remove(id));
      return !o.ok && o.kind === 'gone' ? { ok: true } : o;
    },
    async move(id, moves) {
      const reorder = actions.reorder;
      if (reorder && moves.length > 0) {
        // One call for the whole drag: the server moves it in one transaction, so it lands whole or not at all.
        const steps = moves.reduce((n, m) => n + (m === 'up' ? -1 : 1), 0);
        const o = await run(() => reorder(id, steps));
        return o.ok ? { ok: true, done: moves.length } : { ...o, done: 0 };
      }
      let done = 0;
      for (const m of moves) {
        const o = await run(() => actions.move(id, m));
        if (!o.ok) return { ...o, done };
        done += 1;
      }
      return { ok: true, done };
    },
    async starter(cycleId) {
      const before = await peek.list(cycleId);
      let said: number | null = null;
      const o = await run(async () => {
        const r = await actions.starter(cycleId);
        if (r.ok && typeof r.added === 'number' && Number.isInteger(r.added) && r.added >= 0) said = r.added;
        return r;
      });
      if (!o.ok) return o;
      // The database's own count when it gave one.
      if (said !== null) return { ok: true, added: said };
      const after = await peek.list(cycleId);
      // The true number added, or none when either read failed (the line then says they are on the list).
      return before === 'failed' || after === 'failed' ? { ok: true } : { ok: true, added: Math.max(0, after.length - before.length) };
    },
  };
}

/** The mock writer: saves nothing (the board keeps the change), answers with the failure `?demo=` asks for. */
export function mockWriter(mode: QnMockWrite): QnWriter {
  let n = 0;
  const fail = (): WriteOutcome | null => (mode === 'failsave' ? { ok: false, kind: 'failed', message: ERR_SAVE } : mode === 'timeout' ? { ok: false, kind: 'timeout', message: '' } : null);
  return {
    async edit() {
      if (mode === 'conflict') return { ok: false, kind: 'conflict', message: '' };
      return fail() ?? { ok: true };
    },
    async add() {
      return fail() ?? { ok: true, id: `mock-new-${++n}` };
    },
    async retryAdd() {
      return fail() ?? { ok: true, id: `mock-new-${++n}` };
    },
    async remove() {
      return fail() ?? { ok: true };
    },
    async undoAdd() {
      return fail() ?? { ok: true };
    },
    async move(_id, moves) {
      const f = fail();
      return f ? { ...f, done: 0 } : { ok: true, done: moves.length };
    },
    async starter() {
      return fail() ?? { ok: true };
    },
  };
}
