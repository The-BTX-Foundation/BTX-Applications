// Reads what the "Give your interview availability" request needs for the signed-in person (live mode): the cycle in play
// (the newest published one, the Availability page's own pick: requestCycle) and whether they sent their times.
// The rule itself is availabilityRow (lib/availability-today.ts). A failed read adds nothing.
import { readRows } from './daily-db';
import { availabilityRow, requestCycle } from './availability-today';

/** The Tasks page's availability request for this person, or null (none due, no published cycle). Throws on a failed read. */
export async function loadAvailabilityItem(userId: string, today: string) {
  // Like Today: a failed read of the sent check (or of the cycles) means no request, never a request that may already be sent.
  const [cycles, prefs] = await Promise.all([
    readRows('cycles', 'id, status, interview_start, interview_end, closes_at, created_at', { order: ['created_at', false] }),
    readRows('board_interview_prefs', 'cycle_id, availability_sent_at', { eq: { user_id: userId } }),
  ]);
  // Published only: with no published cycle there is no request.
  const cycle = requestCycle(cycles);
  if (!cycle) return null;
  const sent = prefs.find((p) => String(p.cycle_id) === String(cycle.id));
  return availabilityRow({
    cycle: { id: String(cycle.id), closesAt: (cycle.closes_at as string | null) ?? null, interviewStart: (cycle.interview_start as string | null) ?? null, interviewEnd: (cycle.interview_end as string | null) ?? null },
    sentAt: sent ? ((sent.availability_sent_at as string | null) ?? null) : null,
    today,
  });
}
