import { describe, expect, it } from 'vitest';
import { awardDescription, nextCycleSentence, numberWord, seasonPhrase, bookHtml, bookSubject, bookText, confirmationHtml, confirmationSubject, confirmationText, esc, notPickedHtml, notPickedText, wonHtml, wonSubject, wonText, type ConfirmationInput } from '@btx/emails';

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
  const won = { ...base, amount: '$2,500', photoDue: 'Fri Dec 18', appliedAward: 'Legacy Scholarship', interviewedCount: 18, mainType: true, awardedTwo: true, mainAwardCount: 2 };
  const extra = { ...base, award: 'BTX Empower Grant', amount: '$500', photoDue: 'Fri Dec 18', appliedAward: 'Legacy Scholarship', interviewedCount: 18, mainType: false, mainAwardCount: 2 };
  const nothing = (s: string) => expect(s).not.toMatch(/[–—]/);

  it('the winner email says Congratulations and links to the photo and story page', () => {
    expect(wonSubject(won)).toBe('You won the Legacy Scholarship');
    const html = wonHtml(won);
    expect(html).toContain('Congratulations, Ebony.');
    expect(html).toContain('$2,500');
    expect(html).toContain('<span style="font-weight:600">Award name:</span> Legacy Scholarship');
    expect(html).toContain('href="https://apply.example.org/status/story"');
    const text = wonText(won);
    expect(text).toContain('Award name: Legacy Scholarship\nAward amount: $2,500');
    expect(text).toContain('Eighteen students interviewed this fall. The board planned one Legacy Scholarship and chose to award two, each for $2,500, to you and one other applicant.');
    expect(text).toContain('by Fri Dec 18.');
    expect(text).toContain('Add your photo and story: https://apply.example.org/status/story');
    expect(text.indexOf('Add your photo')).toBeLessThan(text.indexOf('During the award term'));
    expect(text.indexOf('We wish you great success')).toBeLessThan(text.indexOf('The BTX Foundation board'));
  });
  it('shows the "chose to award two" sentence only when two equal main-type awards exist', () => {
    expect(wonText(won)).toContain('chose to award two, each for $2,500');
    const one = wonText({ ...won, awardedTwo: false, mainAwardCount: 1 });
    expect(one).not.toContain('chose to award two');
    expect(one).toContain('Eighteen students interviewed this fall.');
    const noCount = wonText({ ...won, awardedTwo: false, interviewedCount: 1 });
    expect(noCount).not.toContain('students interviewed');
    expect(noCount).toContain('Legacy Scholarship recognizes');
  });
  it('the extra-award email names the applied award in the body and footer, with the right "went to" phrase', () => {
    const text = wonText(extra);
    const html = wonHtml(extra);
    expect(wonSubject(extra)).toBe('You won the BTX Empower Grant');
    expect(text).toContain('Thank you for applying for the Fall 2026 Legacy Scholarship. Everyone who interviewed was also considered for extra awards, and we are pleased to tell you that the board has selected you to receive the BTX Empower Grant.');
    expect(text).toContain('We had many impressive applicants this fall, which made our decision difficult. The Legacy Scholarship went to two other applicants, and the board chose you for the BTX Empower Grant.');
    expect(text).toContain('The Empower Grant recognizes students');
    expect(text).toContain('you applied for the Fall 2026 Legacy Scholarship. Application');
    expect(html).toMatch(/applied for the Fall&nbsp;2026 Legacy Scholarship\./);
    expect(html).not.toContain('applied for the Fall&nbsp;2026 BTX Empower Grant');
    expect(wonText({ ...extra, mainAwardCount: 1 })).toContain('The Legacy Scholarship went to another applicant, and');
    expect(wonText({ ...extra, mainAwardCount: 3 })).toContain('went to three other applicants');
  });
  it('looks up the award description by name', () => {
    expect(awardDescription('BTX Legacy Scholarship')).toContain('dedication and perseverance');
    expect(awardDescription('BTX Empower Grant')).toContain('commitment to leadership and service');
    expect(awardDescription('Persistence Award')).toBe('');
    const unknown = wonText({ ...won, award: 'Persistence Award', mainType: false, awardedTwo: false });
    expect(unknown).toContain('\n\nYour hard work and determination have set you apart, and we are honored to support you.\n');
    expect(unknown).not.toContain('recognizes students');
  });
  it('writes the number word, season and next cycle', () => {
    expect(numberWord(2)).toBe('two');
    expect(numberWord(18, true)).toBe('Eighteen');
    expect(numberWord(21)).toBe('twenty-one');
    expect(numberWord(40, true)).toBe('Forty');
    expect(numberWord(99)).toBe('ninety-nine');
    expect(numberWord(1)).toBe('1');
    expect(numberWord(100)).toBe('100');
    expect(seasonPhrase('Fall 2026')).toBe('this fall');
    expect(seasonPhrase('Spring 2027')).toBe('this spring');
    expect(seasonPhrase('2026 cycle')).toBe('this cycle');
    expect(nextCycleSentence('Fall 2026')).toBe('Applications open again in spring 2027, and we hope you will apply again.');
    expect(nextCycleSentence('Spring 2027')).toBe('Applications open again in fall 2027, and we hope you will apply again.');
    expect(nextCycleSentence('Round 3')).toBe('Applications open again next cycle, and we hope you will apply again.');
  });
  it('the not-picked email (interviewed) follows the approved wording', () => {
    const i = { ...base, interviewed: true, interviewedCount: 18 };
    const text = notPickedText(i);
    expect(text).toContain('Thank you for applying for the Fall 2026 Legacy Scholarship and for interviewing with our board. Eighteen students interviewed this fall, and we had many impressive applicants, which made our decision difficult. We are not able to award you the Legacy Scholarship this time.');
    expect(text).toContain('Applications open again in spring 2027, and we hope you will apply again.');
    expect(text).toContain('If you would like to know how your interview went');
    expect(text).toContain('See other ways BTX can help: https://apply.example.org/status\n\nWe wish you the very best in your studies.');
    expect(notPickedText({ ...i, interviewedCount: 1 })).toContain('and for interviewing with our board. We had many impressive applicants this fall, which made our decision difficult.');
    expect(notPickedHtml(i)).toContain('Thank you, Ebony.');
  });
  it('the not-picked email never mentions other awards, trips, or selling', () => {
    const html = notPickedHtml(base) + notPickedText(base);
    expect(html).not.toMatch(/other award|another award|empowerment|trip/i);
    expect(html).not.toMatch(/Congratulations/);
  });
  it('the not-interviewed version has no interview wording at all', () => {
    const none = { ...base, interviewed: false, interviewedCount: 18 };
    expect(notPickedText(none)).not.toMatch(/interview/i);
    expect(notPickedHtml(none)).not.toMatch(/interview/i);
    expect(notPickedText(none)).toContain('Thank you for applying for the Fall 2026 Legacy Scholarship. We had many impressive applicants this fall, which made our decision difficult.');
    expect(notPickedHtml(none)).toContain('Thank you, Ebony.');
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
