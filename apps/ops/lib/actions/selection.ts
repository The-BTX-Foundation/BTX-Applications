'use server';

// Write actions for Scholarships > Selection: record an award (the main one, or any number of extra awards), undo it,
// send the agenda, and release the decisions to applicants.
//
// Mock mode: kept in memory (mock/selection.ts, selectionStore) for the life of the server process.
// Live mode, as the signed-in person (admin and board may write awards; the database rules decide):
//   - recordAward (tested live 2026-10-12 on the local stack: main and extra, a second main refused, a second award
//     for the same applicant refused) inserts a `scholarship_awards` row (cycle_id, application_id, award_name,
//     amount_cents, kind 'main' | 'extra', decision_note); an extra award is checked first (lib/award-input.ts: a name of
//     1 to 120 characters, $1 to $100,000) and refused once the cycle's decisions are released; the trigger award_steps_create() then makes its five
//     awardee steps. decided_by defaults to auth.uid(). Any submitted applicant can be chosen (the board decides; the
//     ranking is information only). One award per application (unique application_id), and one main award per cycle
//     (checked here: the table has no rule for it).
//   - undoAward (tested live 2026-10-12 on the local stack: undone, and refused after the letter step is ticked) deletes that row (its award_steps go with it), only until the award letter is ticked.
//   - releaseDecisions (tested live 2026-10-12 on the local stack on a separate draft cycle: refused for board, refused
//     before the main award, stamped once, repeat answers with the same time) sets cycles.decisions_released_at (admins only, main award first, idempotent;
//     the rule is lib/release.ts). The Selection page's "Release decisions" button calls releaseAndNotify(), which releases
//     and then sends the "you won" / "not picked" emails.
//   - resendDecisionEmails ("Send the K that didn't go", admins only) sends only the decision emails that did not go, for
//     the current cycle once released (the rule is lib/release-resend.ts; "never twice" is lib/email/send.ts).
//   - "Send the agenda" is hidden until email is set up (O8): live mode answers that it is not connected instead of
//     guessing.
import { hasSupabaseEnv } from '@btx/data';
import { db, publishedCycle, whoAmI } from '../sch-live';
import { releaseDecisionsWith, type ReleaseResult } from '../release';
import { resendDecisionEmailsWith, type ResendAnswer } from '../release-resend';
import { emailOutcome, type EmailOutcome } from '../release-copy';
import { sendDecisionEmails } from '../email/send';
import { addRefusal, checkExtraAward } from '../award-input';
import { selectionStore } from '@/mock/selection';

type Result = { ok: boolean; message: string; id?: string };

export async function recordAward(input: { cycleId: string | null; applicationId: string; code: string; name: string; kind: 'main' | 'extra'; awardName: string; amountCents: number; note: string }): Promise<Result> {
  let awardName = input.awardName;
  if (input.kind === 'extra') {
    const check = checkExtraAward(input);
    if (!check.ok) return { ok: false, message: check.message };
    awardName = check.awardName;
  }
  if (!hasSupabaseEnv()) {
    const st = selectionStore();
    if (input.kind === 'extra') {
      const refused = addRefusal(st.releasedAt);
      if (refused) return { ok: false, message: refused };
    }
    if (st.awards.some((a) => a.code === input.code)) return { ok: false, message: 'That applicant already has an award.' };
    if (input.kind === 'main' && st.awards.some((a) => a.kind === 'main')) return { ok: false, message: 'The main award is already recorded.' };
    const id = `mock-award-${st.awards.length + 1}`;
    st.awards.push({ id, code: input.code, name: input.name, kind: input.kind, awardName, amountCents: input.amountCents, note: input.note });
    return { ok: true, message: 'Recorded.', id };
  }
  if (!input.cycleId) return { ok: false, message: 'There is no open cycle.' };
  const client = await db();
  if (input.kind === 'extra') {
    const cycle = await client.from('cycles').select('decisions_released_at').eq('id', input.cycleId).maybeSingle();
    if (cycle.error) return { ok: false, message: "That didn't save. Try again." };
    const refused = addRefusal((cycle.data as { decisions_released_at: string | null } | null)?.decisions_released_at ?? null);
    if (refused) return { ok: false, message: refused };
  }
  if (input.kind === 'main') {
    const existing = await client.from('scholarship_awards').select('id').eq('cycle_id', input.cycleId).eq('kind', 'main').limit(1);
    if (existing.error) return { ok: false, message: "That didn't save. Try again." };
    if ((existing.data ?? []).length > 0) return { ok: false, message: 'The main award is already recorded.' };
  }
  const { data, error } = await client
    .from('scholarship_awards')
    .insert({ cycle_id: input.cycleId, application_id: input.applicationId, award_name: awardName, amount_cents: input.amountCents, kind: input.kind, decision_note: input.note.slice(0, 2000) })
    .select('id')
    .single();
  if (error || !data) {
    const dup = error?.code === '23505';
    return { ok: false, message: dup ? 'That applicant already has an award.' : error?.code === '42501' ? 'Only board members can record awards.' : "That didn't save. Try again." };
  }
  return { ok: true, message: 'Recorded.', id: (data as { id: string }).id };
}

export async function undoAward(awardId: string): Promise<Result> {
  if (!hasSupabaseEnv()) {
    const st = selectionStore();
    st.awards = st.awards.filter((a) => a.id !== awardId);
    return { ok: true, message: 'Undone.' };
  }
  const client = await db();
  // Once decisions are released the student has been told, so the award stays (her Portal result would change).
  const award = await client.from('scholarship_awards').select('cycle_id').eq('id', awardId).maybeSingle();
  const cycleId = (award.data as { cycle_id?: string } | null)?.cycle_id;
  if (cycleId) {
    const cycle = await client.from('cycles').select('decisions_released_at').eq('id', cycleId).maybeSingle();
    if ((cycle.data as { decisions_released_at?: string | null } | null)?.decisions_released_at) {
      return { ok: false, message: 'Decisions have gone out, so this award can no longer be undone here.' };
    }
  }
  // "Undo until the letter goes out": refuse once step 1 (award letter sent) is ticked.
  const letter = await client.from('award_steps').select('done_at').eq('award_id', awardId).eq('step', 1).maybeSingle();
  if (letter.error) return { ok: false, message: "That didn't undo. Try again." };
  if ((letter.data as { done_at: string | null } | null)?.done_at) return { ok: false, message: 'The award letter has gone out, so this award can no longer be undone here.' };
  const { data, error } = await client.from('scholarship_awards').delete().eq('id', awardId).select('id');
  if (error) return { ok: false, message: error.code === '23503' ? 'Funds were already sent for this award, so it can no longer be undone.' : "That didn't undo. Try again." };
  if ((data ?? []).length === 0) return { ok: false, message: 'That award was not found.' };
  return { ok: true, message: 'Undone.' };
}

export async function sendAgenda(): Promise<Result> {
  if (!hasSupabaseEnv()) {
    selectionStore().agendaSent = true;
    return { ok: true, message: 'Agenda sent to the board.' };
  }
  return { ok: false, message: 'Sending is not connected yet.' };
}

/** Releases the cycle's decisions to applicants (admins only, once the main award is recorded; safe to repeat). */
export async function releaseDecisions(cycleId: string): Promise<ReleaseResult> {
  if (!hasSupabaseEnv()) {
    const st = selectionStore();
    return releaseDecisionsWith(
      {
        role: async () => 'admin',
        releasedAt: async () => st.releasedAt,
        hasMainAward: async () => st.awards.some((a) => a.kind === 'main'),
        stamp: async (_id, at) => (st.releasedAt ? null : (st.releasedAt = at)),
      },
      cycleId || 'mock-cycle',
    );
  }
  const client = await db();
  try {
    return await releaseDecisionsWith(
      {
        role: async () => (await whoAmI(client))?.role ?? null,
        releasedAt: async (id) => {
          const { data, error } = await client.from('cycles').select('decisions_released_at').eq('id', id).maybeSingle();
          if (error) throw error;
          return data ? ((data as { decisions_released_at: string | null }).decisions_released_at ?? null) : undefined;
        },
        hasMainAward: async (id) => {
          const { data, error } = await client.from('scholarship_awards').select('id').eq('cycle_id', id).eq('kind', 'main').limit(1);
          if (error) throw error;
          return (data ?? []).length > 0;
        },
        stamp: async (id, at) => {
          const { data, error } = await client.from('cycles').update({ decisions_released_at: at }).eq('id', id).is('decisions_released_at', null).select('decisions_released_at');
          if (error) throw error;
          return ((data ?? []) as { decisions_released_at: string }[])[0]?.decisions_released_at ?? null;
        },
      },
      cycleId,
    );
  } catch {
    return { ok: false, message: "Decisions weren't released. Try again." };
  }
}

/** What the "Release decisions" button gets back: when it was released and what happened to the emails. */
export type ReleaseAndNotify = { ok: true; releasedAt: string; already: boolean; emails: EmailOutcome } | { ok: false; message: string };

/**
 * Releases the decisions, then sends the decision emails (once each: the send is safe to repeat). Mock mode has no email
 * service, so it releases in memory and says no emails went out.
 */
export async function releaseAndNotify(cycleId: string): Promise<ReleaseAndNotify> {
  const released = await releaseDecisions(cycleId);
  if (!released.ok) return { ok: false, message: released.message };
  if (!hasSupabaseEnv()) return { ok: true, releasedAt: released.releasedAt, already: released.already, emails: { state: 'not-configured' } };
  try {
    const sent = await sendDecisionEmails(cycleId);
    return { ok: true, releasedAt: released.releasedAt, already: released.already, emails: emailOutcome(sent) };
  } catch {
    // The sender catches every per-student step, so a throw here comes from a read before any email: none went out.
    console.error('[selection] decision emails failed before sending', { table: 'email_log', code: 'unknown' });
    return { ok: true, releasedAt: released.releasedAt, already: released.already, emails: { state: 'failed' } };
  }
}

/**
 * "Send the K that didn't go" (admins only): for the current cycle's released decisions, sends only to applicants with no
 * confirmed email, through the same sender as the release. Refuses anyone but an admin (read on the server), any other
 * cycle, and decisions that are not released. Mock mode has no email service.
 */
export async function resendDecisionEmails(cycleId: string): Promise<ResendAnswer> {
  if (!hasSupabaseEnv()) return { ok: true, emails: { state: 'not-configured' } };
  const client = await db();
  try {
    return await resendDecisionEmailsWith(
      {
        role: async () => (await whoAmI(client))?.role ?? null,
        currentCycle: async () => publishedCycle(client),
        send: (id) => sendDecisionEmails(id, {}, { retryStale: true }),
      },
      cycleId,
    );
  } catch {
    // A read failed before any email was sent (the sender never throws once sending starts).
    console.error('[selection] resend failed before sending', { table: 'cycles', code: 'unknown' });
    return { ok: false, message: "No emails went out. Try again." };
  }
}
