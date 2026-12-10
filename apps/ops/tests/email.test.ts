import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendMail, type Mail, type SendResult } from '@btx/emails';

type Send = (mail: Mail, from?: string) => Promise<SendResult>;
import { claimState, lastSent, sendBookingInvites, sendDecisionEmails, sendStaffInvite, type Deps } from '@/lib/email/send';
import type { ApplicantRow, AwardRow, ClaimRow, CycleRow, EmailKind, EmailStore, LogRow } from '@/lib/email/store';

// An in-memory store with the same "never twice" rule as the database's unique index.
function fakeStore(init: { cycle?: Partial<CycleRow> | null; applicants?: ApplicantRow[]; booked?: string[]; awards?: AwardRow[]; log?: (ClaimRow & { sent_at?: string; resend_id?: string | null })[] }) {
  const cycle: CycleRow | null =
    init.cycle === null
      ? null
      : { id: 'c1', term: 'Fall 2026', award_name: 'Legacy Scholarship', award_amount_cents: 200000, interview_end: '2026-10-09', photo_due: '2026-11-06', decisions_released_at: null, ...init.cycle };
  const rows: (ClaimRow & { id: string; resend_id: string | null; sent_at: string })[] = (init.log ?? []).map((r, i) => ({
    id: `old${i}`, resend_id: null, sent_at: r.sent_at ?? '2026-10-01T00:00:00Z', ...r,
  }));
  let n = 0;
  const store: EmailStore = {
    cycle: async () => cycle,
    submittedApplicants: async () => init.applicants ?? [],
    bookedApplicationIds: async () => new Set(init.booked ?? []),
    awards: async () => init.awards ?? [],
    loggedApplicationIds: async (kind, c) => new Set(rows.filter((r) => r.kind === kind && r.cycle_id === c && r.application_id).map((r) => r.application_id!)),
    claim: async (row) => {
      if (row.application_id && rows.some((r) => r.kind === row.kind && r.application_id === row.application_id)) return false;
      const id = `new${n++}`;
      rows.push({ ...row, id, resend_id: null, sent_at: '2026-11-09T14:02:00Z' });
      return id;
    },
    setResendId: async (id, rid) => { rows.find((r) => r.id === id)!.resend_id = rid; },
    release: async (id) => { rows.splice(rows.findIndex((r) => r.id === id), 1); },
    claimRows: async (kinds, c) =>
      rows.filter((r) => kinds.includes(r.kind) && r.cycle_id === c && r.application_id).map((r) => ({ id: r.id, kind: r.kind, application_id: r.application_id!, resend_id: r.resend_id, sent_at: r.sent_at })),
    swapResendId: async (id, prev, next) => {
      const r = rows.find((x) => x.id === id && x.resend_id === prev);
      if (!r) return false;
      r.resend_id = next;
      return true;
    },
    log: async (kind, c) => rows.filter((r) => r.kind === kind && (!c || r.cycle_id === c)).sort((a, b) => b.sent_at.localeCompare(a.sent_at)) as LogRow[],
  };
  return { store, rows };
}

const person = (id: string, name: string | null, mail = `${id}@terpmail.umd.edu`): ApplicantRow => ({ id, full_name: name, terpmail: mail, applicant_code: `APP-2026-${id}` });
const okSend = () => vi.fn<Send>(async () => ({ sent: true, id: 'rs_1' }));
const deps = (store: EmailStore, send: ReturnType<typeof okSend> = okSend(), extra: Deps = {}): Deps => ({
  store, send, isAdmin: async () => true, pauseMs: 0, portalUrl: 'https://apply.example.org', now: () => new Date('2026-11-09T14:02:00Z'), from: 'ops@example.org', ...extra,
});

describe('sendBookingInvites', () => {
  const applicants = [person('a1', 'Ebony Coleman'), person('a2', 'Marcus Lee'), person('a3', null)];
  // Adds the booking deadline to the fake store (null = none), the way the real store reads cycles.booking_closes_at.
  const withDeadline = (store: EmailStore, closesAt: string | null): EmailStore => ({ ...store, bookingClosesAt: async () => closesAt });

  it('refuses once the booking deadline has passed (Eastern Nov 13) and sends nothing', async () => {
    const { store, rows } = fakeStore({ applicants });
    const send = okSend();
    const r = await sendBookingInvites('c1', deps(withDeadline(store, '2026-11-14T04:59:00Z'), send, { now: () => new Date('2026-11-14T05:00:00Z') }));
    expect(r).toEqual({ ok: false, reason: 'booking-closed', closedOn: 'Nov 13' });
    expect(send).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
  });
  // After the deadline only unbooked applicants with an interview_free_times row are emailed, worded without a "by" date.
  const afterDeadline = { now: () => new Date('2026-11-14T05:00:00Z') };
  const withFree = (store: EmailStore, free: string[] | undefined): EmailStore => ({ ...withDeadline(store, '2026-11-14T04:59:00Z'), ...(free ? { freeTimesApplicationIds: async () => new Set(free) } : {}) });
  it('after the deadline, emails only unbooked applicants who sent free times, with the past-deadline wording', async () => {
    const { store } = fakeStore({ applicants, booked: ['a2'] });
    const send = okSend();
    const r = await sendBookingInvites('c1', deps(withFree(store, ['a1', 'a2']), send, afterDeadline));
    expect(r).toMatchObject({ ok: true, sent: 1, failed: 0 });
    const mails = send.mock.calls.map((c) => c[0]);
    expect(mails.map((m) => m.to)).toEqual(['a1@terpmail.umd.edu']);
    expect(mails[0].subject).toBe('Your interview times are open');
    expect(mails[0].text).toContain('Hi Ebony, interview times are open. Please pick one on the booking page.');
    expect(mails[0].text).not.toMatch(/ by /);
    expect(mails[0].html).not.toContain('Nov 13');
  });
  it('after the deadline, refuses when nobody who is unbooked sent free times', async () => {
    for (const free of [[], ['a2'], undefined]) {
      const { store, rows } = fakeStore({ applicants, booked: ['a2'] });
      const send = okSend();
      expect(await sendBookingInvites('c1', deps(withFree(store, free), send, afterDeadline))).toEqual({ ok: false, reason: 'booking-closed', closedOn: 'Nov 13' });
      expect(send).not.toHaveBeenCalled();
      expect(rows).toEqual([]);
    }
  });
  it('before the deadline, free times change nothing: everyone unbooked is emailed with the "by" wording', async () => {
    const { store } = fakeStore({ applicants });
    const send = okSend();
    const r = await sendBookingInvites('c1', deps(withFree(store, ['a1']), send));
    expect(r).toMatchObject({ ok: true, sent: 3 });
    expect(send.mock.calls.every((c) => c[0].subject === 'Schedule your interview by Fri Nov 13')).toBe(true);
  });
  it('still sends before the deadline, and names the deadline day (not the interview end) as the book-by date', async () => {
    const { store } = fakeStore({ applicants });
    const send = okSend();
    const r = await sendBookingInvites('c1', deps(withDeadline(store, '2026-11-14T04:59:00Z'), send));
    expect(r).toMatchObject({ ok: true, sent: 3 });
    expect(send.mock.calls[0][0].subject).toBe('Schedule your interview by Fri Nov 13');
  });
  it('a null deadline, or a store without the column, keeps the interview end date as the book-by date', async () => {
    for (const st of [withDeadline(fakeStore({ applicants }).store, null), fakeStore({ applicants }).store]) {
      const send = okSend();
      expect(await sendBookingInvites('c1', deps(st, send, { now: () => new Date('2027-01-01T00:00:00Z') }))).toMatchObject({ ok: true, sent: 3 });
      expect(send.mock.calls[0][0].subject).toBe('Schedule your interview by Fri Oct 9');
    }
  });

  it('emails submitted applicants with no booking and no earlier invite, with the last interview day as the book-by date', async () => {
    const { store, rows } = fakeStore({ applicants, booked: ['a2'] });
    const send = okSend();
    const r = await sendBookingInvites('c1', deps(store, send));
    expect(r).toMatchObject({ ok: true, sent: 2, skipped: 1, failed: 0, notConfigured: false, at: '2026-11-09T14:02:00.000Z' });
    const mails = send.mock.calls.map((c) => c[0]);
    expect(mails.map((m) => m.to)).toEqual(['a1@terpmail.umd.edu', 'a3@terpmail.umd.edu']);
    expect(mails[0].subject).toBe('Schedule your interview by Fri Oct 9');
    expect(mails[0].html).toContain('Hi Ebony, please pick one by Fri Oct 9.');
    expect(mails[0].html).toContain('https://apply.example.org/status/schedule');
    expect(mails[1].html).toContain('Hi there,'); // no name on file
    expect(send.mock.calls[0][1]).toBe('ops@example.org');
    expect(rows.filter((x) => x.kind === 'book').map((x) => x.resend_id)).toEqual(['rs_1', 'rs_1']);
  });

  it('never sends twice: a second run sends nothing', async () => {
    const { store } = fakeStore({ applicants });
    const send = okSend();
    await sendBookingInvites('c1', deps(store, send));
    const again = await sendBookingInvites('c1', deps(store, send));
    expect(again).toMatchObject({ ok: true, sent: 0, skipped: 3 });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('skips someone already logged, even if the log was written between reading and sending', async () => {
    const { store } = fakeStore({ applicants: [person('a1', 'Ebony')], log: [{ kind: 'book', cycle_id: 'c1', application_id: 'a1', to_address: 'x' }] });
    const send = okSend();
    expect(await sendBookingInvites('c1', deps(store, send))).toMatchObject({ sent: 0, skipped: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it('gives the slot back when a send fails, so a retry can send it', async () => {
    const { store, rows } = fakeStore({ applicants: [person('a1', 'Ebony')] });
    const bad = vi.fn<Send>(async () => ({ sent: false, reason: 'resend-500' }));
    expect(await sendBookingInvites('c1', deps(store, bad))).toMatchObject({ sent: 0, failed: 1 });
    expect(rows).toHaveLength(0);
    expect(await sendBookingInvites('c1', deps(store, okSend()))).toMatchObject({ sent: 1, failed: 0 });
  });

  it('is admin only and needs an interview end date', async () => {
    const { store } = fakeStore({ applicants });
    expect(await sendBookingInvites('c1', { ...deps(store), isAdmin: async () => false })).toEqual({ ok: false, reason: 'not-admin' });
    const none = fakeStore({ applicants, cycle: { interview_end: null } });
    expect(await sendBookingInvites('c1', deps(none.store))).toEqual({ ok: false, reason: 'no-interview-end' });
    expect(await sendBookingInvites('c1', deps(fakeStore({ cycle: null }).store))).toEqual({ ok: false, reason: 'no-cycle' });
  });

  it('reports "not configured" and logs nothing when the email service is not set up', async () => {
    const { store, rows } = fakeStore({ applicants });
    const r = await sendBookingInvites('c1', deps(store, vi.fn<Send>(async () => ({ sent: false, reason: 'not-configured' }))));
    expect(r).toMatchObject({ ok: true, sent: 0, failed: 0, notConfigured: true });
    expect(rows).toHaveLength(0);
  });
});

describe('sendDecisionEmails', () => {
  const released = { decisions_released_at: '2026-11-08T12:00:00Z' };
  const applicants = [person('w1', 'Ebony Coleman'), person('n1', 'Marcus Lee'), person('n2', 'Priya Shah'), person('x1', 'Extra Winner')];
  const awards: AwardRow[] = [
    { application_id: 'w1', award_name: 'Legacy', amount_cents: 200000, kind: 'main' },
    { application_id: 'x1', award_name: 'Empowerment', amount_cents: null, kind: 'extra' },
  ];

  it('refuses until decisions are released (unset, or in the future)', async () => {
    const send = okSend();
    const a = fakeStore({ applicants, awards });
    expect(await sendDecisionEmails('c1', deps(a.store, send))).toEqual({ ok: false, reason: 'not-released' });
    const b = fakeStore({ applicants, awards, cycle: { decisions_released_at: '2026-12-01T00:00:00Z' } });
    expect(await sendDecisionEmails('c1', deps(b.store, send))).toEqual({ ok: false, reason: 'not-released' });
    expect(send).not.toHaveBeenCalled();
  });

  it('sends "you won" to winners and "not picked" to everyone else submitted', async () => {
    const { store, rows } = fakeStore({ applicants, awards, cycle: released });
    const send = okSend();
    const r = await sendDecisionEmails('c1', deps(store, send));
    expect(r).toMatchObject({ ok: true, sent: 4, skipped: 0, won: 2, notPicked: 2 });
    const by = Object.fromEntries(send.mock.calls.map((c) => [c[0].to.split('@')[0], c[0]]));
    expect(by.w1.subject).toBe('Congratulations! BTX Foundation Legacy Award');
    expect(by.w1.html).toContain('Dear Ebony,');
    expect(by.w1.html).toContain('$2,000');
    expect(by.w1.html).toContain('8 pm on Friday, November 6');
    expect(by.x1.subject).toBe('BTX Foundation Legacy Award - Update');
    expect(by.x1.html).toContain('$2,000'); // the extra award has no amount of its own: the cycle's amount is used
    expect(by.n1.subject).toBe('BTX Foundation Legacy Award - Update');
    expect(by.n1.html).not.toContain('Empowerment');
    expect(rows.map((x) => x.kind).sort()).toEqual(['not-picked', 'not-picked', 'won', 'won']);
  });

  it('picks the winner variant from the data: two Legacy awards (main + extra with the same name), Empower extras, others not picked', async () => {
    const people = [person('m1', 'Folashade Ade'), person('m2', 'Dana Cole'), person('e1', 'Xavier Reed'), person('e2', 'Zoe Park'), person('n1', 'Jordan Lee'), person('n2', 'Olivia Hunt')];
    const set: AwardRow[] = [
      { application_id: 'm1', award_name: 'Legacy Scholarship', amount_cents: 250000, kind: 'main' },
      { application_id: 'm2', award_name: 'Legacy Scholarship', amount_cents: 250000, kind: 'extra' },
      { application_id: 'e1', award_name: 'Empower Grant', amount_cents: 50000, kind: 'extra' },
      { application_id: 'e2', award_name: 'Empower Grant', amount_cents: 50000, kind: 'extra' },
    ];
    const { store } = fakeStore({ applicants: people, awards: set, booked: ['m1', 'm2', 'e1', 'e2', 'n1'], cycle: { ...released, award_amount_cents: 250000 } });
    const send = okSend();
    await sendDecisionEmails('c1', deps(store, send));
    const by = Object.fromEntries(send.mock.calls.map((c) => [c[0].to.split('@')[0], c[0]]));
    for (const k of ['m1', 'm2']) {
      expect(by[k].subject).toBe('Congratulations! BTX Foundation Legacy Award');
      expect(by[k].text).toContain('We had two exceptional applicants this fall, so the board chose to award two Legacy Scholarships, to you and one other student.');
      expect(by[k].text).toContain('Award Name: Legacy Scholarship\nAward Amount: $2,500');
      expect(by[k].text).not.toContain('Unfortunately');
    }
    for (const k of ['e1', 'e2']) {
      expect(by[k].subject).toBe('BTX Foundation Legacy Award - Update');
      expect(by[k].text).toContain('Unfortunately, we are not able to award you the Legacy Scholarship at this time.');
      expect(by[k].text).toContain("selected you as a recipient of the BTX Foundation's Empower Grant in the amount of $500. This grant recognizes");
      expect(by[k].text).not.toContain('two exceptional applicants');
      expect(by[k].text).toContain('$500');
      expect(by[k].text).toContain('you applied for the Fall 2026 Legacy Scholarship. Application');
    }
    expect(by.n1.text).toContain('from The BTX Foundation, and for interviewing with our board. We had many impressive applicants');
    expect(by.n1.text).toContain('Applications open again in spring 2027');
    expect(by.n2.text).not.toMatch(/interview/i);
    expect(by.n2.html).not.toMatch(/interview/i);
    expect(by.n2.subject).toBe('BTX Foundation Legacy Award - Update');
  });

  it('with one main award there is no "two exceptional applicants" sentence', async () => {
    const people = [person('m1', 'Folashade Ade'), person('e1', 'Xavier Reed')];
    const set: AwardRow[] = [
      { application_id: 'm1', award_name: 'Legacy Scholarship', amount_cents: 250000, kind: 'main' },
      { application_id: 'e1', award_name: 'BTX Empower Grant', amount_cents: 50000, kind: 'extra' },
    ];
    const { store } = fakeStore({ applicants: people, awards: set, booked: ['m1', 'e1'], cycle: released });
    const send = okSend();
    await sendDecisionEmails('c1', deps(store, send));
    const by = Object.fromEntries(send.mock.calls.map((c) => [c[0].to.split('@')[0], c[0]]));
    expect(by.m1.text).not.toContain('two exceptional applicants');
    expect(by.e1.text).toContain("the BTX Foundation's BTX Empower Grant in the amount of $500.");
  });

  it('gives the no-interview decline to an applicant without an active booking, and keeps the interview wording for one with a booking', async () => {
    const { store } = fakeStore({ applicants, awards, booked: ['n1'], cycle: released });
    const send = okSend();
    await sendDecisionEmails('c1', deps(store, send));
    const by = Object.fromEntries(send.mock.calls.map((c) => [c[0].to.split('@')[0], c[0]]));
    expect(by.n1.text).toContain('and for interviewing with our board');
    expect(by.n1.html).toContain('and for interviewing with our board');
    expect(by.n2.text).not.toMatch(/interview/i);
    expect(by.n2.html).not.toMatch(/interview/i);
    expect(by.n2.text).toContain('Thank you for your application for the Legacy Scholarship from The BTX Foundation. We had many');
    expect(by.w1.html).toContain('Dear Ebony,');
  });

  it('handles several extra awards with their own names and amounts', async () => {
    const two: AwardRow[] = [
      { application_id: 'w1', award_name: 'Legacy', amount_cents: 200000, kind: 'main' },
      { application_id: 'n1', award_name: 'Persistence Award', amount_cents: 25000, kind: 'extra' },
      { application_id: 'x1', award_name: 'Community Leadership Award', amount_cents: 150000, kind: 'extra' },
    ];
    const { store } = fakeStore({ applicants, awards: two, cycle: released });
    const send = okSend();
    await sendDecisionEmails('c1', deps(store, send));
    const by = Object.fromEntries(send.mock.calls.map((c) => [c[0].to.split('@')[0], c[0]]));
    expect(by.n1.subject).toBe('BTX Foundation Legacy Award - Update');
    expect(by.n1.text).toContain('Award Name: Persistence Award');
    expect(by.n1.html).toContain('$250');
    expect(by.x1.text).toContain('Award Name: Community Leadership Award');
    expect(by.x1.html).toContain('$1,500');
  });

  it('never twice, and a late-added winner still gets their own email', async () => {
    const first = fakeStore({ applicants, awards: [awards[0]], cycle: released });
    const send = okSend();
    await sendDecisionEmails('c1', deps(first.store, send));
    expect(send).toHaveBeenCalledTimes(4);
    const again = await sendDecisionEmails('c1', deps(first.store, send));
    expect(again).toMatchObject({ sent: 0, skipped: 4 });
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('ignores people who did not submit (the store only returns submitted applicants) and is admin only', async () => {
    const { store } = fakeStore({ applicants: [], awards, cycle: released });
    const send = okSend();
    expect(await sendDecisionEmails('c1', deps(store, send))).toMatchObject({ sent: 0 });
    expect(await sendDecisionEmails('c1', { ...deps(store, send), isAdmin: async () => false })).toEqual({ ok: false, reason: 'not-admin' });
  });
});

describe('decision emails after a partial failure', () => {
  const NOW = '2026-11-09T14:02:00Z';
  const minsAgo = (m: number) => new Date(Date.parse(NOW) - m * 60_000).toISOString();
  const released = { decisions_released_at: '2026-11-08T12:00:00Z' };
  const applicants = [person('w1', 'Ebony Coleman'), person('n1', 'Marcus Lee'), person('n2', 'Priya Shah'), person('n3', 'Sam Ortiz')];
  const awards: AwardRow[] = [{ application_id: 'w1', award_name: 'Legacy', amount_cents: 200000, kind: 'main' }];
  const to = (send: ReturnType<typeof okSend>) => send.mock.calls.map((c) => c[0].to.split('@')[0]);
  // A sender that fails for one address with `reason`, and sends the rest.
  const failFor = (who: string, reason: string) => vi.fn<Send>(async (m) => (m.to.startsWith(`${who}@`) ? { sent: false, reason } : { sent: true, id: `rs_${m.to.split('@')[0]}` }));

  it("one student's failed send does not stop the others; the counts and ids are right", async () => {
    const { store, rows } = fakeStore({ applicants, awards, cycle: released });
    const send = failFor('n1', 'resend-500');
    const r = await sendDecisionEmails('c1', deps(store, send));
    expect(r).toMatchObject({ ok: true, sent: 3, skipped: 0, failed: 1, failedIds: ['n1'], unsure: 0 });
    expect(to(send)).toEqual(['w1', 'n1', 'n2', 'n3']);
    // A 5xx may have gone out: the row is kept (marked unsure), never given back.
    expect(rows.find((x) => x.application_id === 'n1')?.resend_id).toMatch(/^unsure:/);
  });

  it('a thrown claim for one student does not stop the others', async () => {
    const { store } = fakeStore({ applicants, awards, cycle: released });
    const send = okSend();
    const broken = { ...store, claim: async (row: ClaimRow) => (row.application_id === 'n2' ? Promise.reject(new Error('db down')) : store.claim(row)) };
    const r = await sendDecisionEmails('c1', deps(broken, send));
    expect(r).toMatchObject({ sent: 3, failed: 1, failedIds: ['n2'] });
    expect(to(send)).toEqual(['w1', 'n1', 'n3']);
  });

  it('gives the row back only when Resend refused that very request (a 4xx other than 409)', async () => {
    const a = fakeStore({ applicants, awards, cycle: released });
    await sendDecisionEmails('c1', deps(a.store, failFor('n1', 'resend-422')));
    expect(a.rows.some((x) => x.application_id === 'n1')).toBe(false);
    const b = fakeStore({ applicants, awards, cycle: released });
    await sendDecisionEmails('c1', deps(b.store, failFor('n1', 'resend-409')));
    expect(b.rows.find((x) => x.application_id === 'n1')?.resend_id).toMatch(/^unsure:/);
    const c = fakeStore({ applicants, awards, cycle: released });
    await sendDecisionEmails('c1', deps(c.store, failFor('n1', 'network')));
    expect(c.rows.find((x) => x.application_id === 'n1')?.resend_id).toMatch(/^unsure:/);
  });

  it('a bookkeeping failure after Resend took the email counts as sent, and the email is not sent again', async () => {
    const { store, rows } = fakeStore({ applicants, awards, cycle: released });
    const send = okSend();
    const broken = { ...store, setResendId: async () => Promise.reject(new Error('db down')) };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await sendDecisionEmails('c1', deps(broken, send));
    expect(r).toMatchObject({ sent: 4, failed: 0, failedIds: [] });
    expect(err).toHaveBeenCalledWith('[email] log row not updated', { table: 'email_log', step: 'sent' });
    // The row stays claimed: the release and the resend minutes later both leave it alone.
    expect(rows).toHaveLength(4);
    expect(await sendDecisionEmails('c1', deps(store, send))).toMatchObject({ sent: 0, skipped: 0, inProgress: 4, failed: 0 });
    expect(await sendDecisionEmails('c1', deps(store, send), { retryStale: true })).toMatchObject({ sent: 0, inProgress: 4 });
    expect(send).toHaveBeenCalledTimes(4);
    err.mockRestore();
  });

  it('retries a stale claim (no Resend id, over 10 minutes old) with the same idempotency key, in place', async () => {
    const { store, rows } = fakeStore({
      applicants,
      awards,
      cycle: released,
      log: [
        { kind: 'won', cycle_id: 'c1', application_id: 'w1', to_address: 'w1@terpmail.umd.edu', resend_id: 'rs_old', sent_at: minsAgo(30) },
        { kind: 'not-picked', cycle_id: 'c1', application_id: 'n1', to_address: 'n1@terpmail.umd.edu', resend_id: null, sent_at: minsAgo(11) },
        { kind: 'not-picked', cycle_id: 'c1', application_id: 'n2', to_address: 'n2@terpmail.umd.edu', resend_id: 'rs_old2', sent_at: minsAgo(30) },
        { kind: 'not-picked', cycle_id: 'c1', application_id: 'n3', to_address: 'n3@terpmail.umd.edu', resend_id: 'rs_old3', sent_at: minsAgo(30) },
      ],
    });
    // Without retryStale (the release) the stale row is reported as not sent, and left alone.
    const send = okSend();
    expect(await sendDecisionEmails('c1', deps(store, send))).toMatchObject({ sent: 0, skipped: 3, failed: 1, failedIds: ['n1'] });
    expect(send).not.toHaveBeenCalled();
    // The admin's resend retries it, with the first try's key, and keeps the one row.
    const r = await sendDecisionEmails('c1', deps(store, send), { retryStale: true });
    expect(r).toMatchObject({ sent: 1, skipped: 3, failed: 0, failedIds: [] });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'n1@terpmail.umd.edu', idempotencyKey: 'not-picked-n1' });
    expect(rows.filter((x) => x.application_id === 'n1')).toHaveLength(1);
    expect(rows.find((x) => x.application_id === 'n1')?.resend_id).toBe('rs_1');
  });

  it('a first try and its retry use the same idempotency key', async () => {
    const { store } = fakeStore({ applicants, awards, cycle: released });
    const first = failFor('n1', 'network');
    await sendDecisionEmails('c1', deps(store, first));
    const again = okSend();
    await sendDecisionEmails('c1', deps(store, again), { retryStale: true });
    const keyOf = (send: ReturnType<typeof okSend>) => send.mock.calls.find((c) => c[0].to.startsWith('n1@'))?.[0].idempotencyKey;
    expect(keyOf(again)).toBe(keyOf(first));
    expect(keyOf(again)).toBe('not-picked-n1');
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('does not retry a fresh claim (under 10 minutes): another run may still be sending it', async () => {
    const { store } = fakeStore({
      applicants: [person('n1', 'Marcus Lee')],
      cycle: released,
      log: [{ kind: 'not-picked', cycle_id: 'c1', application_id: 'n1', to_address: 'n1@terpmail.umd.edu', resend_id: null, sent_at: minsAgo(5) }],
    });
    const send = okSend();
    expect(await sendDecisionEmails('c1', deps(store, send), { retryStale: true })).toMatchObject({ sent: 0, skipped: 0, inProgress: 1, failed: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it('never retries an unconfirmed try over 23 hours old (Resend may have forgotten the key)', async () => {
    const { store } = fakeStore({
      applicants: [person('n1', 'Marcus Lee')],
      cycle: released,
      log: [{ kind: 'not-picked', cycle_id: 'c1', application_id: 'n1', to_address: 'n1@terpmail.umd.edu', resend_id: 'unsure:2026-11-08T14:00:00Z', sent_at: minsAgo(24 * 60) }],
    });
    const send = okSend();
    expect(await sendDecisionEmails('c1', deps(store, send), { retryStale: true })).toMatchObject({ sent: 0, failed: 0, unsure: 1, failedIds: [] });
    expect(send).not.toHaveBeenCalled();
  });

  it('a failed retry keeps its row, even on a 4xx (the first try may still have gone out)', async () => {
    const { store, rows } = fakeStore({
      applicants: [person('n1', 'Marcus Lee')],
      cycle: released,
      log: [{ kind: 'not-picked', cycle_id: 'c1', application_id: 'n1', to_address: 'n1@terpmail.umd.edu', resend_id: `unsure:${minsAgo(2)}`, sent_at: minsAgo(3) }],
    });
    const r = await sendDecisionEmails('c1', deps(store, failFor('n1', 'resend-422')), { retryStale: true });
    expect(r).toMatchObject({ sent: 0, failed: 1, failedIds: ['n1'] });
    expect(rows).toHaveLength(1);
    expect(rows[0].resend_id).toMatch(/^unsure:/);
  });

  it('two runs never retry the same row: the one that loses the take-over sends nothing', async () => {
    const { store } = fakeStore({
      applicants: [person('n1', 'Marcus Lee')],
      cycle: released,
      log: [{ kind: 'not-picked', cycle_id: 'c1', application_id: 'n1', to_address: 'n1@terpmail.umd.edu', resend_id: null, sent_at: minsAgo(20) }],
    });
    const send = okSend();
    const lost = { ...store, swapResendId: async () => false };
    expect(await sendDecisionEmails('c1', deps(lost, send), { retryStale: true })).toMatchObject({ sent: 0, skipped: 0, inProgress: 1, failed: 0 });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('decision emails never contradict an earlier one', () => {
  const released = { decisions_released_at: '2026-11-08T12:00:00Z' };
  const log = (kind: 'won' | 'not-picked', id: string, resend_id: string | null = 'rs_old') => ({ kind, cycle_id: 'c1', application_id: id, to_address: `${id}@terpmail.umd.edu`, resend_id, sent_at: '2026-11-09T13:00:00Z' });

  it('"not picked" logged, then an award: no "you won" email; counted as couldn\'t be confirmed', async () => {
    const { store, rows } = fakeStore({ applicants: [person('a1', 'Ebony Coleman')], awards: [{ application_id: 'a1', award_name: 'Legacy', amount_cents: 1, kind: 'main' }], cycle: released, log: [log('not-picked', 'a1')] });
    const send = okSend();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const opts of [{}, { retryStale: true }]) {
      expect(await sendDecisionEmails('c1', deps(store, send), opts)).toMatchObject({ sent: 0, failed: 0, unsure: 1, failedIds: [] });
    }
    expect(send).not.toHaveBeenCalled();
    expect(rows).toHaveLength(1);
    expect(err).toHaveBeenCalledWith('[email] decision kind changed after send', { table: 'email_log', kind: 'won' });
    err.mockRestore();
  });

  it('"you won" logged (even unconfirmed), then the award removed: no "not picked" email', async () => {
    const { store } = fakeStore({ applicants: [person('a1', 'Ebony Coleman')], awards: [], cycle: released, log: [log('won', 'a1', null)] });
    const send = okSend();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await sendDecisionEmails('c1', deps(store, send), { retryStale: true })).toMatchObject({ sent: 0, unsure: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalledWith('[email] decision kind changed after send', { table: 'email_log', kind: 'not-picked' });
    err.mockRestore();
  });

  it('a claim lost to another run (the unique index) is in progress, never "sent earlier"', async () => {
    const { store } = fakeStore({ applicants: [person('n1', 'Marcus Lee'), person('n2', 'Priya Shah')], cycle: released });
    const send = okSend();
    const raced = { ...store, claim: async (row: ClaimRow) => (row.application_id === 'n1' ? false : store.claim(row)) };
    expect(await sendDecisionEmails('c1', deps(raced, send))).toMatchObject({ sent: 1, skipped: 0, inProgress: 1, failed: 0 });
  });
});

describe('booking invites when a claim cannot be given back', () => {
  it('counts the student as failed (the stuck claim would block every later run)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const reason of ['not-configured', 'resend-500']) {
      const { store } = fakeStore({ applicants: [person('a1', 'Ebony Coleman'), person('a2', 'Marcus Lee')] });
      const stuck = { ...store, release: async () => Promise.reject(new Error('db down')) };
      const send = vi.fn<Send>(async (m) => (m.to.startsWith('a1@') ? { sent: false, reason } : { sent: true, id: 'rs_2' }));
      const r = await sendBookingInvites('c1', deps(stuck, send));
      expect(r).toMatchObject({ ok: true, sent: 1, failed: 1 });
    }
    expect(err).toHaveBeenCalledWith('[email] log row not updated', { table: 'email_log', step: 'give back' });
    err.mockRestore();
  });
});

describe('claimState', () => {
  const now = new Date('2026-11-09T14:00:00Z');
  const at = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
  it('reads each row', () => {
    expect(claimState({ resend_id: 'rs_1', sent_at: at(60 * 48) }, now)).toBe('sent');
    expect(claimState({ resend_id: 'sent-no-id', sent_at: at(1) }, now)).toBe('sent');
    expect(claimState({ resend_id: null, sent_at: at(9) }, now)).toBe('busy');
    expect(claimState({ resend_id: null, sent_at: at(10) }, now)).toBe('retry');
    expect(claimState({ resend_id: `retry:${at(5)}`, sent_at: at(60) }, now)).toBe('busy');
    expect(claimState({ resend_id: `retry:${at(11)}`, sent_at: at(60) }, now)).toBe('retry');
    expect(claimState({ resend_id: `unsure:${at(0)}`, sent_at: at(1) }, now)).toBe('retry');
    expect(claimState({ resend_id: `unsure:${at(0)}`, sent_at: at(23 * 60 + 1) }, now)).toBe('unsure');
    expect(claimState({ resend_id: null, sent_at: at(23 * 60 + 1) }, now)).toBe('unsure');
    expect(claimState({ resend_id: null, sent_at: 'garbage' }, now)).toBe('unsure');
    expect(claimState({ resend_id: 'retry:garbage', sent_at: at(30) }, now)).toBe('unsure');
  });
});

describe('sendStaffInvite', () => {
  it('names the role and the sign-in address, and logs the send', async () => {
    const { store, rows } = fakeStore({});
    const send = okSend();
    const r = await sendStaffInvite({ name: 'Kelsey Davis', email: 'kelsey@example.org', role: 'board' }, deps(store, send, { opsUrl: 'https://ops.example.org/' }));
    expect(r).toEqual({ ok: true, sent: true, reason: undefined });
    const mail = send.mock.calls[0][0];
    expect(mail.to).toBe('kelsey@example.org');
    expect(mail.subject).toBe("You're on the BTX Ops Hub as a board member");
    expect(mail.text).toContain('Sign in at https://ops.example.org with this email address; we\'ll send you a code.');
    expect(rows[0]).toMatchObject({ kind: 'staff-invite', to_address: 'kelsey@example.org', application_id: null });
  });
  it('labels each role', async () => {
    const { store } = fakeStore({});
    const send = okSend();
    await sendStaffInvite({ name: 'A', email: 'a@example.org', role: 'admin' }, deps(store, send, { opsUrl: 'https://o' }));
    await sendStaffInvite({ name: 'B', email: 'b@example.org', role: 'board' }, deps(store, send, { opsUrl: 'https://o' }));
    expect(send.mock.calls.map((c) => c[0].subject)).toEqual(["You're on the BTX Ops Hub as a board member with admin rights", "You're on the BTX Ops Hub as a board member"]);
  });
  it('refuses a reviewer role (staff are admin or board only)', async () => {
    const { store } = fakeStore({});
    const send = okSend();
    expect(await sendStaffInvite({ name: 'B', email: 'b@example.org', role: 'reviewer' as never }, deps(store, send, { opsUrl: 'https://o' }))).toEqual({ ok: false, reason: 'bad-input' });
    expect(send).not.toHaveBeenCalled();
  });
  it('rejects bad input, non-admins and a missing Ops Hub address', async () => {
    const { store } = fakeStore({});
    const d = deps(store, okSend(), { opsUrl: 'https://o' });
    expect(await sendStaffInvite({ name: '', email: 'a@example.org', role: 'admin' }, d)).toEqual({ ok: false, reason: 'bad-input' });
    expect(await sendStaffInvite({ name: 'A', email: 'nope', role: 'admin' }, d)).toEqual({ ok: false, reason: 'bad-input' });
    expect(await sendStaffInvite({ name: 'A', email: 'a@example.org', role: 'owner' as never }, d)).toEqual({ ok: false, reason: 'bad-input' });
    expect(await sendStaffInvite({ name: 'A', email: 'a@example.org', role: 'admin' }, { ...d, isAdmin: async () => false })).toEqual({ ok: false, reason: 'not-admin' });
    delete process.env.OPS_HUB_URL;
    expect(await sendStaffInvite({ name: 'A', email: 'a@example.org', role: 'admin' }, { ...deps(store), opsUrl: undefined })).toEqual({ ok: false, reason: 'no-ops-url' });
  });
});

describe('lastSent', () => {
  const row = (at: string, i: number) => ({ kind: 'book' as EmailKind, cycle_id: 'c1', application_id: `a${i}`, to_address: 'x', sent_at: at });
  it('counts only the latest batch (sends less than ten minutes apart)', async () => {
    const { store } = fakeStore({ log: [row('2026-11-02T09:00:00Z', 1), row('2026-11-02T09:01:00Z', 2), row('2026-11-09T09:00:00Z', 3), row('2026-11-09T09:02:00Z', 4), row('2026-11-09T09:05:00Z', 5)] });
    expect(await lastSent('book', 'c1', deps(store))).toEqual({ count: 3, at: '2026-11-09T09:05:00Z' });
  });
  it('is empty when nothing was sent or the caller is not an admin', async () => {
    const { store } = fakeStore({ log: [row('2026-11-09T09:00:00Z', 1)] });
    expect(await lastSent('won', 'c1', deps(store))).toEqual({ count: 0, at: null });
    expect(await lastSent('book', 'c1', { ...deps(store), isAdmin: async () => false })).toEqual({ count: 0, at: null });
  });
});

describe('sendMail (Resend, fetch mocked)', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const mail = { to: 'a@example.org', subject: 'S', html: '<p>h</p>', text: 't', idempotencyKey: 'k-1' };

  it('posts to Resend with the given from-address and returns the id', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'rs_9' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendMail(mail, 'ops@example.org')).toEqual({ sent: true, id: 'rs_9' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect(JSON.parse(init.body as string)).toMatchObject({ from: 'ops@example.org', to: ['a@example.org'], subject: 'S' });
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('k-1');
  });
  it('only logs when the key or the from-address is missing', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('RESEND_API_KEY', '');
    expect(await sendMail(mail, 'ops@example.org')).toEqual({ sent: false, reason: 'not-configured' });
    vi.stubEnv('RESEND_API_KEY', 're_test');
    expect(await sendMail(mail, undefined)).toEqual({ sent: false, reason: 'not-configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('reports a Resend error and a network failure', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 429 })));
    expect(await sendMail(mail, 'f@x.org')).toEqual({ sent: false, reason: 'resend-429' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect(await sendMail(mail, 'f@x.org')).toEqual({ sent: false, reason: 'network' });
  });
});
