/// <reference lib="dom" />
import { cancel, confirm, hold, me, mustHold } from '../support/api.js';
import { expireIn, rows } from '../support/db.js';
import { expect, seatButton, signIn, test } from './fixtures.js';

const holdPanel = (page: import('@playwright/test').Page) => page.getByTestId('your-hold');

test('hold, see the countdown, confirm, and find the seats under bookings', async ({ page, userName }) => {
  await signIn(page, userName);
  await expect(page.getByTestId('bookings')).toContainText('No bookings yet');

  await seatButton(page, 'A-2-1', 'free').click();
  await seatButton(page, 'A-2-2', 'free').click();
  await page.getByRole('button', { name: 'Hold seats' }).click();

  await expect(holdPanel(page)).toContainText('A-2-1, A-2-2');
  await expect(page.getByTestId('countdown')).toHaveText(/^(9:5\d|10:00)$/);
  await expect(seatButton(page, 'A-2-1', 'yours')).toBeVisible();

  await page.getByRole('button', { name: 'Confirm booking' }).click();
  await expect(holdPanel(page)).toHaveCount(0);
  await expect(page.getByTestId('bookings')).toContainText('A-2-1, A-2-2');
  await expect(seatButton(page, 'A-2-1', 'booked')).toBeVisible();
});

test('cancel frees the seats', async ({ page, userName }) => {
  await signIn(page, userName);
  await seatButton(page, 'B-1-1', 'free').click();
  await page.getByRole('button', { name: 'Hold seats' }).click();
  await expect(seatButton(page, 'B-1-1', 'yours')).toBeVisible();

  await page.getByRole('button', { name: 'Cancel hold' }).click();
  await expect(holdPanel(page)).toHaveCount(0);
  await expect(seatButton(page, 'B-1-1', 'free')).toBeVisible();
  await expect(page.getByTestId('bookings')).toContainText('No bookings yet');
});

test('the countdown follows the server, not the device', async ({ page, userName, eventId }) => {
  // The device is 5 minutes slow; a countdown made from the device clock would start near 15:00.
  await page.clock.install({ time: Date.now() - 5 * 60_000 });
  const held = await mustHold(eventId, userName, ['C-1-1']);
  expect(held).toBeTruthy();
  await signIn(page, userName);
  const text = (await page.getByTestId('countdown').textContent()) ?? '';
  expect(text).toMatch(/^(9:5\d|10:00)$/);
});

test('at zero the panel closes', async ({ page, userName, eventId }) => {
  const holdId = await mustHold(eventId, userName, ['C-2-1']);
  await signIn(page, userName);
  await expect(holdPanel(page)).toBeVisible();

  const deadline = Date.now() + 3000;
  await expireIn(holdId, 3000);
  await expect(holdPanel(page)).toHaveCount(0, { timeout: 5000 });
  expect(Date.now() - deadline).toBeLessThan(3000);
  await expect(page.getByTestId('notice')).toContainText('hold expired');
});

test('after a 429 the wait counts down', async ({ page, userName, eventId }) => {
  for (let i = 0; i < 10; i++) {
    const response = await hold(eventId, userName, ['D-1-1']);
    expect(response.status).toBe(201);
    expect((await cancel(response.body.holdId, userName)).status).toBe(204);
  }
  await page.clock.install();
  // The device clock is moved by the test, so the answers must say the same: the server's time then moves with it,
  // as it would if both ran on real time, and the page's corrections of the offset stay out of the measurement.
  await page.route('**/api/**', async (route) => {
    const response = await route.fetch();
    const deviceNow = await page.evaluate(() => Date.now());
    return route.fulfill({ response, headers: { ...response.headers(), date: new Date(deviceNow).toUTCString() } });
  });
  await signIn(page, userName);
  await seatButton(page, 'D-1-2', 'free').click();
  await page.getByRole('button', { name: 'Hold seats' }).click();

  const wait = page.getByTestId('wait-seconds');
  await expect(wait).toBeVisible();
  const first = Number(await wait.textContent());
  expect(first).toBeGreaterThan(30);
  await expect(page.getByRole('button', { name: 'Hold seats' })).toBeDisabled();

  await page.clock.runFor(5000);
  const later = Number(await wait.textContent());
  expect(later).toBeLessThan(first);
  expect(later).toBeGreaterThanOrEqual(first - 7);
  await expect(page.getByRole('button', { name: 'Hold seats' })).toBeDisabled();

  await page.clock.runFor(65_000);
  await expect(wait).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Hold seats' })).toBeEnabled();
});

test('a lost answer does not create a second hold', async ({ page, userName, eventId }) => {
  const keys: (string | undefined)[] = [];
  await page.route('**/api/events/*/holds', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length === 1) {
      // The server gets the request and answers, but the answer never reaches the page.
      await route.fetch({ url: route.request().url().replace('summer-concert-2027', eventId) });
      return route.abort('connectionreset');
    }
    return route.fallback();
  });

  await signIn(page, userName);
  await seatButton(page, 'E-1-1', 'free').click();
  await page.getByRole('button', { name: 'Hold seats' }).click();

  await expect(holdPanel(page)).toContainText('E-1-1', { timeout: 8000 });
  // Exactly two requests: the lost one and its replay. Read only once the second has been sent, then wait longer than
  // the pause before a further retry (1 s) to prove that no third one follows.
  await expect.poll(() => keys.length).toBe(2);
  await page.waitForTimeout(2500);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  const held = await rows(`SELECT 1 FROM holds WHERE event_id = $1 AND user_id = $2`, [eventId, userName]);
  expect(held).toHaveLength(1);
  expect((await me(userName)).body.activeHold.seatIds).toEqual(['E-1-1']);
});

test('a new click on Hold uses a new key', async ({ page, userName, eventId }) => {
  const keys: (string | undefined)[] = [];
  await page.route('**/api/events/*/holds', (route) => {
    if (route.request().method() === 'POST') keys.push(route.request().headers()['idempotency-key']);
    return route.fallback();
  });
  await signIn(page, userName);
  await seatButton(page, 'E-2-1', 'free').click();
  await page.getByRole('button', { name: 'Hold seats' }).click();
  await expect(seatButton(page, 'E-2-1', 'yours')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel hold' }).click();
  await expect(seatButton(page, 'E-2-1', 'free')).toBeVisible();
  await seatButton(page, 'E-2-1', 'free').click();
  await page.getByRole('button', { name: 'Hold seats' }).click();
  await expect(seatButton(page, 'E-2-1', 'yours')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[1]).not.toBe(keys[0]);
  expect(eventId).toBeTruthy();
});

test('a device clock that is corrected during a hold does not close the panel', async ({ page, userName, eventId }) => {
  // The device is 5 minutes slow and the hold has 3 minutes left: the clock is then set right.
  const holdId = await mustHold(eventId, userName, ['E-3-1']);
  await expireIn(holdId, 180_000);
  await page.clock.install({ time: Date.now() - 5 * 60_000 });
  await signIn(page, userName);
  await expect(page.getByTestId('countdown')).toHaveText(/^2:[45]\d$/);

  await page.clock.setSystemTime(Date.now());
  await page.waitForTimeout(3000);
  await expect(holdPanel(page)).toBeVisible();
  await expect(page.getByTestId('countdown')).toHaveText(/^2:[0-5]\d$/);
  await expect(page.getByRole('button', { name: 'Confirm booking' })).toBeEnabled();
  await expect(page.getByTestId('notice')).not.toContainText('expired');
});

test('a confirm near the deadline whose answer is lost is not shown as an expiry', async ({
  page,
  userName,
  eventId,
}) => {
  const holdId = await mustHold(eventId, userName, ['E-4-1']);
  await signIn(page, userName);
  await expect(holdPanel(page)).toBeVisible();
  await page.route('**/api/holds/*/confirm', async (route) => {
    // The server commits the booking, but no answer ever reaches the page.
    await route.fetch();
    return route.abort('connectionreset');
  });
  await expireIn(holdId, 3000);
  await expect(page.getByTestId('countdown')).toHaveText(/^0:0[12]$/); // the page now knows the new end
  await page.getByRole('button', { name: 'Confirm booking' }).click();

  await expect(page.getByTestId('bookings')).toContainText('E-4-1', { timeout: 10_000 });
  await page.waitForTimeout(2000);
  await expect(page.getByTestId('notice')).not.toContainText('expired');
  expect((await me(userName)).body.bookings[0].seatIds).toEqual(['E-4-1']);
});

test('a hold confirmed elsewhere near its end is shown as confirmed, not expired', async ({
  page,
  userName,
  eventId,
}) => {
  const holdId = await mustHold(eventId, userName, ['E-5-1']);
  await signIn(page, userName);
  await expireIn(holdId, 3000);
  await expect(page.getByTestId('countdown')).toHaveText(/^0:0[12]$/);
  expect((await confirm(holdId, userName)).status).toBe(200);

  await expect(page.getByTestId('notice')).toContainText('Booking confirmed: E-5-1');
  await page.waitForTimeout(2000);
  await expect(page.getByTestId('notice')).not.toContainText('expired');
});
