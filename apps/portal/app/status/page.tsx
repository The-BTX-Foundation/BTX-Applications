// The status page after submitting. It picks its screen from the real data (see lib/journey.ts): waiting for the
// interviews, book your interview, free times sent, booked, switched, interview soon, interview day, interview done,
// and the decision; also booking closed (the cycle's booking deadline passed and she holds no time). `?demo=` draws each
// screen with the drafts' sample data in mock mode (never against the database): before-booking, sent, booking-closed, booked, switched, soon, today, after, won, won-sent, not-picked, and `-stress` on any of them
// (a bare `stress` is the waiting screen's stress demo).
import type { Metadata } from 'next';
import { ApplyLoadError } from '@/components/load-error-pages';
import { NotPickedStatus, WonStatus } from '@/components/decision-status';
import { JourneyStatus } from '@/components/journey-status';
import { StatusView } from '@/components/status-view';
import { journeyLinks } from '@/lib/journey-demo';
import { parseRanges, pickState } from '@/lib/journey';
import { loadJourney } from '@/lib/journey-data';
import { easternDate } from '@/lib/format';
import { emailConfigured } from '@btx/emails';

export const metadata: Metadata = { title: 'Application submitted' };

export default async function StatusPage({ searchParams }: { searchParams: Promise<{ demo?: string; at?: string; days?: string; windows?: string; r?: string }> }) {
  const { demo, at, days, windows, r } = await searchParams;
  const d = await loadJourney('/status', demo, 'waiting', at);
  // mock: the free times she just sent on the none-of-these-times page
  if ('mock' in d && d.mock && d.freeTimes && days && windows) d.freeTimes = { days: days.split(','), windows: windows.split(','), note: '' };
  if ('failed' in d) return <ApplyLoadError status />;
  if (d.mock && r && parseRanges(r).length > 0) d.freeTimes = { days: [], windows: [], note: '', ranges: parseRanges(r) };
  const state = pickState({
    now: d.now,
    interviewStart: d.view.drawing?.interviewStart ?? null,
    interviewEnd: d.view.drawing?.interviewEnd ?? null,
    booking: d.booking,
    freeTimes: d.freeTimes,
    decision: d.decision,
    // Live only: the sample data always has open times, and its stage is set by the demo date instead.
    timesOpen: !d.mock && d.slots.length > 0,
    // the cycle's booking deadline (null = none); past it, a student with no time sees the closed screen
    bookingClosesAt: d.view.bookingClosesAt,
  });
  if (state === 'waiting') {
    return (
      <StatusView
        view={d.view}
        accountName={d.fullName}
        email={d.email}
        code={d.code}
        submittedAt={d.submittedAt}
        today={easternDate(d.now)}
        copySent={d.mock ? true : emailConfigured(process.env.PORTAL_EMAIL_FROM)}
      />
    );
  }
  if ((state === 'won' || state === 'won-sent' || state === 'not-picked') && d.award) {
    const common = { accountName: d.fullName, firstName: d.firstName, fullName: d.fullName, view: d.view, award: d.award };
    const links = journeyLinks(d.mock ? (d.demoName ?? '') : null);
    return state === 'not-picked' ? <NotPickedStatus {...common} interviewed={Boolean(d.booking)} /> : <WonStatus {...common} sent={state === 'won-sent'} storyHref={links.story} />;
  }
  if (state === 'won' || state === 'won-sent' || state === 'not-picked') return null;
  return (
    <JourneyStatus
      state={state}
      accountName={d.fullName}
      firstName={d.firstName}
      submittedAt={d.submittedAt}
      now={d.now}
      view={d.view}
      booking={d.booking}
      freeTimes={d.freeTimes}
      interviewers={d.interviewers}
      links={journeyLinks(d.mock ? (d.demoName ?? '') : null)}
      joinUrl={d.joinUrl}
    />
  );
}
