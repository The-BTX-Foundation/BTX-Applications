// Where each applicant's decision email stands, read from email_log rows. Pure (no database, no email service), so the
// sender (lib/email/send.ts) and the Selection page's loader (lib/selection-live.ts) use the same rules and the tests
// check them directly.
//
// resend_id holds Resend's id once a send is confirmed, or one of the markers below, or null while the first try runs.
// sent_at is when the row was first claimed (just before the first try) and never changes afterwards.
import type { ClaimLogRow } from './store';

/** How long an unconfirmed claim is left alone: the run that made it may still be sending. */
export const STALE_MS = 10 * 60 * 1000;
/** Resend keeps an Idempotency-Key for 24 hours; an unconfirmed claim is retried only within 23 hours of its first try. */
export const RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
/** resend_id for an email Resend accepted without giving back an id (still confirmed sent). */
export const SENT_NO_ID = 'sent-no-id';
/** resend_id while a retry runs: "retry:<when it started>". */
export const RETRY_MARK = 'retry:';
/** resend_id after a try that ended without a confirmed send: "unsure:<when>". */
export const UNSURE_MARK = 'unsure:';

/**
 * What an email_log row means for a decision email at `now`:
 *   sent    confirmed (a Resend id, or SENT_NO_ID): never sent again.
 *   busy    a try started under 10 minutes ago and has not finished: leave it alone.
 *   retry   unconfirmed and safe to retry with the same key: the try ended unsure, or started over 10 minutes ago and never
 *           finished (the run died), and the first try is under 23 hours old.
 *   unsure  unconfirmed and too old to retry safely (Resend may have forgotten the key): never sent again.
 * An unreadable time never allows a retry.
 */
export function claimState(row: Pick<ClaimLogRow, 'resend_id' | 'sent_at'>, now: Date): 'sent' | 'busy' | 'retry' | 'unsure' {
  const r = row.resend_id;
  if (r && !r.startsWith(RETRY_MARK) && !r.startsWith(UNSURE_MARK)) return 'sent';
  const first = Date.parse(row.sent_at);
  if (Number.isNaN(first) || now.getTime() - first > RETRY_WINDOW_MS) return 'unsure';
  if (r?.startsWith(UNSURE_MARK)) return 'retry';
  // No Resend id yet: the first try (since sent_at) or a retry (since its own mark) is still running, or died.
  const since = r ? Date.parse(r.slice(RETRY_MARK.length)) : first;
  if (Number.isNaN(since)) return 'unsure';
  return now.getTime() - since >= STALE_MS ? 'retry' : 'busy';
}

/** One applicant's decision email: the kind the awards call for, and where it stands. */
export type DecisionState = {
  applicationId: string;
  kind: 'won' | 'not-picked';
  /** todo: no row yet. kind-changed: a row of the OTHER decision kind exists, so this kind is never sent. */
  state: 'todo' | 'sent' | 'busy' | 'retry' | 'unsure' | 'kind-changed';
  /** The row of this kind, when there is one. */
  row?: ClaimLogRow;
};

/**
 * Each applicant's decision email. `winners`: application ids holding an award. An applicant with a row of the other
 * decision kind (in any state) is 'kind-changed': the award changed after an email may have gone out, and a second,
 * contradictory email must never follow.
 */
export function decisionStates(applicationIds: string[], winners: Set<string>, rows: ClaimLogRow[], now: Date): DecisionState[] {
  const by = new Map(rows.map((r) => [`${r.kind}:${r.application_id}`, r]));
  return applicationIds.map((applicationId) => {
    const kind = winners.has(applicationId) ? 'won' : 'not-picked';
    const other = kind === 'won' ? 'not-picked' : 'won';
    if (by.has(`${other}:${applicationId}`)) return { applicationId, kind, state: 'kind-changed' };
    const row = by.get(`${kind}:${applicationId}`);
    if (!row) return { applicationId, kind, state: 'todo' };
    return { applicationId, kind, state: claimState(row, now), row };
  });
}

/** The page's counts from those states: sent, didn't go (missing or retryable; ids only), still sending, couldn't confirm. */
export function decisionCounts(states: DecisionState[]): { sent: number; failedIds: string[]; inProgress: number; unsure: number } {
  const out = { sent: 0, failedIds: [] as string[], inProgress: 0, unsure: 0 };
  for (const s of states) {
    if (s.state === 'sent') out.sent += 1;
    else if (s.state === 'busy') out.inProgress += 1;
    else if (s.state === 'unsure' || s.state === 'kind-changed') out.unsure += 1;
    else out.failedIds.push(s.applicationId);
  }
  return out;
}
