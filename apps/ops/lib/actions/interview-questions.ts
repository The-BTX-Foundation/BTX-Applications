'use server';

// Write actions for the interview questions page (admins with admin rights; every board member reads). Each one runs as
// the signed-in person, so the database's row-level security applies. In mock mode (no Supabase env) the actions
// succeed and the page keeps the change in its own state, like the Figma preview.
//
// The server decides which cycle the page is on: the same picker as the page's loader (lib/questions-db.ts
// sessionQnReader.cycle, the newest published cycle). A save for any other cycle, and a removal or move of a question
// from any other cycle, is refused, whatever id the browser sent.
import { hasSupabaseEnv } from '@btx/data';
import { sessionClient } from '../supabase-server';
import type { Db } from '../pairing-db';
import { sessionQnReader } from '../questions-db';
import { deleteQuestion, QUESTION_OTHER_CYCLE, reorderQuestion, saveQuestion, seedStarterQuestions } from '../interview-flow-db';

/** An action's answer. `code` marks the "changed or gone" refusals the page treats as their own results. */
type Msg = { ok: boolean; message: string; code?: 'changed' | 'gone' | 'other_cycle' };
const db = async () => (await sessionClient()) as unknown as Db;
const FAILED = "That didn't save. Try again.";

// The id of the cycle the Questions page is on now (null when none is published). Throws when the read fails.
async function pageCycleId(): Promise<string | null> {
  const c = await sessionQnReader.cycle();
  return c ? String(c.id) : null;
}

/**
 * Adds a question (no `id`) at the end of its group, or changes one's text. Returns the question's id.
 * `newId`: the id the browser made for an add (a retry of the same add sends it again; the server never makes a twin).
 * `expectedText`: for an edit, the words the page last read; when the question no longer holds them nothing is written
 * and the answer has code `changed` (or `gone`).
 */
export async function saveInterviewQuestion(
  cycleId: string,
  q: { id?: string; newId?: string; criterionKey: string | null; text: string; expectedText?: string },
): Promise<Msg & { id?: string }> {
  const text = q.text.trim();
  if (text === '') return { ok: false, message: 'Write the question first.' };
  if (text.length > 500) return { ok: false, message: 'Keep the question under 500 characters.' };
  if (!hasSupabaseEnv()) return { ok: true, message: 'Saved.', id: q.id ?? q.newId };
  try {
    if ((await pageCycleId()) !== cycleId) return { ok: false, message: QUESTION_OTHER_CYCLE, code: 'other_cycle' };
    const r = await saveQuestion(await db(), cycleId, { ...q, text });
    return r.ok ? { ok: true, message: 'Saved.', id: r.id } : r;
  } catch {
    return { ok: false, message: FAILED };
  }
}

/** Removes a question of the current cycle (a question of another cycle is refused, not removed). */
export async function removeInterviewQuestion(id: string): Promise<Msg> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Removed.' };
  try {
    const cycleId = await pageCycleId();
    if (!cycleId) return { ok: false, message: QUESTION_OTHER_CYCLE, code: 'other_cycle' };
    const r = await deleteQuestion(await db(), id, cycleId);
    return r.ok ? { ok: true, message: 'Removed.' } : r;
  } catch {
    return { ok: false, message: FAILED };
  }
}

/** Moves a question one place up or down inside its group. */
export async function moveInterviewQuestion(id: string, direction: 'up' | 'down'): Promise<Msg> {
  return reorderInterviewQuestion(id, direction === 'up' ? -1 : 1);
}

/**
 * Moves a question `steps` places inside its group (negative = up) in one write (a drag is one call, never a run of
 * separate moves). Before the reorder migration is applied it falls back to one-place moves on the server.
 */
export async function reorderInterviewQuestion(id: string, steps: number): Promise<Msg> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Moved.' };
  try {
    const cycleId = await pageCycleId();
    if (!cycleId) return { ok: false, message: QUESTION_OTHER_CYCLE, code: 'other_cycle' };
    const r = await reorderQuestion(await db(), id, steps, cycleId);
    return r.ok ? { ok: true, message: 'Moved.' } : r;
  } catch {
    return { ok: false, message: FAILED };
  }
}

/**
 * "Use the starter questions": adds the 12 starter questions when the cycle has none. `added` is how many the database
 * added, or null when it did not say (an older database function): the page then counts from its own reads.
 */
export async function addStarterQuestions(cycleId: string): Promise<Msg & { added?: number | null }> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Added the starter questions.' };
  try {
    // Only the cycle the page is on: any other id from the browser is refused before anything is added.
    if ((await pageCycleId()) !== cycleId) return { ok: false, message: QUESTION_OTHER_CYCLE, code: 'other_cycle' };
    const r = await seedStarterQuestions(await db(), cycleId);
    if (!r.ok) return r;
    return { ok: true, message: r.added === 0 ? 'This cycle already has questions.' : 'Added the starter questions.', added: r.added };
  } catch {
    return { ok: false, message: FAILED };
  }
}
