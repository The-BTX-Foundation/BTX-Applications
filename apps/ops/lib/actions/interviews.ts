'use server';

// Write actions for Scholarships > Interviews. Each one runs as the signed-in person, so the database's row-level
// security applies; the admin-only ones also say so in a clear message (see lib/pairing-db.ts).
//
// Live behaviour is tested against the local database (tests/pairing-db.live.test.ts, run with LIVE_DB=1).
// In mock mode (no Supabase env) the actions succeed and change nothing, like the Figma preview.
import { hasSupabaseEnv } from '@btx/data';
import { sessionClient } from '../supabase-server';
import { currentCycle, planPairing, runPairing, setVideoLinks, swapInterviewer, type Db } from '../pairing-db';
import { addTime, openProposedTimes, rebalanceInterviews, rebuildProposedTimes, removeTime } from '../interview-flow-db';
import { rebalanceFingerprint, teamsFingerprint } from '../plan-fingerprint';
import { CHANGED } from '../interviews-map';
import { sendBookingInvites } from '../email/send';
import { remindLine, remindUnbooked } from '../email/remind-students';
import { sendAvailabilityReminders, sendRebalanceEmails, sendVideoLinkEmails, type InterviewMailResult } from '../email/interviews';
import { previewRebalance } from '../interviews';
import { affected, joinNames, namesLine, remindMessage, whenLine, type MoveView } from '../interview-times';
import { FLOW_PEOPLE, FLOW_WAITING_IDS } from '@/mock/interview-flow';
import { makeTeamsLinks, planTeamsLinks, teamsConfirmLine, teamsLinksLine } from '../teams/links';
import { serverAccessToken } from '../teams/token';

type Msg = { ok: boolean; message: string };

const db = async () => (await sessionClient()) as unknown as Db;

/** The words when a cycle id from the browser is not the cycle the Interviews page is on now. */
const NOT_CURRENT = 'This is not the current cycle. Reload the page.';

// True when `cycleId` is the cycle the Interviews page is on now: the same picker as its loader (lib/interviews.ts
// loadInterviews: pairing-db currentCycle, the newest published cycle). Throws when the read fails.
async function isCurrentCycle(client: Db, cycleId: string): Promise<boolean> {
  const c = await currentCycle(client);
  return !!c && c.id === cycleId;
}

export type PairingPreview = { ok: boolean; message: string; unpaired: number; wouldPair: number; uncovered: number };

// What "Re-run pairing" would do, without doing it (the preview dialog).
export async function previewPairing(): Promise<PairingPreview> {
  if (!hasSupabaseEnv()) return { ok: true, message: '', unpaired: 0, wouldPair: 0, uncovered: 0 };
  try {
    const r = await planPairing(await db());
    if (!r.ok) return { ok: false, message: r.message, unpaired: 0, wouldPair: 0, uncovered: 0 };
    return { ok: true, message: '', unpaired: r.plan.unpairedCount, wouldPair: r.plan.assignments.length, uncovered: r.plan.uncovered.length };
  } catch {
    return { ok: false, message: "Couldn't check pairing. Try again.", unpaired: 0, wouldPair: 0, uncovered: 0 };
  }
}

// Admin only. Pairs the booked interviews ahead that have no pair; pairs already set do not move.
export async function rerunPairing(): Promise<Msg> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Pairing ran again. Nothing moved.' };
  try {
    const r = await runPairing(await db());
    if (!r.ok) return r;
    if (r.paired === 0 && r.uncovered === 0) return { ok: true, message: 'Pairing ran again. Nothing moved.' };
    const tail = r.uncovered > 0 ? ` ${r.uncovered} could not be paired: fewer than two board members are free.` : '';
    return { ok: true, message: `Paired ${r.paired} ${r.paired === 1 ? 'interview' : 'interviews'}.${tail}` };
  } catch {
    return { ok: false, message: "That didn't save. Try again." };
  }
}

// Admin only. Replaces one interviewer on a paired interview by hand.
export async function swapInterviewerAction(slotId: string, fromUserId: string, toUserId: string): Promise<Msg> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Changed.' };
  try {
    const r = await swapInterviewer(await db(), slotId, fromUserId, toUserId);
    return r.ok ? { ok: true, message: 'Changed.' } : r;
  } catch {
    return { ok: false, message: "That didn't save. Try again." };
  }
}

// One plain sentence about the emails an action just sent, or why none went. Empty when there was nothing new to send
// (the same link saved again).
function mailLine(m: InterviewMailResult, sent: string): string {
  if (!m.ok || m.notConfigured) return "Email isn't set up here, so no emails went out.";
  if (m.sent === 0 && m.failed === 0) return '';
  return m.failed > 0 ? `${sent} ${m.failed} didn't go; save again to try those once more.` : sent;
}

// Admin only. One video link per paired interview (D7); the applicant sees it in the Portal through my_interview().
// The student and both interviewers are emailed the link (lib/email/interviews.ts: once per link; a changed link sends
// again).
export async function saveVideoLinks(links: { slotId: string; url: string }[]): Promise<Msg> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Saved.' };
  try {
    const client = await db();
    const r = await setVideoLinks(client, links);
    if (!r.ok) return r;
    const saved = r.saved === 1 ? 'Saved 1 link.' : `Saved ${r.saved} links.`;
    const slotIds = links.filter((l) => l.url.trim()).map((l) => l.slotId);
    if (slotIds.length === 0) return { ok: true, message: saved };
    const slot = await client.from('interview_slots').select('cycle_id').in('id', slotIds).limit(1);
    const cycleId = (slot.data?.[0] as { cycle_id?: string } | undefined)?.cycle_id;
    if (!cycleId) return { ok: true, message: saved };
    const line = mailLine(await sendVideoLinkEmails(cycleId, slotIds), 'The student and both interviewers got the link by email.');
    return { ok: true, message: line ? `${saved} ${line}` : saved };
  } catch {
    return { ok: false, message: "That didn't save. Try again." };
  }
}

/** `changed`: the plan was no longer the one the confirm showed, so nothing was made or sent. */
export type TeamsLinksMsg = Msg & { links: { slotId: string; url: string }[]; changed?: boolean };
/** `fingerprint`: the plan's fingerprint (lib/plan-fingerprint.ts); the confirm sends it back to makeTeamsLinksAction. */
export type TeamsPreview = Msg & { toMake: number; replacing: number; handCheck: number; toEmail: number; confirm: string; fingerprint: string };

// The confirm step before "Make Teams links": how many links it makes, how many it replaces, and how many interviews
// within 24 hours it leaves for a hand check. Changes nothing.
export async function previewTeamsLinksAction(): Promise<TeamsPreview> {
  const none = { toMake: 0, replacing: 0, handCheck: 0, toEmail: 0, fingerprint: '' };
  if (!hasSupabaseEnv()) return { ok: true, message: '', ...none, confirm: 'Teams links are made only in the live Ops Hub.' };
  try {
    const p = await planTeamsLinks(await db());
    if (!p.ok) return { ok: false, message: p.message, ...none, confirm: '' };
    const n = { toMake: p.toMake.length, replacing: p.replacing, handCheck: p.handCheck, toEmail: p.toEmail };
    return { ok: true, message: '', ...n, confirm: teamsConfirmLine(n), fingerprint: teamsFingerprint(p.toMake.map((t) => t.slotId)) };
  } catch {
    return { ok: false, message: "Couldn't check the Teams links. Try again.", ...none, confirm: '' };
  }
}

// What the video-link emails did, in plain words (empty when nothing was due).
function teamsMailLine(m: InterviewMailResult): string {
  if (!m.ok || m.notConfigured) return "Email isn't set up here, so no emails went out.";
  const parts: string[] = [];
  if (m.sent > 0) parts.push(`Sent ${m.sent} ${m.sent === 1 ? 'email' : 'emails'} with the link.`);
  if (m.skipped > 0) parts.push(`${m.skipped} ${m.skipped === 1 ? 'email had' : 'emails had'} already gone out.`);
  if (m.failed > 0) parts.push(`${m.failed} ${m.failed === 1 ? "email didn't" : "emails didn't"} go; press Make Teams links again to try ${m.failed === 1 ? 'it' : 'them'}.`);
  return parts.join(' ');
}

// Admin only. "Make Teams links": a Teams meeting from BTX's Teams meetings account for every paired interview ahead
// that has no link or a non-Teams link (lib/teams/links.ts; links within 24 hours are left for a hand check). Then every
// paired interview ahead with a Teams link is emailed to the student and both interviewers; the email log keeps each
// address-and-link pair to one email, so people who already have theirs get nothing new. When Teams is not connected
// the message says so and nothing changes. Mock mode makes nothing.
// `expectedFingerprint` is the fingerprint the confirm's preview showed: the plan is worked out again first and, when its
// fingerprint differs, nothing is made or sent and the answer is `changed`. (makeTeamsLinks plans once more inside, in
// lib/teams/links.ts, which this does not change: only the moments between this check and that plan remain open.)
export async function makeTeamsLinksAction(expectedFingerprint: string): Promise<TeamsLinksMsg> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Teams links are made only in the live Ops Hub.', links: [] };
  try {
    const client = await db();
    const plan = await planTeamsLinks(client);
    if (!plan.ok) return { ok: false, message: plan.message, links: [] };
    if (teamsFingerprint(plan.toMake.map((t) => t.slotId)) !== expectedFingerprint) return { ok: false, message: CHANGED, links: [], changed: true };
    const r = await makeTeamsLinks(client, { token: () => serverAccessToken() });
    if (!r.ok) return { ok: false, message: r.message, links: [] };
    const line = teamsLinksLine(r);
    if (r.emailSlotIds.length === 0) return { ok: true, message: line, links: r.links };
    const mail = teamsMailLine(await sendVideoLinkEmails(r.cycleId, r.emailSlotIds, {}, r.replaced));
    return { ok: true, message: mail ? `${line} ${mail}` : line, links: r.links };
  } catch {
    return { ok: false, message: "Couldn't make the Teams links. Try again.", links: [] };
  }
}

// ---- interview times (admin) -------------------------------------------------------------------------------------

// Makes the proposed times again from everyone's availability. Times nobody booked and nobody was offered are replaced.
export async function rebuildTimes(cycleId: string): Promise<Msg> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Nothing changed. The times already match everyone’s availability.' };
  try {
    const r = await rebuildProposedTimes(await db(), cycleId);
    if (!r.ok) return r;
    if (r.removed === 0 && r.added === 0) return { ok: true, message: 'Nothing changed. The times already match everyone’s availability.' };
    return { ok: true, message: `Rebuilt from availability. ${r.removed} removed, ${r.added} added.` };
  } catch {
    return { ok: false, message: "That didn't save. Try again." };
  }
}

// Adds one 30-minute time ("2026-11-10", "18:30" Eastern). `openNow` (the page sends it once the times were sent) opens
// this one time to students at once, and no other time. The server also opens it when the cycle already has an opened
// time, so a time added after "Send times" never stays hidden because the page was loaded before the send
// (lib/interview-flow-db.ts addTime). Otherwise it stays proposed until "Send times".
export async function addProposedTime(cycleId: string, date: string, time: string, openNow: boolean): Promise<Msg & { slotId?: string }> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Added.' };
  try {
    const client = await db();
    const r = await addTime(client, cycleId, date, time, new Date(), { openNow: openNow === true });
    if (!r.ok) return r;
    return { ok: true, message: 'Added.', slotId: r.slotId };
  } catch {
    return { ok: false, message: "That didn't save. Try again." };
  }
}

// Removes a time nobody holds.
export async function removeProposedTime(slotId: string): Promise<Msg> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Removed.' };
  try {
    const r = await removeTime(await db(), slotId);
    return r.ok ? { ok: true, message: 'Removed.' } : r;
  } catch {
    return { ok: false, message: "That didn't save. Try again." };
  }
}

export type SendTimesResult = Msg & { emailed: number; notConfigured: boolean };

// "Email applicants to book": opens every proposed time to students, then sends the "Interview times are open" email
// (lib/email/send.ts sendBookingInvites: once per applicant, only to those with no booking). When email is not set up
// the times are still open, and the message says so.
export async function sendTimes(cycleId: string): Promise<SendTimesResult> {
  const fail = (message: string): SendTimesResult => ({ ok: false, message, emailed: 0, notConfigured: false });
  if (!hasSupabaseEnv()) return { ok: true, message: 'The times are open in the Portal.', emailed: 0, notConfigured: false };
  try {
    const client = await db();
    // Only the cycle the page is on: any other id from the browser is refused before anything opens or sends.
    if (!(await isCurrentCycle(client, cycleId))) return fail(NOT_CURRENT);
    const opened = await openProposedTimes(client, cycleId);
    if (!opened.ok) return fail(opened.message);
    const r = await sendBookingInvites(cycleId);
    const open = 'The times are open in the Portal.';
    if (!r.ok) {
      // The times were opened above, so say so alongside the refusal.
      if (r.reason === 'booking-closed') return { ok: false, message: `Booking closed on ${r.closedOn}. No emails went out. ${open}`, emailed: 0, notConfigured: false };
      if (r.reason === 'no-service-key') return { ok: true, message: `Email isn't set up here, so no emails went out. ${open}`, emailed: 0, notConfigured: true };
      if (r.reason === 'no-interview-end') return { ok: true, message: `${open} No emails went out: set the interview dates on the cycle first.`, emailed: 0, notConfigured: false };
      return { ok: true, message: `${open} No emails went out.`, emailed: 0, notConfigured: false };
    }
    if (r.notConfigured) return { ok: true, message: `Email isn't set up here, so no emails went out. ${open}`, emailed: 0, notConfigured: true };
    const tail = r.failed > 0 ? ` ${r.failed} didn't go. Press the button again to try those once more.` : '';
    return { ok: true, message: `Emailed ${r.sent} ${r.sent === 1 ? 'applicant' : 'applicants'}. ${open}${tail}`, emailed: r.sent, notConfigured: false };
  } catch {
    return fail("That didn't send. Try again.");
  }
}

// Admin only. "Remind the others": emails each board member who has not sent their availability for the cycle (never
// the caller), at most once a day each. Mock mode names the two people the Figma frame is waiting on.
export async function remindBoard(cycleId: string): Promise<Msg> {
  if (!hasSupabaseEnv()) return { ok: true, message: `Emailed ${namesLine(FLOW_PEOPLE.filter((p) => FLOW_WAITING_IDS.includes(p.userId)).map((p) => p.name))}.` };
  try {
    // Only the cycle the page is on: any other id from the browser is refused before any email goes.
    if (!(await isCurrentCycle(await db(), cycleId))) return { ok: false, message: NOT_CURRENT };
    return remindMessage(await sendAvailabilityReminders(cycleId));
  } catch {
    return { ok: false, message: "That didn't send. Try again." };
  }
}

// Admin only. "Remind" on a student who has not booked, or "Remind all": the "Schedule your interview" email again, with
// the Portal link to book (lib/email/remind-students.ts). At most once a day per student; `ids` null means everyone who
// has not booked. Mock mode changes nothing (the page plays it locally).
export async function remindStudentsAction(cycleId: string, ids: string[] | null): Promise<Msg> {
  if (!hasSupabaseEnv()) return { ok: true, message: 'Reminded the students.' };
  try {
    const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string').slice(0, 500) : null;
    return remindLine(await remindUnbooked(cycleId, list));
  } catch {
    return { ok: false, message: "That didn't send. Some emails may already have gone out." };
  }
}

// ---- fairness (admin) --------------------------------------------------------------------------------------------

/** `fingerprint`: the plan's fingerprint (lib/plan-fingerprint.ts); the confirm sends it back to rebalanceAction. */
export type RebalancePreview = { ok: boolean; message: string; moves: MoveView[]; fingerprint: string };

// What "Rebalance future interviews" would move, for the confirm step, with the plan's fingerprint. Moves nothing.
export async function previewRebalanceAction(cycleId: string): Promise<RebalancePreview> {
  // Mock mode: the page builds the preview from its own sample data.
  if (!hasSupabaseEnv()) return { ok: true, message: '', moves: [], fingerprint: '' };
  try {
    const r = await previewRebalance(await db(), cycleId);
    return r.ok ? { ok: true, message: '', moves: r.moves, fingerprint: rebalanceFingerprint(r.moves) } : { ok: false, message: r.message, moves: [], fingerprint: '' };
  } catch {
    return { ok: false, message: "Couldn't check the rebalance. Try again.", moves: [], fingerprint: '' };
  }
}

/** `changed`: the plan was no longer the one the confirm showed, so nothing moved and no email went. */
export type RebalanceResult = Msg & { moves: MoveView[]; at: string; changed?: boolean };

// Moves future interviews (never within 48 hours; every interview keeps two people), then emails the people affected.
// `expectedFingerprint` is the fingerprint the confirm's preview showed: rebalanceInterviews compares its fresh plan with
// it before writing anything, and a different plan answers `changed` with nothing moved.
export async function rebalanceAction(cycleId: string, expectedFingerprint: string): Promise<RebalanceResult> {
  const at = new Date().toISOString();
  if (!hasSupabaseEnv()) return { ok: true, message: '', moves: [], at };
  try {
    const r = await rebalanceInterviews(await db(), cycleId, new Date(), String(expectedFingerprint ?? ''));
    if (!r.ok) return 'changed' in r ? { ok: false, message: r.message, moves: [], at, changed: true } : { ok: false, message: r.message, moves: [], at };
    const moves: MoveView[] = r.moves.map((m) => ({ slotId: m.slotId, startsAt: m.startsAt, applicant: m.applicant, from: m.from, to: m.to, fromName: m.fromName, toName: m.toName }));
    const n = moves.length;
    if (n === 0) return { ok: true, message: 'Nothing needed to move.', moves, at };
    // The person added gets an invite and the person removed a cancellation (lib/email/interviews.ts).
    const mail = await sendRebalanceEmails(cycleId, moves);
    const names = joinNames(affected(moves));
    const told =
      !mail.ok || mail.notConfigured
        ? `Email isn't set up here, so tell ${names}.`
        : mail.failed > 0
          ? `${mail.failed} ${mail.failed === 1 ? "email didn't" : "emails didn't"} go, so check with ${names}.`
          : 'The people affected got an email.';
    const message = `Moved ${n} ${n === 1 ? 'interview' : 'interviews'}, ${whenLine(at)}. ${told}`;
    return { ok: true, message, moves, at };
  } catch {
    return { ok: false, message: "That didn't save. Try again.", moves: [], at };
  }
}
