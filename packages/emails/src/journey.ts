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

type Shell = { title: string; preheader: string; heading?: string; body: string; button?: { label: string; href: string }; signoff: string; extra?: string };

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
${s.heading ? `<h1 class="h" style="margin:28px 0 0;font:500 34px/1.2 ${font};letter-spacing:-0.01em;color:${ink}">${esc(s.heading)}</h1>` : ''}
${s.body}
${s.button ? `<p style="margin:24px 0 0"><a href="${esc(s.button.href)}" style="display:inline-block;background:#c99b31;color:${ink};font:600 16px/1 ${font};padding:18px 26px;border-radius:2px;text-decoration:none">${esc(s.button.label)}</a></p>` : ''}
${s.extra ?? ''}
<p style="margin:16px 0 0;font:16px/1.5 ${font};color:${ink}">${s.signoff.split('\n').map(esc).join('<br>')}</p>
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

/** "Applications open again in spring 2027, and we hope you will consider applying again." for "Fall 2026"; "fall 2026" for "Spring 2026". */
export function nextCycleSentence(term: string): string {
  const m = term.trim().match(/^(fall|spring)\s+(\d{4})$/i);
  if (m) {
    const fall = m[1].toLowerCase() === 'fall';
    const when = fall ? `spring ${Number(m[2]) + 1}` : `fall ${m[2]}`;
    return `Applications open again in ${when}, and we hope you will consider applying again.`;
  }
  return 'Applications open again next cycle, and we hope you will consider applying again.';
}

/** The sentence that says what an award recognizes, by its name; '' for a name we have no wording for. */
export function awardDescription(name: string): string {
  if (/empower grant/i.test(name)) return 'This grant recognizes students who have demonstrated academic excellence and a commitment to leadership and service within their local community.';
  return '';
}

/** True when the award carries the cycle's own award name (trim, case-insensitive), whatever its kind. */
export function isMainAwardName(name: string, cycleAward: string): boolean {
  return name.trim().toLowerCase() === cycleAward.trim().toLowerCase();
}

const joinSentences = (...parts: string[]) => parts.filter(Boolean).join(' ');

// ---- Decision: you won -----------------------------------------------------------------------------------------
// Wording follows the award emails BTX sent in Spring 2024 (approved Dec 2026): "Dear Name,", the award name and amount,
// the four things we ask a winner for, and "Sincerely, The BTX Foundation Board".

export type WonEmailInput = JourneyEmailBase & {
  /** The award amount, like "$2,000" (or the "[amount]" placeholder). */
  amount: string;
  /** When the photo and blurb are due, like "Friday, December 18" (or "[date]"). */
  photoDue: string;
  /** The cycle's award name (the footer and the "applied for" lines name it). `award` is this student's own award. */
  appliedAward: string;
  /** Kept for callers; the wording no longer uses it. */
  interviewedCount?: number;
  /** True when this student's award carries the cycle's award name (a main award, or an extra award with the same name). */
  mainType?: boolean;
  /** Main-type only: exactly two main-type awards exist and they have the same amount. */
  awardedTwo?: boolean;
  /** Kept for callers; the wording no longer uses it. */
  mainAwardCount?: number;
};

/** "Legacy Award" from "Legacy Scholarship"; any other name gets " Award" added unless it already ends in Award. */
export function shortAwardName(cycleAward: string): string {
  const base = cycleAward.trim().replace(/\s+scholarship$/i, '');
  return /award$/i.test(base) ? base : `${base} Award`;
}

const updateSubject = (cycleAward: string) => `BTX Foundation ${shortAwardName(cycleAward)} - Update`;

/** Main-type winners get the Congratulations subject; an extra award shares the "Update" subject with the not-selected email. */
export const wonSubject = (i: Pick<WonEmailInput, 'award'> & { appliedAward?: string; mainType?: boolean }) =>
  i.mainType !== false ? `Congratulations! BTX Foundation ${shortAwardName(i.appliedAward ?? i.award)}` : updateSubject(i.appliedAward ?? i.award);
const storyUrl = (i: JourneyEmailBase) => `${i.origin}/status/story`;

const SIGNOFF = 'Sincerely,\nThe BTX Foundation Board';
const STAY_CONNECTED = 'We also hope you will stay connected with BTX. Board members and past BTX scholars can talk with you about your classes, internships, and plans, and you can reply to this email any time to be connected with one of us.';

type WonParts = { intro: string[]; name: string; amount: string; before: string[]; ask: string; items: string[]; use: string; after: string[] };

function wonParts(i: WonEmailInput): WonParts {
  const mainType = i.mainType !== false;
  const funds = /grant$/i.test(i.award.trim()) ? 'grant' : 'award';
  const recognizes = 'This award recognizes students who have exhibited dedication and perseverance in pursuing their academic goals. Your hard work and determination have set you apart, and we are honored to support you on your educational journey.';
  let intro: string[];
  const before: string[] = [];
  if (mainType) {
    intro = [`We are pleased to inform you that you have been selected to receive the ${i.award} from The BTX Foundation for the ${i.term} semester.`];
    if (i.awardedTwo) before.push(`We had two exceptional applicants ${seasonPhrase(i.term)}, so the board chose to award two ${i.appliedAward}s, to you and one other student.`);
  } else {
    intro = [
      `Thank you for your application for the ${i.appliedAward}. We had many impressive applicants this year, which made our decision difficult. Unfortunately, we are not able to award you the ${i.appliedAward} at this time.`,
      joinSentences(`However, we are pleased to inform you that the board has selected you as a recipient of the BTX Foundation's ${i.award} in the amount of ${i.amount}.`, awardDescription(i.award)),
    ];
  }
  before.push(recognizes);
  return {
    intro,
    name: i.award,
    amount: i.amount,
    before,
    ask: `The BTX Foundation is grateful to our donors for their support of our mission and scholarship program. As such, we ask you to send us the following no later than 8 pm on ${i.photoDue}:`,
    items: [
      'A professional photo that can be shared on our social media, website, and newsletter.',
      'A small blurb about yourself, including your year, major, and any research, projects, work experience, or interests, that can be shared on our social media, website, and newsletter.',
      '1 to 3 sentences on what this award means to you.',
      `Your preferred method of receiving your ${funds} funds, Zelle or Cash App, with the phone number, email, or $Cashtag we should send them to.`,
    ],
    use: 'Use the button below for your photo and blurb, and reply to this email with the other two.',
    after: [
      STAY_CONNECTED,
      `If you have any questions about your award, please feel free to contact us at ${i.helpEmail}.`,
      'Congratulations on being chosen for this award! We wish you great success in the upcoming academic year and in your future endeavors.',
    ],
  };
}

export function wonHtml(i: WonEmailInput): string {
  const w = wonParts(i);
  const label = (t: string) => `<span style="font-weight:600">${t}</span>`;
  const award = `<p style="margin:16px 0 0;font:16px/1.5 ${font};color:${ink}">${label('Award Name:')} ${esc(w.name)}<br>${label('Award Amount:')} ${esc(w.amount)}</p>`;
  const list = `<ul style="margin:12px 0 0;padding:0 0 0 22px;font:16px/1.5 ${font};color:${ink}">${w.items.map((t) => `<li style="margin:6px 0 0">${esc(t)}</li>`).join('')}</ul>`;
  return shell(i, {
    title: wonSubject(i),
    preheader: `The board selected you for the ${i.term} ${i.award}.`,
    body: p(esc(`Dear ${i.firstName},`), 28) + w.intro.map((t) => p(esc(t), 16)).join('') + award + w.before.map((t) => p(esc(t), 16)).join('') + p(esc(w.ask), 16) + list + p(esc(w.use), 16),
    button: { label: 'Add your photo and blurb', href: storyUrl(i) },
    extra: w.after.map((t) => p(esc(t), 16)).join(''),
    signoff: SIGNOFF,
  });
}

export function wonText(i: WonEmailInput): string {
  const w = wonParts(i);
  return [
    `Dear ${i.firstName},`,
    '',
    ...w.intro.flatMap((t) => [t, '']),
    `Award Name: ${w.name}`,
    `Award Amount: ${w.amount}`,
    '',
    ...w.before.flatMap((t) => [t, '']),
    w.ask,
    '',
    ...w.items.map((t) => `- ${t}`),
    '',
    w.use,
    '',
    `Add your photo and blurb: ${storyUrl(i)}`,
    '',
    ...w.after.flatMap((t) => [t, '']),
    'Sincerely,',
    '',
    'The BTX Foundation Board',
    '',
    `You're getting this because you applied for the ${i.term} ${i.appliedAward}. Application ${i.code}.`,
  ].join('\n');
}

// ---- Decision: not picked (never mentions other awards) --------------------------------------------------------

// `interviewed` (default true) is false for an applicant who never held an interview: her version has no interview wording.
export type NotPickedEmailInput = JourneyEmailBase & {
  interviewed?: boolean;
  /** Kept for callers; the wording no longer uses it. */
  interviewedCount?: number;
};

export const notPickedSubject = (i: Pick<NotPickedEmailInput, 'award' | 'appliedAward'>) => updateSubject(i.appliedAward ?? i.award);

function notPickedParts(i: NotPickedEmailInput): string[] {
  const interviewed = i.interviewed !== false;
  return [
    `Thank you for your application for the ${i.award} from The BTX Foundation${interviewed ? ', and for interviewing with our board' : ''}. We had many impressive applicants this year, which made our decision difficult. Unfortunately, we are not able to award you the ${i.award} at this time.`,
    `Please don't be discouraged by this outcome. Your hard work and dedication to your studies are commendable, and we encourage you to continue pursuing your academic goals. ${nextCycleSentence(i.term)}`,
    'We also hope you will stay connected with BTX. Board members and past BTX scholars can talk with you about your classes, internships, and plans, and you can reply to this email to be connected with one of us. You can follow @btxfoundation on Instagram and BTX Foundation on LinkedIn to hear when applications open.',
    "Thank you for your interest in The BTX Foundation's scholarship program, and we wish you the very best in your academic journey.",
  ];
}

export function notPickedHtml(i: NotPickedEmailInput): string {
  const w = notPickedParts(i);
  return shell(i, {
    title: notPickedSubject(i),
    preheader: `An update on your ${i.term} ${i.award} application.`,
    body: p(esc(`Dear ${i.firstName},`), 28) + w.map((t) => p(esc(t), 16)).join(''),
    signoff: SIGNOFF,
  });
}

export function notPickedText(i: NotPickedEmailInput): string {
  const w = notPickedParts(i);
  return [
    `Dear ${i.firstName},`,
    '',
    ...w.flatMap((t) => [t, '']),
    'Sincerely,',
    '',
    'The BTX Foundation Board',
    '',
    `You're getting this because you applied for the ${i.term} ${i.appliedAward ?? i.award}. Application ${i.code}.`,
  ].join('\n');
}
