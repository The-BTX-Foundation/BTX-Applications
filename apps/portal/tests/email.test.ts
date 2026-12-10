import { describe, expect, it } from 'vitest';
import { awardDescription, nextCycleSentence, numberWord, seasonPhrase, bookHtml, bookSubject, bookText, confirmationHtml, confirmationSubject, confirmationText, esc, notPickedHtml, notPickedSubject, notPickedText, wonHtml, wonSubject, wonText, type ConfirmationInput } from '@btx/emails';

const input: ConfirmationInput = {
  firstName: 'Ebony',
  to: 'ecoleman@terpmail.umd.edu',
  code: 'APP-2026-00016',
  submittedLabel: 'Sat Sep 12, 4:52 PM',
  term: 'Fall 2026',
  award: 'Legacy Scholarship',
  interviewWeeks: 'Sep 15 to Oct 9',
  decisionDate: 'Fri Oct 23',
  statusUrl: 'https://apply.example.org/status',
  helpEmail: 'info@thebtxfoundation.org',
};

describe('confirmation email', () => {
  it('names the application number in the subject, the html and the text', () => {
    expect(confirmationSubject(input)).toContain('APP-2026-00016');
    expect(confirmationHtml(input)).toContain('APP-2026-00016');
    expect(confirmationText(input)).toContain('APP-2026-00016');
  });
  it('links to the status page and says what happens next', () => {
    const html = confirmationHtml(input);
    expect(html).toContain('href="https://apply.example.org/status"');
    expect(html).toContain('Sep 15 to Oct 9');
    expect(html).toContain('Fri Oct 23');
    expect(confirmationText(input)).toContain('https://apply.example.org/status');
  });
  it('says decision by email after the interviews when the cycle has no decision date yet', () => {
    const none = { ...input, decisionDate: null };
    expect(confirmationHtml(none)).toContain('Decision by email after the interviews.');
    expect(confirmationText(none)).toContain('Decision by email after the interviews.');
    expect(confirmationHtml(none)).not.toContain('[date]');
  });
  it('escapes anything a student typed', () => {
    const html = confirmationHtml({ ...input, firstName: '<script>alert(1)</script>' });
    expect(html).not.toContain('<script>alert');
    expect(esc('a & "b" <c>')).toBe('a &amp; &quot;b&quot; &lt;c&gt;');
  });
});


const base = { firstName: 'Ebony', to: 'ecoleman@terpmail.umd.edu', code: 'APP-2026-00016', term: 'Fall 2026', award: 'Legacy Scholarship', origin: 'https://apply.example.org', helpEmail: 'info@thebtxfoundation.org' };

describe('book your interview email', () => {
  const i = { ...base, bookBy: 'Fri Oct 9' };
  it('puts the deadline in the subject and links straight to the booking page', () => {
    expect(bookSubject(i)).toBe('Schedule your interview by Fri Oct 9');
    expect(bookHtml(i)).toContain('href="https://apply.example.org/status/schedule"');
    expect(bookText(i)).toContain('https://apply.example.org/status/schedule');
  });
  it('uses the drafts\' copy', () => {
    const html = bookHtml(i);
    expect(html).toContain('Interview times are open.');
    expect(html).toContain('Hi Ebony, please pick one by Fri Oct 9.');
    expect(html).toContain("None of the times work? Tell us when you're free on that page.");
  });
  it('escapes a typed name', () => {
    expect(bookHtml({ ...i, firstName: '<b>x</b>' })).not.toContain('<b>x</b>');
  });
});

describe('decision emails', () => {
  const won = { ...base, amount: '$2,500', photoDue: 'Friday, December 18', appliedAward: 'Legacy Scholarship', interviewedCount: 18, mainType: true, awardedTwo: true, mainAwardCount: 2 };
  const extra = { ...base, award: 'Empower Grant', amount: '$500', photoDue: 'Friday, December 18', appliedAward: 'Legacy Scholarship', interviewedCount: 18, mainType: false, mainAwardCount: 2 };
  const nothing = (s: string) => expect(s).not.toMatch(/[–—]/);

  it('the winner email follows the approved wording and links to the photo and blurb page', () => {
    expect(wonSubject(won)).toBe('Congratulations! BTX Foundation Legacy Award');
    const html = wonHtml(won);
    expect(html).toContain('Dear Ebony,');
    expect(html).not.toContain('<h1');
    expect(html).toContain('<span style="font-weight:600">Award Name:</span> Legacy Scholarship');
    expect(html).toContain('href="https://apply.example.org/status/story"');
    expect(html).toContain('Sincerely,<br>The BTX Foundation Board');
    expect((html.match(/<li /g) ?? []).length).toBe(4);
    const text = wonText(won);
    expect(text.startsWith('Dear Ebony,\n\nWe are pleased to inform you that you have been selected to receive the Legacy Scholarship from The BTX Foundation for the Fall 2026 semester.\n\nAward Name: Legacy Scholarship\nAward Amount: $2,500\n')).toBe(true);
    expect(text).toContain('We had two exceptional applicants this fall, so the board chose to award two Legacy Scholarships, to you and one other student.');
    expect(text).toContain('we ask you to send us the following no later than 8 pm on Friday, December 18:');
    expect(text).toContain('- 1 to 3 sentences on what this award means to you.\n- Your preferred method of receiving your award funds, Zelle or Cash App, with the phone number, email, or $Cashtag we should send them to.');
    expect(text).toContain('Use the button below for your photo and blurb, and reply to this email with the other two.\n\nAdd your photo and blurb: https://apply.example.org/status/story');
    expect(text).toContain('Congratulations on being chosen for this award! We wish you great success in the upcoming academic year and in your future endeavors.\n\nSincerely,\n\nThe BTX Foundation Board');
    expect(text).not.toMatch(/GPA|FAFSA|certification|Cohort|students interviewed/);
  });
  it('shows the "two exceptional applicants" sentence only when two equal main-type awards exist', () => {
    const one = wonText({ ...won, awardedTwo: false, mainAwardCount: 1 });
    expect(one).not.toContain('two exceptional applicants');
    expect(one).toContain('This award recognizes students who have exhibited dedication and perseverance');
  });
  it('the extra-award email opens with the main award news, then the grant, and shares the Update subject', () => {
    const text = wonText(extra);
    const html = wonHtml(extra);
    expect(wonSubject(extra)).toBe('BTX Foundation Legacy Award - Update');
    expect(text).toContain('Thank you for your application for the Legacy Scholarship. We had many impressive applicants this year, which made our decision difficult. Unfortunately, we are not able to award you the Legacy Scholarship at this time.');
    expect(text).toContain("However, we are pleased to inform you that the board has selected you as a recipient of the BTX Foundation's Empower Grant in the amount of $500. This grant recognizes students who have demonstrated academic excellence and a commitment to leadership and service within their local community.");
    expect(text).toContain('Award Name: Empower Grant\nAward Amount: $500');
    expect(text).toContain('receiving your grant funds, Zelle or Cash App');
    expect(text).not.toContain('two exceptional applicants');
    expect(text).toContain('you applied for the Fall 2026 Legacy Scholarship. Application');
    expect(html).toMatch(/applied for the Fall&nbsp;2026 Legacy Scholarship\./);
  });
  it('looks up the award description by name', () => {
    expect(awardDescription('BTX Empower Grant')).toContain('commitment to leadership and service');
    expect(awardDescription('Persistence Award')).toBe('');
    const unknown = wonText({ ...won, award: 'Persistence Award', mainType: false, awardedTwo: false });
    expect(unknown).toContain("the BTX Foundation's Persistence Award in the amount of $2,500.\n");
    expect(unknown).toContain('receiving your award funds');
  });
  it('writes the number word, season and next cycle', () => {
    expect(numberWord(2)).toBe('two');
    expect(numberWord(18, true)).toBe('Eighteen');
    expect(numberWord(1)).toBe('1');
    expect(seasonPhrase('Fall 2026')).toBe('this fall');
    expect(seasonPhrase('2026 cycle')).toBe('this cycle');
    expect(nextCycleSentence('Fall 2026')).toBe('Applications open again in spring 2027, and we hope you will consider applying again.');
    expect(nextCycleSentence('Spring 2027')).toBe('Applications open again in fall 2027, and we hope you will consider applying again.');
    expect(nextCycleSentence('Round 3')).toBe('Applications open again next cycle, and we hope you will consider applying again.');
  });
  it('the not-picked email (interviewed) follows the approved wording', () => {
    const i = { ...base, interviewed: true, interviewedCount: 18 };
    expect(notPickedSubject(i)).toBe('BTX Foundation Legacy Award - Update');
    const text = notPickedText(i);
    expect(text.startsWith('Dear Ebony,\n\nThank you for your application for the Legacy Scholarship from The BTX Foundation, and for interviewing with our board. We had many impressive applicants this year, which made our decision difficult. Unfortunately, we are not able to award you the Legacy Scholarship at this time.\n')).toBe(true);
    expect(text).toContain('Applications open again in spring 2027, and we hope you will consider applying again.');
    expect(text).toContain("we wish you the very best in your academic journey.\n\nSincerely,\n\nThe BTX Foundation Board");
    expect(text).not.toMatch(/See other ways|certification|how your interview went/);
    const html = notPickedHtml(i);
    expect(html).toContain('Dear Ebony,');
    expect(html).not.toContain('display:inline-block;background:#c99b31');
  });
  it('the not-picked email never mentions other awards, trips, or selling', () => {
    const html = notPickedHtml(base) + notPickedText(base);
    expect(html).not.toMatch(/other award|another award|empower|trip/i);
    expect(html).not.toMatch(/Congratulations/);
  });
  it('the not-interviewed version has no interview wording at all', () => {
    const none = { ...base, interviewed: false, interviewedCount: 18 };
    expect(notPickedText(none)).not.toMatch(/interview/i);
    expect(notPickedHtml(none)).not.toMatch(/interview/i);
    expect(notPickedText(none)).toContain('Thank you for your application for the Legacy Scholarship from The BTX Foundation. We had many impressive applicants this year');
  });
  it('no email contains an em or en dash, and every value is escaped', () => {
    for (const s of [wonHtml(won), wonText(won), wonHtml(extra), wonText(extra), notPickedHtml(base), notPickedText(base), notPickedHtml({ ...base, interviewed: false }), notPickedText({ ...base, interviewed: false })]) nothing(s);
    expect(wonHtml({ ...won, award: '<i>x</i>', appliedAward: '<u>y</u>', amount: '<b>z</b>' })).not.toMatch(/<i>x|<u>y|<b>z/);
  });
  it('every journey email uses LinkedIn, never X', () => {
    for (const h of [bookHtml({ ...base, bookBy: 'x' }), wonHtml(won), notPickedHtml(base)]) {
      expect(h).toContain('LinkedIn');
      expect(h).not.toMatch(/twitter|\bX\b \(/i);
    }
  });
});
