// lib/actions/interviews.ts with the database layer, email and Teams faked: the previews return their plan's fingerprint;
// a confirm whose fresh plan has a different fingerprint does nothing (no moves, no meetings, no emails) and answers
// `changed`; "Send times" and "Remind them" refuse a cycle that is not the current one; adding a time passes "open now"
// to the database layer instead of opening every time.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const st = vi.hoisted(() => ({
  cycle: { id: 'cur', interviewStart: null, interviewEnd: null } as { id: string; interviewStart: null; interviewEnd: null } | null,
  plan: { ok: true, cycleId: 'cur', toMake: [{ slotId: 's1' }, { slotId: 's2' }], replacing: 0, had: 0, handCheck: 0, teamsSlotIds: ['s1', 's2'], toEmail: 2 } as Record<string, unknown>,
  moves: [{ slotId: 's1', from: 'u1', to: 'u2', startsAt: 'x', applicant: 'A', fromName: 'Ana', toName: 'Ben' }],
  rebalance: { ok: true, moves: [], before: {}, after: {} } as Record<string, unknown>,
  calls: [] as unknown[][],
}));
vi.mock('@btx/data', () => ({ hasSupabaseEnv: () => true }));
vi.mock('@/lib/supabase-server', () => ({ sessionClient: async () => ({}) }));
vi.mock('@/lib/pairing-db', async (orig) => ({ ...(await orig<typeof import('@/lib/pairing-db')>()), currentCycle: vi.fn(async () => st.cycle) }));
vi.mock('@/lib/interview-flow-db', () => ({
  addTime: vi.fn(async (...a: unknown[]) => (st.calls.push(['addTime', ...a.slice(1)]), { ok: true, slotId: 'new', opened: true })),
  openProposedTimes: vi.fn(async (...a: unknown[]) => (st.calls.push(['open', ...a.slice(1)]), { ok: true, opened: 3 })),
  rebalanceInterviews: vi.fn(async (...a: unknown[]) => (st.calls.push(['rebalance', ...a.slice(1)]), st.rebalance)),
  rebuildProposedTimes: vi.fn(),
  removeTime: vi.fn(),
}));
vi.mock('@/lib/interviews', () => ({ previewRebalance: vi.fn(async () => ({ ok: true, moves: st.moves })) }));
vi.mock('@/lib/teams/links', async (orig) => ({
  ...(await orig<typeof import('@/lib/teams/links')>()),
  planTeamsLinks: vi.fn(async () => st.plan),
  makeTeamsLinks: vi.fn(async () => (st.calls.push(['make']), { ok: true, cycleId: 'cur', made: 2, failed: 0, skipped: 0, links: [], replaced: [], emailSlotIds: [] })),
}));
vi.mock('@/lib/teams/token', () => ({ serverAccessToken: vi.fn() }));
vi.mock('@/lib/email/send', () => ({ sendBookingInvites: vi.fn(async () => (st.calls.push(['invites']), { ok: true, sent: 1, failed: 0 })) }));
vi.mock('@/lib/email/interviews', () => ({
  sendAvailabilityReminders: vi.fn(async () => (st.calls.push(['remind']), { ok: true, sent: 1, failed: 0, skipped: 0, names: [] })),
  sendRebalanceEmails: vi.fn(async () => (st.calls.push(['rebalanceMail']), { ok: true, sent: 2, failed: 0 })),
  sendVideoLinkEmails: vi.fn(async () => (st.calls.push(['linkMail']), { ok: true, sent: 0, failed: 0, skipped: 0 })),
}));

import { addProposedTime, makeTeamsLinksAction, previewRebalanceAction, previewTeamsLinksAction, rebalanceAction, remindBoard, sendTimes } from '@/lib/actions/interviews';
import { CHANGED } from '@/lib/interviews-map';
import { rebalanceFingerprint, teamsFingerprint } from '@/lib/plan-fingerprint';

beforeEach(() => {
  st.cycle = { id: 'cur', interviewStart: null, interviewEnd: null };
  st.plan = { ...st.plan, toMake: [{ slotId: 's1' }, { slotId: 's2' }] };
  st.rebalance = { ok: true, moves: [], before: {}, after: {} };
  st.calls = [];
});

describe('Rebalance: the server is the gate', () => {
  it('the preview returns the plan’s fingerprint', async () => {
    expect((await previewRebalanceAction('cur')).fingerprint).toBe(rebalanceFingerprint(st.moves));
  });
  it('passes the shown fingerprint to the database layer', async () => {
    await rebalanceAction('cur', 'fp-shown');
    expect(st.calls[0]).toEqual(['rebalance', 'cur', expect.any(Date), 'fp-shown']);
  });
  it('a changed plan: nothing moved, no email, answered changed', async () => {
    st.rebalance = { ok: false, message: CHANGED, changed: true };
    expect(await rebalanceAction('cur', 'fp-stale')).toMatchObject({ ok: false, message: CHANGED, changed: true, moves: [] });
    expect(st.calls.map((c) => c[0])).toEqual(['rebalance']);
  });
});

describe('Make Teams links: the server is the gate', () => {
  it('the preview returns the plan’s fingerprint', async () => {
    expect((await previewTeamsLinksAction()).fingerprint).toBe(teamsFingerprint(['s1', 's2']));
  });
  it('the same plan makes the links', async () => {
    expect(await makeTeamsLinksAction(teamsFingerprint(['s2', 's1']))).toMatchObject({ ok: true });
    expect(st.calls.map((c) => c[0])).toContain('make');
  });
  it('a different plan makes nothing and sends nothing', async () => {
    const shown = teamsFingerprint(['s1', 's2']);
    st.plan = { ...st.plan, toMake: [{ slotId: 's1' }, { slotId: 's3' }] };
    expect(await makeTeamsLinksAction(shown)).toEqual({ ok: false, message: CHANGED, links: [], changed: true });
    expect(await makeTeamsLinksAction('')).toMatchObject({ ok: false, changed: true });
    expect(st.calls).toEqual([]);
  });
});

describe('Send times and Remind them: only the current cycle', () => {
  it('a cycle id that is not the current one opens nothing and sends nothing', async () => {
    expect(await sendTimes('old')).toMatchObject({ ok: false, emailed: 0 });
    expect(await remindBoard('old')).toMatchObject({ ok: false });
    st.cycle = null;
    expect(await sendTimes('cur')).toMatchObject({ ok: false });
    expect(await remindBoard('cur')).toMatchObject({ ok: false });
    expect(st.calls).toEqual([]);
  });
  it('the current cycle goes ahead', async () => {
    expect(await sendTimes('cur')).toMatchObject({ ok: true });
    expect(await remindBoard('cur')).toMatchObject({ ok: true });
    expect(st.calls.map((c) => c[0])).toEqual(['open', 'invites', 'remind']);
  });
});

describe('Add a time', () => {
  it('passes "open now" for this time only and never opens every time', async () => {
    await addProposedTime('cur', '2030-10-16', '18:30', true);
    await addProposedTime('cur', '2030-10-16', '19:30', false);
    expect(st.calls).toEqual([
      ['addTime', 'cur', '2030-10-16', '18:30', expect.any(Date), { openNow: true }],
      ['addTime', 'cur', '2030-10-16', '19:30', expect.any(Date), { openNow: false }],
    ]);
  });
});
