// SERVER ONLY (node:crypto). A plan's fingerprint: what a confirm step showed, as one short string the server can
// compare when the confirm comes back. The Interviews page's "Rebalance" and "Make Teams links" both work out their plan
// again on the server at confirm; the preview returns the plan's fingerprint, the confirm sends it back, and the server
// does nothing when its fresh plan has a different one (tests/plan-fingerprint.test.ts).
//
// Only the ids that decide what happens count: for a rebalance, which interview and who moves off and on; for Teams
// links, which interviews get a new meeting. Order never counts (the items are sorted), names and times never count.
import { createHash } from 'node:crypto';

// Sorted, canonical JSON of the items under a kind label, hashed with SHA-256 (hex).
function fingerprint(kind: string, items: string[][]): string {
  const sorted = items.map((x) => JSON.stringify(x)).sort();
  return createHash('sha256').update(JSON.stringify({ kind, items: sorted })).digest('hex');
}

/** A rebalance plan's fingerprint: each move's interview (slot), the person moving off and the person moving on. */
export function rebalanceFingerprint(moves: { slotId: string; from: string; to: string }[]): string {
  return fingerprint('rebalance', moves.map((m) => [String(m.slotId), String(m.from), String(m.to)]));
}

/** A "Make Teams links" plan's fingerprint: the interviews (slots) that get a new Teams meeting. */
export function teamsFingerprint(slotIds: string[]): string {
  return fingerprint('teams', slotIds.map((id) => [String(id)]));
}
