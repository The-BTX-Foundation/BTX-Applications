// "Send the ones that didn't go": the rule behind the server action resendDecisionEmails() (lib/actions/selection.ts),
// kept apart from the database so tests/release-resend.test.ts can check it with stand-ins.
//
// The rule: only an admin (the server's own reading of the signed-in person, never the browser's word); only the current
// cycle (the newest published one); only once its decisions are released. Then it runs the same decision sender as the
// release (lib/email/send.ts) with retryStale, which sends only to applicants with no confirmed email: no log row, a
// failed try, or a claim left unconfirmed by a run that died. Everyone already emailed is skipped.
import type { BatchResult } from './email/send';
import { emailOutcome, type EmailOutcome } from './release-copy';

export type ResendDeps = {
  /** The signed-in person's role (app_metadata.role, read on the server), or null when nobody is signed in. */
  role: () => Promise<string | null>;
  /** The current cycle (newest published), or null when there is none. Throws when it can't be read. */
  currentCycle: () => Promise<{ id: string; decisions_released_at: string | null } | null>;
  /** Sends the decision emails that did not go for this cycle (sendDecisionEmails with retryStale). */
  send: (cycleId: string) => Promise<BatchResult>;
};

/** What the "Send the K that didn't go" button gets back. */
export type ResendAnswer = { ok: true; emails: EmailOutcome } | { ok: false; message: string };

/** Checks who is asking and for which cycle, then sends only the decision emails that did not go. */
export async function resendDecisionEmailsWith(deps: ResendDeps, cycleId: string, now: Date = new Date()): Promise<ResendAnswer> {
  if (!cycleId) return { ok: false, message: 'No cycle to send for.' };
  if ((await deps.role()) !== 'admin') return { ok: false, message: 'Only a board member with admin rights can send decisions.' };
  const current = await deps.currentCycle();
  // Another cycle (an old one, or a draft) never gets decision emails from here.
  if (!current || current.id !== cycleId) return { ok: false, message: 'Emails can only be sent for the current cycle.' };
  const at = current.decisions_released_at ? Date.parse(current.decisions_released_at) : NaN;
  if (Number.isNaN(at) || at > now.getTime()) return { ok: false, message: "Decisions aren't released, so no emails went out." };
  const r = await deps.send(cycleId);
  if (!r.ok && r.reason === 'not-admin') return { ok: false, message: 'Only a board member with admin rights can send decisions.' };
  if (!r.ok && r.reason === 'not-released') return { ok: false, message: "Decisions aren't released, so no emails went out." };
  return { ok: true, emails: emailOutcome(r) };
}
