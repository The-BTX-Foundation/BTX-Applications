// How many applications a cycle has, for the Cycle settings page (the Unpublish check and the "N applicants" confirm).
// Staff row rules show only SUBMITTED applications, so a plain count misses a student who has started one. Migration
// 20261203120100 adds cycle_application_count(): admin only, the true number in any status (a count, never rows).
// - An admin's count asks that function first. When it is not there yet (PGRST202 / 42883: migration not applied) the
//   count falls back to today's: the submitted applications the caller can read.
// - Anyone else gets today's count (the function would refuse them, and only admins act on it).
// A failed count throws, so callers refuse or show their load error; it never reads as zero.

/** The calls this needs from the session client (a loose view, so tests can stand in for it). */
export type CountClient = {
  rpc?: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
  from: (t: string) => { select: (cols: string, o: { count: 'exact'; head: true }) => { eq: (c: string, v: unknown) => PromiseLike<{ error: unknown; count?: number | null }> } };
};

/** The count, and whether it is the true number (every status) or only the submitted ones. */
export type AppCount = { count: number; exact: boolean };

// The database's error code, or ''.
const codeOf = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');

/** Counts the cycle's applications; see the file note. Throws the database's error (or a marker) when no count came back. */
export async function cycleApplicationCount(client: CountClient, cycleId: string, admin: boolean): Promise<AppCount> {
  if (admin && typeof client.rpc === 'function') {
    const r = await client.rpc('cycle_application_count', { p_cycle: cycleId });
    if (!r.error) {
      const n = typeof r.data === 'number' ? r.data : Number(r.data);
      if (r.data === null || r.data === undefined || !Number.isInteger(n) || n < 0) throw { code: 'bad_count' };
      return { count: n, exact: true };
    }
    // Only a missing function falls back; a refusal or any other failure is a failed count.
    if (codeOf(r.error) !== 'PGRST202' && codeOf(r.error) !== '42883') throw r.error;
  }
  // Today's count: the applications_select_staff rule shows staff only submitted rows.
  const { count, error } = await client.from('applications').select('id', { count: 'exact', head: true }).eq('cycle_id', cycleId);
  if (error) throw error;
  if (typeof count !== 'number') throw { code: 'no_count' };
  return { count, exact: false };
}
