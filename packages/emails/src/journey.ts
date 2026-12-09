// The three emails on the student's path after she submits: "Interview times are open" (book your interview), and the
// two decision emails (you won, not picked). Content and layout follow the drafts (phase-a/portal/email.html,
// decision-won-email.html, decision-not-email.html): a white card on the grey page with the logo, a heading, a short
// paragraph, one gold button, a sign-off, and a quiet footer with the application number and the social links.
// Inline styles and tables only (mail apps strip the rest); the social links are text, not icons, because inline SVG
// does not survive mail apps. Pure functions that return strings. NOTHING SENDS THESE: staff actions in the Ops Hub
// will send them later, so there is no trigger anywhere in this app.
// Copy rules: the not-picked email never mentions other awards; the winner email says "Congratulations".
import { esc } from './confirmation';

export type JourneyEmailBase = {
  firstName: string;
  to: string;
  /** Like APP-2026-00016. */
  code: string;
  /** "Fall 2026" and "Legacy Scholarship". */
  term: string;
  award: string;
  /** The cycle's award name (what the student applied for). The footer names it; defaults to `award`. */
  appliedAward?: string;
  /** Absolute address of the Portal, like https://apply.thebtxfoundation.org (no trailing slash). */
  origin: string;
  helpEmail: string;
};

const ink = '#15171a';
const muted = '#545a60';
const line = '#c9cec8';
const font = "'Google Sans Flex','Helvetica Neue',Arial,sans-serif";

type Shell = { title: string; preheader: string; heading: string; body: string; button: { label: string; href: string }; signoff: string; extra?: string };

function shell(i: JourneyEmailBase, s: Shell): string {
  const social = (label: string, href: string) => `<a href="${esc(href)}" style="color:${ink};text-decoration:none">${esc(label)}</a>`;
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(s.title)}</title>
<style>@media (max-width:480px){.o{padding:0 0 16px!important}.c{border-left:0!important;border-right:0!important}.pad{padding:24px 20px 28px!important}.h{font-size:30px!important}.f{padding:16px 20px 0!important}}</style></head>
<body style="margin:0;padding:0;background:#f4f5f2">
<div style="display:none;max-height:0;overflow:hidden">${esc(s.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f2"><tr><td class="o" align="center" style="padding:28px 12px 16px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" class="c" style="width:100%;max-width:600px;background:#ffffff;border:1px solid ${line}">
<tr><td class="pad" style="padding:28px 48px 32px">
<img src="${esc(i.origin)}/btx-logo-on-light.png" alt="The BTX Foundation" height="36" style="display:block;height:36px;width:auto;border:0">
<h1 class="h" style="margin:28px 0 0;font:500 34px/1.2 ${font};letter-spacing:-0.01em;color:${ink}">${esc(s.heading)}</h1>
${s.body}
<p style="margin:24px 0 0"><a href="${esc(s.button.href)}" style="display:inline-block;background:#c99b31;color:${ink};font:600 16px/1 ${font};padding:18px 26px;border-radius:2px;text-decoration:none">${esc(s.button.label)}</a></p>
${s.extra ?? ''}
<p style="margin:16px 0 0;font:16px/1.5 ${font};color:${ink}">${esc(s.signoff)}</p>
</td></tr>
</table>
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px"><tr><td class="f" align="center" style="padding:16px 0 0;font:14px/1.5 ${font};color:${muted}">
You&rsquo;re getting this because you applied for the ${esc(i.term).replace(/ /g, '&nbsp;')} ${esc(i.appliedAward ?? i.award)}. <span style="white-space:nowrap">Application ${esc(i.code)}.</span>
<br><span style="display:inline-block;margin-top:8px">${social('Instagram @btxfoundation', 'https://www.instagram.com/btxfoundation')} &nbsp;&nbsp; ${social('LinkedIn BTX Foundation', 'https://www.linkedin.com/company/thebtxfoundation/')}</span>
</td></tr></table>
</td></tr></table>
</body></html>`;
}

const p = (text: string, top = 12) => `<p style="margin:${top}px 0 0;font:16px/1.5 ${font};color:${ink}">${text}</p>`;
const small = (text: string, top: number) => `<p style="margin:${top}px 0 0;font:15px/1.5 ${font};color:${muted}">${text}</p>`;

// ---- Book your interview ---------------------------------------------------------------------------------------

export type BookEmailInput = JourneyEmailBase & {
  /** The last day to pick a time, like "Fri Oct 9". */
  bookBy: string;
  /** True when the booking deadline has passed (a student who sent free times is still emailed): no "by" date is shown. */
  pastDeadline?: boolean;
};

export const bookSubject = (i: Pick<BookEmailInput, 'bookBy' | 'pastDeadline'>) =>
  i.pastDeadline ? 'Your interview times are open' : `Schedule your interview by ${i.bookBy}`;
const bookUrl = (i: JourneyEmailBase) => `${i.origin}/status/schedule`;

export function bookHtml(i: BookEmailInput): string {
  return shell(i, {
    title: bookSubject(i),
    preheader: i.pastDeadline ? 'Pick your 30-minute video interview.' : `Pick your 30-minute video interview by ${i.bookBy}.`,
    heading: 'Interview times are open.',
    body:
      p(i.pastDeadline ? `Hi ${esc(i.firstName)}, interview times are open. Please pick one on the booking page.` : `Hi ${esc(i.firstName)}, please pick one by ${esc(i.bookBy)}.`) +
      `<p style="margin:18px 0 0;font:500 16px/1.4 ${font};color:${ink}">30 minutes &nbsp;&nbsp;&middot;&nbsp;&nbsp; Video call</p>`,
    button: { label: 'Book your interview', href: bookUrl(i) },
    extra: small("None of the times work? Tell us when you're free on that page.", 20) + small('Questions? Reply to this email.', 4),
    signoff: 'The BTX Foundation',
  }).replace('margin:16px 0 0;font:16px/1.5', 'margin:20px 0 0;font:16px/1.5');
}

export function bookText(i: BookEmailInput): string {
  return [
    i.pastDeadline ? `Hi ${i.firstName}, interview times are open. Please pick one on the booking page.` : `Hi ${i.firstName}, please pick a time for your interview by ${i.bookBy}.`,
    '',
    '30 minutes, video call.',
    '',
    `Book your interview: ${bookUrl(i)}`,
    '',
    "None of the times work? Tell us when you're free on that page.",
    'Questions? Reply to this email.',
    '',
    'The BTX Foundation',
    '',
    `You're getting this because you applied for the ${i.term} ${i.appliedAward ?? i.award}. Application ${i.code}.`,
  ].join('\n');
}

// ---- Decision wording helpers ----------------------------------------------------------------------------------

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** A whole number from 2 to 99 as an English word ("eighteen", "twenty-one"); capitalized for a sentence start. Anything else stays digits. */
export function numberWord(n: number, capitalize = false): string {
  if (!Number.isInteger(n) || n < 2 || n > 99) return String(n);
  const w = n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  return capitalize ? w[0].toUpperCase() + w.slice(1) : w;
}

/** "this fall" from "Fall 2026" (Fall, Spring, Summer or Winter); "this cycle" for any other term. */
export function seasonPhrase(term: string): string {
  const first = term.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  return ['fall', 'spring', 'summer', 'winter'].includes(first) ? `this ${first}` : 'this cycle';
}

/** "Applications open again in spring 2027, and we hope you will apply again." for "Fall 2026"; "fall 2026" for "Spring 2026". */
export function nextCycleSentence(term: string): string {
  const m = term.trim().match(/^(fall|spring)\s+(\d{4})$/i);
  if (m) {
    const fall = m[1].toLowerCase() === 'fall';
    const when = fall ? `spring ${Number(m[2]) + 1}` : `fall ${m[2]}`;
    return `Applications open again in ${when}, and we hope you will apply again.`;
  }
  return 'Applications open again next cycle, and we hope you will apply again.';
}

/** The sentence that says what an award recognizes, by its name; '' for a name we have no wording for. */
export function awardDescription(name: string): string {
  if (/legacy/i.test(name)) return 'The Legacy Scholarship recognizes students who have exhibited dedication and perseverance in pursuing their academic goals, made lasting contributions to their community, and continue to inspire others around them.';
  if (/empower/i.test(name)) return 'The Empower Grant recognizes students who have exhibited perseverance in pursuing their academic goals and a commitment to leadership and service within their community.';
  return '';
}

/** True when the award carries the cycle's own award name (trim, case-insensitive), whatever its kind. */
export function isMainAwardName(name: string, cycleAward: string): boolean {
  return name.trim().toLowerCase() === cycleAward.trim().toLowerCase();
}

const joinSentences = (...parts: string[]) => parts.filter(Boolean).join(' ');
const interviewedLine = (n: number | undefined, term: string, cap: boolean) => (n !== undefined && n >= 2 ? `${numberWord(n, cap)} students interviewed ${seasonPhrase(term)}.` : '');

// ---- Decision: you won -----------------------------------------------------------------------------------------

export type WonEmailInput = JourneyEmailBase & {
  /** The award amount, like "$2,000" (or the "[amount]" placeholder). */
  amount: string;
  /** When the photo and story are due, like "Fri Nov 6" (or "[date]"). */
  photoDue: string;
  /** The cycle's award name (the footer and the "applied for" lines name it). `award` is this student's own award. */
  appliedAward: string;
  /** Submitted applicants who had an active interview booking. Under 2: the sentence is left out. */
  interviewedCount?: number;
  /** True when this student's award carries the cycle's award name (a main award, or an extra award with the same name). */
  mainType?: boolean;
  /** Main-type only: exactly two main-type awards exist and they have the same amount. */
  awardedTwo?: boolean;
  /** Extra-type only: how many main-type awards went to other applicants. */
  mainAwardCount?: number;
};

export const wonSubject = (i: Pick<WonEmailInput, 'award'>) => `You won the ${i.award}`;
const storyUrl = (i: JourneyEmailBase) => `${i.origin}/status/story`;

type WonParts = { intro: string; name: string; amount: string; before: string[]; after: string[] };

function wonParts(i: WonEmailInput): WonParts {
  const mainType = i.mainType !== false;
  const hardWork = 'Your hard work and determination have set you apart, and we are honored to support you.';
  let intro: string;
  let second: string;
  if (mainType) {
    intro = `We are pleased to tell you that the board has selected you to receive the ${i.term} ${i.award} from The BTX Foundation.`;
    second = joinSentences(
      interviewedLine(i.interviewedCount, i.term, true),
      i.awardedTwo ? `The board planned one ${i.appliedAward} and chose to award two, each for ${i.amount}, to you and one other applicant.` : '',
    );
  } else {
    intro = `Thank you for applying for the ${i.term} ${i.appliedAward}. Everyone who interviewed was also considered for extra awards, and we are pleased to tell you that the board has selected you to receive the ${i.award}.`;
    const n = i.mainAwardCount ?? 0;
    const wentTo = n === 1 ? 'another applicant' : `${numberWord(n)} other applicants`;
    second = joinSentences(
      `We had many impressive applicants ${seasonPhrase(i.term)}, which made our decision difficult.`,
      n >= 1 ? `The ${i.appliedAward} went to ${wentTo}, and the board chose you for the ${i.award}.` : `The board chose you for the ${i.award}.`,
    );
  }
  const before = [
    second,
    joinSentences(awardDescription(i.award), hardWork),
    `The BTX Foundation is grateful to our donors for their support of our mission and scholarship program, and we share each scholar's story with them. Please send a photo and a few lines about yourself (research, projects, work experience, interests) by ${i.photoDue}. They go on your scholar page on the BTX website, on our social media and in our newsletter.`,
  ].filter(Boolean);
  const after = [
    'During the award term you must be enrolled full-time (at least 12 credits) and maintain a cumulative GPA of at least 2.5. The award may be used for tuition, textbooks, fees, supplies and other costs directly related to your academic or career development. It is not renewed automatically. We also encourage you to complete the FAFSA each year by the University of Maryland deadline, because many scholarships have a financial need requirement.',
    'We will email you separately about how and when the award is paid.',
    'Board members and past BTX scholars can talk with you about your classes, internships and plans. Reply to this email any time you would like to be connected with one of us. We are also starting a certification program, where BTX pays the exam fee for a professional certification, and we will email you when it opens.',
    'If you share the news, tag @btxfoundation on Instagram and BTX Foundation on LinkedIn.',
    'Congratulations on being chosen for this award. We wish you great success this academic year and in your career.',
  ];
  return { intro, name: i.award, amount: i.amount, before, after };
}

export function wonHtml(i: WonEmailInput): string {
  const w = wonParts(i);
  const label = (t: string) => `<span style="font-weight:600">${t}</span>`;
  const award = `<p style="margin:16px 0 0;font:16px/1.5 ${font};color:${ink}">${label('Award name:')} ${esc(w.name)}<br>${label('Award amount:')} ${esc(w.amount)}</p>`;
  return shell(i, {
    title: wonSubject(i),
    preheader: `The board picked you for the ${i.term} ${i.award}.`,
    heading: `Congratulations, ${i.firstName}.`,
    body: p(esc(w.intro)) + award + w.before.map((t) => p(esc(t), 16)).join(''),
    button: { label: 'Add your photo and story', href: storyUrl(i) },
    extra: w.after.map((t) => p(esc(t), 16)).join(''),
    signoff: 'The BTX Foundation board',
  });
}

export function wonText(i: WonEmailInput): string {
  const w = wonParts(i);
  return [
    `Congratulations, ${i.firstName}.`,
    '',
    w.intro,
    '',
    `Award name: ${w.name}`,
    `Award amount: ${w.amount}`,
    '',
    ...w.before.flatMap((t) => [t, '']),
    `Add your photo and story: ${storyUrl(i)}`,
    '',
    ...w.after.flatMap((t) => [t, '']),
    'The BTX Foundation board',
    '',
    `You're getting this because you applied for the ${i.term} ${i.appliedAward}. Application ${i.code}.`,
  ].join('\n');
}

// ---- Decision: not picked (never mentions other awards) --------------------------------------------------------

// `interviewed` (default true) is false for an applicant who never held an interview: her version has no interview wording.
export type NotPickedEmailInput = JourneyEmailBase & {
  interviewed?: boolean;
  /** Submitted applicants who had an active interview booking. Under 2: the sentence is left out. */
  interviewedCount?: number;
};

export const notPickedSubject = (i: Pick<NotPickedEmailInput, 'award' | 'appliedAward'>) => `Your ${i.appliedAward ?? i.award} application`;
const statusUrl = (i: JourneyEmailBase) => `${i.origin}/status`;

function notPickedParts(i: NotPickedEmailInput): { before: string[]; after: string[] } {
  const interviewed = i.interviewed !== false;
  const season = seasonPhrase(i.term);
  const refusal = `We are not able to award you the ${i.award} this time.`;
  const first = interviewed
    ? joinSentences(
        `Thank you for applying for the ${i.term} ${i.award} and for interviewing with our board.`,
        i.interviewedCount !== undefined && i.interviewedCount >= 2
          ? `${numberWord(i.interviewedCount, true)} students interviewed ${season}, and we had many impressive applicants, which made our decision difficult.`
          : `We had many impressive applicants ${season}, which made our decision difficult.`,
        refusal,
      )
    : joinSentences(`Thank you for applying for the ${i.term} ${i.award}.`, `We had many impressive applicants ${season}, which made our decision difficult.`, refusal);
  const before = [
    first,
    `Please don't be discouraged by this outcome. Your hard work and dedication to your studies are commendable, and we encourage you to keep pursuing your academic goals. ${nextCycleSentence(i.term)}`,
    ...(interviewed ? ['If you would like to know how your interview went, reply to this email and your interviewers will send you a few notes.'] : []),
    'We also hope you will stay connected with BTX. Board members and past BTX scholars can talk with you about your classes, internships and plans. We are starting a certification program too, where BTX pays the exam fee for a professional certification. Reply to this email to be connected with a mentor or added to the certification list.',
    'You can follow @btxfoundation on Instagram and BTX Foundation on LinkedIn to hear when applications open.',
  ];
  return { before, after: ['We wish you the very best in your studies.'] };
}

export function notPickedHtml(i: NotPickedEmailInput): string {
  const w = notPickedParts(i);
  return shell(i, {
    title: notPickedSubject(i),
    preheader: `An update on your ${i.term} ${i.award} application.`,
    heading: `Thank you, ${i.firstName}.`,
    body: w.before.map((t, n) => p(esc(t), n === 0 ? 12 : 16)).join(''),
    button: { label: 'See other ways BTX can help', href: statusUrl(i) },
    extra: w.after.map((t) => p(esc(t), 16)).join(''),
    signoff: 'The BTX Foundation board',
  });
}

export function notPickedText(i: NotPickedEmailInput): string {
  const w = notPickedParts(i);
  return [
    `Thank you, ${i.firstName}.`,
    '',
    ...w.before.flatMap((t) => [t, '']),
    `See other ways BTX can help: ${statusUrl(i)}`,
    '',
    ...w.after.flatMap((t) => [t, '']),
    'The BTX Foundation board',
    '',
    `You're getting this because you applied for the ${i.term} ${i.appliedAward ?? i.award}. Application ${i.code}.`,
  ].join('\n');
}
