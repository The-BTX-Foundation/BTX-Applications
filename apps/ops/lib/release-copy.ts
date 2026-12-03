// The words on the Selection page's "Release decisions" steps (the ready card, the confirm step and the after state),
// kept apart from the screen so the unit tests (tests/release-copy.test.ts) can check them.
import type { BatchResult } from './email/send';

/**
 * What happened to the decision emails. `sent`: real counts for the whole cycle: `sent` now, `skipped` sent earlier,
 * `failed` not sent (their application ids in `failedIds`, never names), `inProgress` being sent by another run right now,
 * `unsure` can't be confirmed and won't be sent again. `failed` (state): nothing was sent and the counts are unknown.
 * `unchecked`: the page could not read the email log (never shown as zero).
 */
export type EmailOutcome =
  | { state: 'sent'; sent: number; skipped: number; failed: number; failedIds: string[]; unsure: number; inProgress: number }
  | { state: 'not-configured' }
  | { state: 'failed' }
  | { state: 'unchecked' };

/** Turns the email batch's answer into what the page tells the board. Never claims emails went out when they did not. */
export function emailOutcome(r: BatchResult): EmailOutcome {
  if (!r.ok) return r.reason === 'no-service-key' ? { state: 'not-configured' } : { state: 'failed' };
  if (r.notConfigured) return { state: 'not-configured' };
  const failedIds = r.failedIds ?? [];
  return { state: 'sent', sent: r.sent, skipped: r.skipped, failed: Math.max(r.failed, failedIds.length), failedIds, unsure: r.unsure ?? 0, inProgress: r.inProgress ?? 0 };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** How many decision emails did not go and can be sent now: the count on "Send the K that didn't go" (0 hides it). */
export const unsentCount = (o: EmailOutcome | null): number => (o?.state === 'sent' ? o.failed : 0);

/**
 * The line under "Released ...", true for each case: all sent; N of M sent and K didn't (or are still sending); none
 * sent. Emails sent in an earlier run count as sent. Tries that can't be confirmed are named on their own.
 */
export function emailLine(o: EmailOutcome): string {
  if (o.state === 'not-configured') return "Email isn't set up here, so no emails went out.";
  if (o.state === 'failed') return "Decisions are out, but the emails didn't send.";
  if (o.state === 'unchecked') return "Couldn't check the emails. Reload the page to check.";
  const done = o.sent + o.skipped;
  const total = done + o.failed + o.unsure + o.inProgress;
  if (total === 0) return 'No emails to send.';
  if (done === total) return total === 1 ? 'The email was sent.' : `All ${total} emails sent.`;
  if (done === 0 && o.failed === total) return total === 1 ? "The email didn't send." : `None of the ${total} emails sent.`;
  const didnt = o.failed > 0 ? ` ${o.failed} didn't.` : '';
  const sending = o.inProgress > 0 ? ` ${o.inProgress} ${o.inProgress === 1 ? 'is' : 'are'} still sending.` : '';
  const unsure = o.unsure > 0 ? ` ${o.unsure} couldn't be confirmed.` : '';
  return `${done} of ${plural(total, 'email', 'emails')} sent.${didnt}${sending}${unsure}`;
}

/** The resend button's words: "Send the 3 that didn't go" ("Send the 1 that didn't go"). */
export const resendLabel = (k: number) => `Send the ${k} that didn't go`;

/** The resend confirm's heading. */
export const resendTitle = (k: number) => `Send ${plural(k, 'decision email', 'decision emails')}?`;

/**
 * What the release covers. The card says "1 Legacy Scholarship, 2 extra awards, 15 not picked"; the confirm step says
 * "1 won the Legacy Scholarship, 2 extra awards, 15 not picked" (won: true). Extra awards are left out when there are none.
 */
export function releaseCounts(i: { total: number; mainName: string; extras: number; recorded: number; won?: boolean }): string {
  const notPicked = Math.max(0, i.total - i.recorded);
  const parts = [i.won ? `1 won the ${i.mainName} Scholarship` : `1 ${i.mainName} Scholarship`];
  if (i.extras > 0) parts.push(plural(i.extras, 'extra award', 'extra awards'));
  parts.push(`${notPicked} not picked`);
  return parts.join(', ');
}

/** The confirm step's heading. */
export const releaseTitle = (total: number) => `Release decisions to ${plural(total, 'applicant', 'applicants')}?`;

/** The confirm step's body: who gets what, what students see, and that it cannot be undone. */
export const releaseBody = (counts: string) => `${counts}. Students see their result in the Portal and get an email. This can't be undone.`;

/** "Mon Nov 23, 9:00 AM" in Eastern time, for "Released ...". */
export function releasedWhen(iso: string): string {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' }).format(d).replace(',', '');
  const time = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(d);
  return `${day}, ${time}`;
}
