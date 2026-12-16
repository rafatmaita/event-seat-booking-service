import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { newUser } from '../support/api.js';
import { createTestEvent, dropTestEvent } from '../support/db.js';

/** The one event id the page knows. The fixtures send its requests to a private test event instead. */
const PAGE_EVENT_ID = 'summer-concert-2027';

interface Fixtures {
  /** A private event with 500 free seats, removed after the test. */
  eventId: string;
  /** A user no other test has used. */
  userName: string;
  /** Page whose requests for the Summer Concert go to `eventId`. */
  page: Page;
}

export const test = base.extend<Fixtures>({
  // Playwright reads the fixtures a function needs from its first parameter, so an empty one is required.
  // eslint-disable-next-line no-empty-pattern
  eventId: async ({}, use) => {
    const id = await createTestEvent();
    try {
      await use(id);
    } finally {
      await dropTestEvent(id);
    }
  },
  // eslint-disable-next-line no-empty-pattern
  userName: async ({}, use) => {
    await use(newUser('e2e'));
  },
  page: async ({ page, eventId }, use) => {
    await page.route(new RegExp(`/api/events/${PAGE_EVENT_ID}(/|$|\\?)`), (route) =>
      route.continue({ url: route.request().url().replace(`/events/${PAGE_EVENT_ID}`, `/events/${eventId}`) }),
    );
    await use(page);
  },
});

export { expect };

/** Opens the page and enters a name the way a person does. */
export async function signIn(page: Page, name: string): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('button', { name: 'Change name' })).toBeVisible();
}

/** The button of one seat in one state, e.g. `seatButton(page, 'B-3-4', 'held')`. */
export function seatButton(page: Page, seatId: string, status: string): Locator {
  return page.getByRole('button', { name: `${seatId}, ${status}`, exact: true });
}

export const anySeatButton = (page: Page): Locator => page.getByRole('button', { name: /^[A-E]-\d+-\d+, / });
