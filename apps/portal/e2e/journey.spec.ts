import { expect, test } from '@playwright/test';

// The screens after she submits, in mock mode (no database): every status state, booking, changing the time, "None of
// these times work", the decision and the photo and story page, plus the emails. No sending happens anywhere.

const states: [string, RegExp][] = [
  ['before-booking', /Your turn, Ebony\./],
  ['sent', /Finding you a time, Ebony\./],
  ['booked', /You're booked, Ebony\./],
  ['switched', /Switched to Wed.Oct.7, Ebony\./],
  ['soon', /Two days to go, Ebony\./],
  ['today', /Good luck today, Ebony\./],
  ['after', /Interview done, Ebony\./],
  ['won', /Congratulations, Ebony\./],
  ['won-sent', /Congratulations, Ebony\./],
  ['not-picked', /Thank you, Ebony\./],
];

for (const [demo, heading] of states) {
  test(`status state ${demo}`, async ({ page }) => {
    await page.goto(`/status?demo=${demo}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    await page.goto(`/status?demo=${demo}-stress`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Adaeze-Grace');
  });
}

test('the waiting screen is still the default in mock mode', async ({ page }) => {
  await page.goto('/status');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Application submitted.');
});

test('book an open time from the status screen', async ({ page }) => {
  await page.goto('/status?demo=before-booking');
  await page.getByRole('link', { name: 'Book your interview' }).click();
  await expect(page).toHaveURL(/\/status\/schedule/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Schedule your interview.');
  // nothing picked: the book button asks for a time
  await page.getByRole('button', { name: 'Book Tue Oct 6, 6:00 PM' }).click(); // the sample frame has Oct 6 picked
  await expect(page).toHaveURL(/demo=booked/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("You're booked, Ebony.");
  await expect(page.getByText('Tue Oct 6', { exact: true }).first()).toBeVisible();
});

test('pick a different time before booking', async ({ page }) => {
  await page.goto('/status/schedule?demo=schedule');
  await page.getByRole('button', { name: 'Wed Sep 16, 12:00 PM', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Wed Sep 16, 12:00 PM', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Book Wed Sep 16, 12:00 PM' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("You're booked, Ebony.");
  await expect(page.getByText('Wed Sep 16', { exact: true }).first()).toBeVisible();
});

test('the time was just taken', async ({ page }) => {
  await page.goto('/status/schedule?demo=taken');
  await expect(page.getByRole('status').filter({ hasText: 'was just taken' })).toHaveText('Tue Oct 6 at 6:00 PM was just taken. Pick another time.');
  await expect(page.getByRole('button', { name: 'Tue Oct 6, 6:00 PM', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Book a time' }).click();
  await expect(page.locator('main [role=alert]')).toContainText('Pick a time first.');
});

test('change your time switches at once', async ({ page }) => {
  await page.goto('/status?demo=soon');
  await page.getByRole('link', { name: 'Change your time' }).click();
  await expect(page).toHaveURL(/\/status\/change/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Change your time.');
  await expect(page.getByText('Your time now').first()).toBeVisible();
  await page.getByRole('button', { name: 'Thu Oct 8, 6:00 PM', exact: true }).click();
  await page.getByRole('button', { name: 'Switch to Thu Oct 8, 6:00 PM' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Switched to Thu');
});

test('none of these times work: typed times are read back, fixed and sent', async ({ page }) => {
  await page.goto('/status/schedule?demo=schedule');
  await page.getByRole('link', { name: 'None of these times work' }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("Tell us when you're free.");
  await page.getByLabel('When are you free?').fill('weeknights after 6');
  await page.getByRole('button', { name: 'Show my times' }).click();
  await expect(page.getByText('Here’s what we read. Fix anything that’s off.')).toBeVisible();
  const row = page.getByRole('listitem').filter({ hasText: 'Wed Sep 16' });
  await expect(row.getByRole('button', { name: 'Change 6 to 9 PM on Wed Sep 16' })).toBeVisible();
  // remove Wednesday, change Thursday's end, add a Saturday
  await row.getByRole('button', { name: 'Remove 6 to 9 PM on Wed Sep 16' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Wed Sep 16' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Change 6 to 9 PM on Thu Sep 17' }).click();
  await page.locator('#nt-to').selectOption('20:00');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Change 6 to 8 PM on Thu Sep 17' })).toBeVisible();
  await page.getByRole('button', { name: '+ Add a day' }).click();
  await page.locator('#nt-day').selectOption('2026-09-19');
  await page.locator('#nt-from').selectOption('10:00');
  await page.locator('#nt-to').selectOption('14:00');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Change 10 AM to 2 PM on Sat Sep 19' })).toBeVisible();
  // an open time on Saturday fits, and books
  await expect(page.getByText(/open times? fits? what you added\./)).toBeVisible();
  await page.getByRole('button', { name: 'Sat Sep 19, 10:00 AM', exact: true }).click();
  await page.getByRole('button', { name: 'Book Sat Sep 19, 10:00 AM' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("You're booked, Ebony.");
});

test('none of these times work: sending the ranges shows them on the status page', async ({ page }) => {
  await page.goto('/status/no-time?demo=no-time');
  await page.getByLabel('When are you free?').fill('Sunday mornings are fine. Weekends.');
  await page.getByRole('button', { name: 'Show my times' }).click();
  await expect(page.getByText('Here’s what we read.')).toBeVisible();
  await page.getByRole('button', { name: 'Send', exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Finding you a time, Ebony.');
  await expect(page.getByText(/Sun Sep 20: 9:00 AM to 5:00 PM/)).toBeVisible();
});

test('none of these times work: text the reader cannot read falls back to adding times by hand', async ({ page }) => {
  await page.goto('/status/no-time?demo=no-time');
  await page.getByLabel('When are you free?').fill('asdf');
  await page.getByRole('button', { name: 'Show my times' }).click();
  await expect(page.getByText('Add the days and times you’re free.')).toBeVisible();
  // nothing yet: Send is refused with a message
  await page.getByRole('button', { name: 'Send', exact: true }).first().click();
  await expect(page.locator('main [role=alert]')).toContainText('Add at least one day and time.');
  // the editor is already open on the first day
  await page.locator('#nt-from').selectOption('09:00');
  await page.locator('#nt-to').selectOption('08:30');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('The end has to be after the start.')).toBeVisible();
  await page.locator('#nt-to').selectOption('11:00');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Send', exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Finding you a time, Ebony.');
  await expect(page.getByText(/9:00 to 11:00 AM/)).toBeVisible();
});

test('empty free times are refused with a message', async ({ page }) => {
  await page.goto('/status/no-time');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('main [role=alert]')).toContainText("Say when you're free first.");
});

test('the winner adds a photo and story', async ({ page }) => {
  await page.goto('/status?demo=won');
  await page.getByRole('link', { name: 'Add your photo and story' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your photo and story.');
  await expect(page.getByText('16 of 100 words')).toBeVisible();
  await page.getByLabel('A few lines about you').fill(Array(101).fill('word').join(' '));
  await page.getByRole('button', { name: 'Send to BTX' }).click();
  await expect(page.locator('main [role=alert]')).toContainText('Shorten your story by 1 word.');
  await page.getByLabel('A few lines about you').fill('I build bridges.');
  await page.getByRole('button', { name: 'Send to BTX' }).click();
  await expect(page.getByText('Photo and story sent')).toBeVisible();
});

test('the not-picked screen never mentions other awards and the winner screen says Congratulations', async ({ page }) => {
  await page.goto('/status?demo=not-picked');
  const text = (await page.locator('main').innerText()).toLowerCase();
  expect(text).not.toMatch(/other award|another award|empowerment/);
  expect(text).not.toContain('trips');
  await page.goto('/status?demo=won');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Congratulations');
});

test('load errors on the booking pages show the shared block', async ({ page }) => {
  for (const url of ['/status?demo=error', '/status/schedule?demo=error', '/status/change?demo=error']) {
    await page.goto(url);
    await expect(page.locator('.es[role=alert]')).toContainText("This page didn't load.");
  }
});

test('the three emails preview in mock mode', async ({ request }) => {
  const book = await (await request.get('/email-preview?email=book')).text();
  expect(book).toContain('Interview times are open.');
  expect(book).toContain('/status/schedule');
  const won = await (await request.get('/email-preview?email=won')).text();
  expect(won).toContain('Dear Ebony,');
  expect(won).toContain('Award Name:');
  const not = await (await request.get('/email-preview?email=not-picked')).text();
  expect(not).toContain('Dear Ebony,');
  expect(not).toContain('we are not able to award you');
  expect(not.toLowerCase()).not.toMatch(/other award|another award/);
});

test('a non-Terpmail refusal shows the sign-in copy and a sign-out link', async ({ page }) => {
  for (const url of ['/apply/review?demo=terpmail', '/apply/start?demo=terpmail']) {
    await page.goto(url);
    await expect(page.locator('main [role=alert]')).toContainText('Use your Terpmail address, like yourname@terpmail.umd.edu.');
    await expect(page.getByRole('link', { name: 'Sign out and sign in again' })).toBeVisible();
  }
});

// Phone screens never scroll sideways.
const phonePages = [
  '/status?demo=before-booking', '/status?demo=sent', '/status?demo=booked', '/status?demo=switched', '/status?demo=soon', '/status?demo=today',
  '/status?demo=after', '/status?demo=won', '/status?demo=won-sent', '/status?demo=not-picked', '/status?demo=won-stress', '/status?demo=not-picked-stress',
  '/status/schedule?demo=schedule', '/status/schedule?demo=schedule-stress', '/status/schedule?demo=taken', '/status/change?demo=change',
  '/status/change?demo=change-stress', '/status/no-time?demo=no-time', '/status/no-time?demo=no-time-stress', '/status/story?demo=story-stress',
];
test.describe('phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  for (const url of phonePages) {
    test(`no sideways scroll on ${url}`, async ({ page }) => {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(wide).toBe(false);
    });
  }
});

// The two guide pages do not exist yet, so no link to them shows (mock mode has no guide addresses configured).
for (const demo of ['', 'before-booking', 'sent', 'booked', 'switched', 'soon', 'today', 'after', 'won', 'not-picked']) {
  test(`no placeholder guide links on /status${demo ? `?demo=${demo}` : ''}`, async ({ page }) => {
    await page.goto(demo ? `/status?demo=${demo}` : '/status');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('How to prepare for your interview')).toHaveCount(0);
    await expect(page.getByText('What BTX offers students')).toHaveCount(0);
    await expect(page.getByText('Before your interview')).toHaveCount(0);
    await expect(page.getByText('Read how to prepare')).toHaveCount(0);
    // the interview-day sample's video link is a stand-in; the live link comes from the database
    await expect(page.locator('a[href="#"]:not(:text("Join the video call"))')).toHaveCount(0);
  });
}

test('the closed landing links nowhere that does not exist yet', async ({ page }) => {
  await page.goto('/?preview=closed');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Closed for');
  await expect(page.getByText('The certification program')).toHaveCount(0);
  await expect(page.locator('a[href="#"]')).toHaveCount(0);
});

test('the waiting screen keeps its While you wait section for the certification line', async ({ page }) => {
  await page.goto('/status');
  await expect(page.getByText('While you wait')).toBeVisible();
  await expect(page.getByText(/Certification program/)).toBeVisible();
});

test('the booking screen says to pick a time by the last interview day', async ({ page }) => {
  await page.goto('/status?demo=before-booking');
  await expect(page.getByText('Pick a time by Fri Oct 9.')).toBeVisible();
});

test('the sign-in screen says codes work for 10 minutes', async ({ page }) => {
  await page.goto('/sign-in?demo=expired');
  await expect(page.getByText('Codes work for 10 minutes.')).toBeVisible();
});
