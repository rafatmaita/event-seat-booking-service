/// <reference lib="dom" />
import { cancel, joinWaitlist, me, mustHold, newUser } from '../support/api.js';
import { fillSectionE } from '../support/waitlist.js';
import { expect, signIn, test } from './fixtures.js';

test('join, see the position, leave', async ({ page, userName, eventId }) => {
  // Someone else is already first in line, so this user starts at position 2.
  expect((await joinWaitlist(eventId, newUser('first'), 'E', 1)).status).toBe(201);
  await signIn(page, userName);
  const panel = page.getByTestId('waitlist');
  await expect(panel).toContainText('Not on any waitlist');

  await page.getByLabel('Section', { exact: true }).selectOption('E');
  await page.getByLabel('Seats wanted').selectOption('2');
  await page.getByRole('button', { name: 'Join waitlist' }).click();

  await expect(panel).toContainText('Section E');
  await expect(panel).toContainText('2 seats');
  await expect(panel.getByTestId('position')).toHaveText('2');
  expect((await me(userName)).body.waitlist).toMatchObject([{ section: 'E', count: 2, position: 2 }]);

  await page.getByRole('button', { name: 'Leave waitlist' }).click();
  await expect(panel).toContainText('Not on any waitlist');
  expect((await me(userName)).body.waitlist).toEqual([]);
});

test('an offer appears with its own countdown', async ({ page, userName, eventId }) => {
  await fillSectionE(eventId, ['E-1-1']);
  const owner = newUser('owner');
  const holdId = await mustHold(eventId, owner, ['E-1-1']);

  await signIn(page, userName);
  await page.getByLabel('Section', { exact: true }).selectOption('E');
  await page.getByLabel('Seats wanted').selectOption('1');
  await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.getByTestId('position')).toHaveText('1');

  expect((await cancel(holdId, owner)).status).toBe(204);

  const offer = page.getByRole('status').filter({ hasText: 'E-1-1' });
  await expect(offer).toBeVisible({ timeout: 5000 });
  await expect(offer.getByTestId('offer-countdown')).toHaveText(/^(9:5\d|10:00)$/);

  await page.getByRole('button', { name: 'Confirm booking' }).click();
  await expect(page.getByTestId('bookings')).toContainText('E-1-1');
  await expect(page.getByTestId('offer')).toBeEmpty();
  expect((await me(userName)).body.bookings[0].seatIds).toEqual(['E-1-1']);
});
