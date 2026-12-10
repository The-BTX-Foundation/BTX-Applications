// Email sending for the Ops Hub. SERVER ONLY and ADMIN ONLY: every function checks that the caller is signed in as an
// admin, then uses the service role key to read applicant addresses. Nothing here is wired to a screen yet.
//
// Env: RESEND_API_KEY, OPS_EMAIL_FROM (the from-address), SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SUPABASE_URL,
// OPS_HUB_URL (staff invite link), PORTAL_URL (links in applicant emails; defaults to the live Portal).
// Without RESEND_API_KEY or OPS_EMAIL_FROM nothing is sent: the functions log what they would have sent and report it
// as "not configured" (and write nothing to email_log).
//
// "Never twice": before each send the function reserves a (kind, application) row in email_log. The table's unique
// index makes that atomic, so two admins clicking at once, or a retry, cannot send the same email twice. If the send
// fails the reservation is given back so a later run can try again.
//
// Decision emails ("you won" / "not picked") are stricter, because a student must never get the same decision twice:
//   - One student's failure never stops the rest (every step per student is caught and logged without personal data).
//   - Resend accepted the email but the log row could not be updated: it counts as SENT, never failed.
//   - A failed send is given back (row deleted) only when Resend refused that very request (a 4xx other than 409) or
//     email is not set up. Any other failure (no answer, 5xx, 409) may have gone out, so the row is kept and marked
//     "unsure:<when>" instead.
//   - Every try for one student and kind uses the same Resend Idempotency-Key (`<kind>-<application id>`), so Resend
//     itself drops a repeat of a request it already took. Resend keeps a key for 24 hours, so an unconfirmed row is
//     retried only while it is under 23 hours old (claimState below); after that it is reported as "couldn't confirm"
//     and never sent again by the app.
//   - Only the admin's "send the ones that didn't go" (retryStale) retries unconfirmed rows: a row with no Resend id
//     older than 10 minutes (the run that claimed it died), or one marked unsure. It takes the row over first with a
//     compare-and-set on resend_id ("retry:<when>"), so two runs never retry the same row.
import {
  bookHtml,
  bookSubject,
  bookText,
  emailDay,
  emailLongDay,
  formatMoney,
  isMainAwardName,
  notPickedHtml,
  notPickedSubject,
  notPickedText,
  sendMail,
  staffInviteHtml,
  staffInviteSubject,
  staffInviteText,
  wonHtml,
  wonSubject,
  wonText,
  type Mail,
  type SendResult,
} from '@btx/emails';
import { roleInEmail, type StaffRole, isStaffRole } from '../role';
import type { ApplicantRow, AwardRow, EmailKind, EmailStore } from './store';
import { bookByDate, bookingClosedOn } from './booking-deadline';
import { RETRY_MARK, SENT_NO_ID, UNSURE_MARK, decisionStates } from './decision-state';

export { claimState, RETRY_WINDOW_MS, SENT_NO_ID, STALE_MS } from './decision-state';

export const HELP_EMAIL = 'info@thebtxfoundation.org';
const DEFAULT_PORTAL_URL = 'https://apply.thebtxfoundation.org';
const BATCH_GAP_MS = 10 * 60 * 1000;

export type BatchResult =
  | {
      ok: true;
      kind: 'book' | 'decisions';
      /** Emails really sent. */
      sent: number;
      /** Applicants left out because they were already emailed, or (booking invites) already hold a booking. */
      skipped: number;
      /** Sends that failed; they can be retried by running the function again. */
      failed: number;
      /** True when no email service is set up on this server: nothing was sent, nothing was logged. */
      notConfigured: boolean;
      /** When the run finished (ISO). */
      at: string;
      /** Decision emails only: how many were "you won" and how many "not picked". */
      won?: number;
      notPicked?: number;
      /** Decision emails only: the applications whose email did not go (failed now, or waiting for a retry). Ids, never names. */
      failedIds?: string[];
      /**
       * Decision emails only: never sent again by the app because they can't be confirmed: an unconfirmed try over 23
       * hours old, or a decision that changed after an email of the other kind was logged.
       */
      unsure?: number;
      /** Decision emails only: another run is sending these right now (a claim under 10 minutes old, or one it just took). */
      inProgress?: number;
    }
  | { ok: false; reason: 'not-admin' | 'no-cycle' | 'not-released' | 'no-interview-end' | 'no-service-key' }
  /** Booking has closed (invites only): `closedOn` is the Eastern day it closed ("Nov 13"). */
  | { ok: false; reason: 'booking-closed'; closedOn: string };

export type InviteResult = { ok: true; sent: boolean; reason?: string } | { ok: false; reason: 'not-admin' | 'bad-input' | 'no-ops-url' | 'no-service-key' };

// Everything the functions touch outside their own logic, replaceable in tests.
export type Deps = {
  store?: EmailStore;
  isAdmin?: () => Promise<boolean>;
  send?: (mail: Mail, from: string | undefined) => Promise<SendResult>;
  now?: () => Date;
  /** Milliseconds to wait between real sends (Resend allows about two a second). */
  pauseMs?: number;
  portalUrl?: string;
  opsUrl?: string;
  from?: string;
};

export async function defaultIsAdmin(): Promise<boolean> {
  const { sessionClient } = await import('../supabase-server');
  const client = await sessionClient();
  const { data } = await client.auth.getUser();
  return data.user?.app_metadata?.role === 'admin';
}

async function defaultStore(): Promise<EmailStore | null> {
  const { createServiceClient } = await import('@btx/data/server');
  const db = createServiceClient();
  if (!db) return null;
  const { supabaseStore } = await import('./store');
  return supabaseStore(db);
}

const wait = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
const firstName = (a: ApplicantRow) => (a.full_name ?? '').trim().split(/\s+/)[0] || 'there';

/** The Resend Idempotency-Key: the same for every try of one kind to one application, so Resend drops a repeat. */
export const emailKey = (kind: EmailKind, applicationId: string) => `${kind}-${applicationId}`;

// True when Resend's answer proves it did not take this request (or nothing could be sent): safe to give the claim back.
function definitelyNotSent(reason: string | undefined): boolean {
  if (reason === 'not-configured' || reason === 'outbox') return true;
  const m = /^resend-(\d{3})$/.exec(reason ?? '');
  return Boolean(m && m[1].startsWith('4') && m[1] !== '409');
}

// Runs one bookkeeping write, up to three tries; a write that still fails is logged (no personal data). True when it saved.
async function bookkeep(step: string, write: () => Promise<unknown>): Promise<boolean> {
  for (let i = 0; i < 3; i += 1) {
    try {
      await write();
      return true;
    } catch {
      // tried again below
    }
  }
  console.error('[email] log row not updated', { table: 'email_log', step });
  return false;
}

/** One email to send. `retry`: take over this unconfirmed claim (resend_id still `prev`) instead of claiming a new row. */
type Plan = { applicant: ApplicantRow; kind: EmailKind; mail: Mail; retry?: { claimId: string; prev: string | null } };

type RunDeps = Required<Pick<Deps, 'send' | 'pauseMs'>> & { store: EmailStore; from: string | undefined; now: () => Date };

// Sends one planned email: claim (or take over), send, record. Never throws.
//   'busy'     the row was taken first by another run (the unique index, or a lost take-over): nothing sent here.
//   'failed'   nothing confirmed sent; the claim is given back (Resend refused this request) or kept and marked unsure
//              (`keepUnsure`: decision emails, whose failure may still have gone out).
async function sendOne(cycleId: string, plan: Plan, d: RunDeps, keepUnsure: boolean): Promise<'sent' | 'busy' | 'failed' | 'not-configured'> {
  const { applicant, kind, mail, retry } = plan;
  let claim: string;
  try {
    if (retry) {
      // Compare-and-set: only the run that changes resend_id from what it read may retry this row.
      const took = await d.store.swapResendId(retry.claimId, retry.prev, `${RETRY_MARK}${d.now().toISOString()}`);
      if (!took) return 'busy';
      claim = retry.claimId;
    } else {
      const c = await d.store.claim({ kind, cycle_id: cycleId, application_id: applicant.id, to_address: applicant.terpmail });
      if (!c) return 'busy';
      claim = c;
    }
  } catch {
    console.error('[email] claim failed', { table: 'email_log', kind });
    return 'failed';
  }
  let result: SendResult;
  try {
    result = await d.send({ ...mail, idempotencyKey: emailKey(kind, applicant.id) }, d.from);
  } catch {
    // sendMail never throws; a stand-in that does is treated as "may have gone out".
    result = { sent: false, reason: 'threw' };
  }
  if (result.sent) {
    // Resend took it: SENT, whatever happens to the bookkeeping write below.
    await bookkeep('sent', () => d.store.setResendId(claim, result.id || SENT_NO_ID));
    return 'sent';
  }
  // A retry never gives its row back: an earlier try may have gone out, and only the kept row stops a later send.
  if (!keepUnsure || (!retry && definitelyNotSent(result.reason))) {
    // A claim that could not be given back blocks every later run for this student: the admin must see it as failed.
    if (!(await bookkeep('give back', () => d.store.release(claim)))) return 'failed';
  } else await bookkeep('unsure', () => d.store.setResendId(claim, `${UNSURE_MARK}${d.now().toISOString()}`));
  return result.reason === 'not-configured' ? 'not-configured' : 'failed';
}

// Sends each planned email in turn (one student's failure never stops the rest), pausing between real sends.
async function run(cycleId: string, plans: Plan[], d: RunDeps, keepUnsure = false) {
  let sent = 0;
  let busy = 0;
  let failed = 0;
  let notConfigured = false;
  let won = 0;
  let notPicked = 0;
  const failedIds: string[] = [];
  for (const plan of plans) {
    const r = await sendOne(cycleId, plan, d, keepUnsure);
    if (r === 'busy') {
      busy += 1;
      continue;
    }
    if (r === 'sent') {
      sent += 1;
      if (plan.kind === 'won') won += 1;
      if (plan.kind === 'not-picked') notPicked += 1;
    } else if (r === 'not-configured') {
      // Nothing reached Resend: no pause needed.
      notConfigured = true;
      continue;
    } else {
      failed += 1;
      failedIds.push(plan.applicant.id);
    }
    await wait(d.pauseMs);
  }
  return { sent, busy, failed, notConfigured, won, notPicked, failedIds };
}

async function setup(d: Deps) {
  const isAdmin = d.isAdmin ?? defaultIsAdmin;
  if (!(await isAdmin())) return { ok: false as const, error: 'not-admin' as const };
  const store = d.store ?? (await defaultStore());
  if (!store) return { ok: false as const, error: 'no-service-key' as const };
  return {
    ok: true as const,
    store,
    send: d.send ?? sendMail,
    now: d.now ?? (() => new Date()),
    pauseMs: d.pauseMs ?? 550,
    from: d.from ?? process.env.OPS_EMAIL_FROM,
    origin: (d.portalUrl ?? process.env.PORTAL_URL ?? DEFAULT_PORTAL_URL).replace(/\/+$/, ''),
  };
}

// "Interview times are open" to every submitted applicant of the cycle who holds no booking and was not sent this email.
export async function sendBookingInvites(cycleId: string, deps: Deps = {}): Promise<BatchResult> {
  const s = await setup(deps);
  if (!s.ok) return { ok: false, reason: s.error };
  const cycle = await s.store.cycle(cycleId);
  if (!cycle) return { ok: false, reason: 'no-cycle' };
  if (!cycle.interview_end) return { ok: false, reason: 'no-interview-end' };
  const closesAt = (await s.store.bookingClosesAt?.(cycleId)) ?? null;
  const closedOn = bookingClosedOn(closesAt, s.now());
  const [applicants, booked, already] = await Promise.all([
    s.store.submittedApplicants(cycleId),
    s.store.bookedApplicationIds(cycleId),
    s.store.loggedApplicationIds('book', cycleId),
  ]);
  const award = cycle.award_name ?? 'scholarship';
  // The deadline's Eastern day when one is set, else the interview end date.
  const bookBy = emailDay(bookByDate(cycle.interview_end, closesAt));
  // Booking deadline passed: unbooked students with no free times can no longer book, so only the ones who sent free times
  // (exempt in the database) are emailed; if none qualify, nothing goes out (same rule as remindUnbooked).
  let pool = applicants;
  if (closedOn) {
    const exempt = (await s.store.freeTimesApplicationIds?.(cycleId)) ?? new Set<string>();
    pool = applicants.filter((a) => !booked.has(a.id) && exempt.has(a.id));
    if (pool.length === 0) return { ok: false, reason: 'booking-closed', closedOn };
  }
  const todo = pool.filter((a) => !booked.has(a.id) && !already.has(a.id));
  const plans: Plan[] = todo.map((a) => {
    const input = { firstName: firstName(a), to: a.terpmail, code: a.applicant_code ?? '', term: cycle.term, award, origin: s.origin, helpEmail: HELP_EMAIL, bookBy, pastDeadline: Boolean(closedOn) };
    return { applicant: a, kind: 'book', mail: { to: a.terpmail, subject: bookSubject(input), html: bookHtml(input), text: bookText(input) } };
  });
  const r = await run(cycleId, plans, s);
  return { ok: true, kind: 'book', sent: r.sent, skipped: pool.length - todo.length + r.busy, failed: r.failed, notConfigured: r.notConfigured, at: s.now().toISOString() };
}

// "You won" to award winners and "not picked" to every other submitted applicant, once decisions are released.
// `retryStale` (the admin's "send the ones that didn't go" only): also retry unconfirmed rows that are safe to retry
// (claimState 'retry'), each with its first try's Idempotency-Key. Without it those are counted as failed and left alone.
export async function sendDecisionEmails(cycleId: string, deps: Deps = {}, opts: { retryStale?: boolean } = {}): Promise<BatchResult> {
  const s = await setup(deps);
  if (!s.ok) return { ok: false, reason: s.error };
  const cycle = await s.store.cycle(cycleId);
  if (!cycle) return { ok: false, reason: 'no-cycle' };
  if (!cycle.decisions_released_at || new Date(cycle.decisions_released_at) > s.now()) return { ok: false, reason: 'not-released' };
  const [applicants, awards, logRows, booked] = await Promise.all([
    s.store.submittedApplicants(cycleId),
    s.store.awards(cycleId),
    s.store.claimRows(['won', 'not-picked'], cycleId),
    // Active bookings: an applicant without one never interviewed, so her decline email has no interview wording.
    s.store.bookedApplicationIds(cycleId),
  ]);
  const awardByApp = new Map(awards.map((a) => [a.application_id, a]));
  const states = decisionStates(
    applicants.map((a) => a.id),
    new Set(awardByApp.keys()),
    logRows,
    s.now(),
  );
  // What the longer decision wording needs: how many interviewed, and which awards carry the cycle's own award name.
  const appliedAward = cycle.award_name ?? 'scholarship';
  const interviewedCount = applicants.filter((a) => booked.has(a.id)).length;
  const mainTypeAwards = awards.filter((a) => (a.kind === 'main' ? true : isMainAwardName(a.award_name, appliedAward)));
  const mainAmount = (a: AwardRow) => a.amount_cents ?? cycle.award_amount_cents;
  const awardedTwo = mainTypeAwards.length === 2 && mainAmount(mainTypeAwards[0]) === mainAmount(mainTypeAwards[1]);
  const plans: Plan[] = [];
  let left = 0;
  let unsure = 0;
  let inProgress = 0;
  const waiting: string[] = [];
  for (const [i, a] of applicants.entries()) {
    const st = states[i];
    const w = awardByApp.get(a.id);
    const kind = st.kind;
    let retry: Plan['retry'];
    if (st.state === 'sent') {
      left += 1;
      continue;
    }
    if (st.state === 'busy') {
      // Another run is on it right now.
      inProgress += 1;
      continue;
    }
    if (st.state === 'kind-changed') {
      // The other decision may already have gone out: never send a contradictory second email.
      console.error('[email] decision kind changed after send', { table: 'email_log', kind });
      unsure += 1;
      continue;
    }
    if (st.state === 'unsure') {
      unsure += 1;
      continue;
    }
    if (st.state === 'retry') {
      if (!opts.retryStale) {
        waiting.push(a.id);
        continue;
      }
      retry = { claimId: st.row!.id, prev: st.row!.resend_id };
    }
    const code = a.applicant_code ?? '';
    if (w) {
      const award = w.kind === 'main' ? (cycle.award_name ?? w.award_name) : w.award_name;
      const input = {
        firstName: firstName(a),
        to: a.terpmail,
        code,
        term: cycle.term,
        award,
        appliedAward,
        origin: s.origin,
        helpEmail: HELP_EMAIL,
        amount: formatMoney(w.amount_cents ?? cycle.award_amount_cents),
        photoDue: emailLongDay(cycle.photo_due),
        interviewedCount,
        mainType: w.kind === 'main' || isMainAwardName(award, appliedAward),
        awardedTwo,
        mainAwardCount: mainTypeAwards.length,
      };
      plans.push({ applicant: a, kind, retry, mail: { to: a.terpmail, subject: wonSubject(input), html: wonHtml(input), text: wonText(input) } });
    } else {
      const input = { firstName: firstName(a), to: a.terpmail, code, term: cycle.term, award: appliedAward, origin: s.origin, helpEmail: HELP_EMAIL, interviewed: booked.has(a.id), interviewedCount };
      plans.push({ applicant: a, kind, retry, mail: { to: a.terpmail, subject: notPickedSubject(input), html: notPickedHtml(input), text: notPickedText(input) } });
    }
  }
  const r = await run(cycleId, plans, s, true);
  return {
    ok: true,
    kind: 'decisions',
    sent: r.sent,
    skipped: left,
    failed: r.failed + waiting.length,
    notConfigured: r.notConfigured,
    at: s.now().toISOString(),
    won: r.won,
    notPicked: r.notPicked,
    failedIds: [...r.failedIds, ...waiting],
    unsure,
    inProgress: inProgress + r.busy,
  };
}

// The staff invite. Staff accounts are created elsewhere; this only emails the person.
export async function sendStaffInvite(input: { name: string; email: string; role: StaffRole }, deps: Deps = {}): Promise<InviteResult> {
  const name = (input.name ?? '').trim();
  const email = (input.email ?? '').trim();
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !isStaffRole(input.role)) return { ok: false, reason: 'bad-input' };
  const s = await setup(deps);
  if (!s.ok) return { ok: false, reason: s.error };
  const opsUrl = (deps.opsUrl ?? process.env.OPS_HUB_URL ?? '').replace(/\/+$/, '');
  if (!opsUrl) return { ok: false, reason: 'no-ops-url' };
  const mail = { name, to: email, role: roleInEmail(input.role), opsUrl };
  const result = await s.send({ to: email, subject: staffInviteSubject(mail), html: staffInviteHtml(mail), text: staffInviteText(mail) }, s.from);
  if (result.sent) {
    const claim = await s.store.claim({ kind: 'staff-invite', cycle_id: null, application_id: null, to_address: email });
    if (claim) await s.store.setResendId(claim, result.id ?? null);
  }
  return { ok: true, sent: result.sent, reason: result.reason };
}

// The latest batch of a kind for a cycle: how many went out and when the last one did. A batch is a run of sends with
// no gap longer than ten minutes. Admin only; { count: 0, at: null } when nothing was sent.
export async function lastSent(kind: EmailKind, cycleId: string, deps: Deps = {}): Promise<{ count: number; at: string | null }> {
  const isAdmin = deps.isAdmin ?? defaultIsAdmin;
  if (!(await isAdmin())) return { count: 0, at: null };
  const store = deps.store ?? (await defaultStore());
  if (!store) return { count: 0, at: null };
  const rows = await store.log(kind, cycleId); // newest first
  if (rows.length === 0) return { count: 0, at: null };
  let count = 1;
  for (let i = 1; i < rows.length; i += 1) {
    if (new Date(rows[i - 1].sent_at).getTime() - new Date(rows[i].sent_at).getTime() > BATCH_GAP_MS) break;
    count += 1;
  }
  return { count, at: rows[0].sent_at };
}
