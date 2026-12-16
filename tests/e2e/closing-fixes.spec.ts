/// <reference lib="dom" />
import type { Page } from '@playwright/test';
import { expect, openWaitlist, seatButton, signIn, test } from './fixtures.js';

const holdButton = (page: Page) => page.getByRole('button', { name: /^(Hold seats|Holding…)$/ });
const joinButton = (page: Page) => page.getByRole('button', { name: /^(Join waitlist|Joining…)$/ });
const errorBody = (code: string) => JSON.stringify({ error: { code, message: code } });
const inFuture = () => new Date(Date.now() + 600_000).toISOString();

/** Answers every `me` request with what `current()` says at that moment, after `delayMs`. */
async function mockMe(page: Page, current: () => object, delayMs = () => 0): Promise<void> {
  await page.route('**/api/me', async (route) => {
    const wait = delayMs();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    await route.fulfill({ json: current() });
  });
}

test.describe('a finger on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('a Hold answered with 429 does not scroll the page', async ({ page, userName }) => {
    await page.route('**/api/events/*/holds', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status: 429,
            headers: { 'retry-after': '30' },
            contentType: 'application/json',
            body: errorBody('RATE_LIMITED'),
          })
        : route.fallback(),
    );
    await signIn(page, userName);
    // The message that appears above the view makes Chrome move scrollY by its height (scroll anchoring); that is not
    // the page being scrolled to the focus, which is what is checked here.
    await page.addStyleTag({ content: 'html, body { overflow-anchor: none; }' });
    await seatButton(page, 'A-1-1', 'free').tap();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);
    await holdButton(page).tap();
    await expect(page.getByTestId('wait-seconds')).toBeVisible();
    await expect(holdButton(page)).toBeDisabled();
    await page.waitForTimeout(500); // the focus fallback runs after the render
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });
});

const first = { holdId: '00000000-0000-4000-8000-0000000000a1', seatIds: ['A-1-1'], fromWaitlist: false };
const booking = { bookingId: '00000000-0000-4000-8000-0000000000a3', seatIds: ['A-1-1'] };

test('the message of a lost Join stays when a booking proves that an earlier confirm worked', async ({
  page,
  userName,
}) => {
  test.setTimeout(60_000);
  let committed = false;
  await mockMe(page, () => ({
    activeHold: committed ? null : { ...first, expiresAt: inFuture() },
    bookings: committed ? [{ ...booking, confirmedAt: new Date().toISOString() }] : [],
    waitlist: [],
  }));
  await page.route('**/api/events/*/waitlist', (route) =>
    route.request().method() === 'POST' ? route.abort('connectionreset') : route.fallback(),
  );
  await signIn(page, userName);
  await openWaitlist(page);
  await joinButton(page).click();
  await expect(page.getByTestId('error')).toContainText('No answer from the server', { timeout: 15_000 });
  committed = true; // the booking, whose confirm nobody saw, appears now
  await expect(page.getByTestId('notice')).toContainText('Booking confirmed: A-1-1', { timeout: 10_000 });
  await expect(page.getByTestId('error')).toContainText('No answer from the server');
});

test('Confirm of a hold that took the place of the old one stays off until the page has settled', async ({
  page,
  userName,
}) => {
  test.setTimeout(60_000);
  const offer = { holdId: '00000000-0000-4000-8000-0000000000a2', seatIds: ['D-1-1'], fromWaitlist: true };
  let committed = false;
  await mockMe(
    page,
    () => ({
      activeHold: { ...(committed ? offer : first), expiresAt: inFuture() },
      bookings: committed ? [{ ...booking, confirmedAt: new Date().toISOString() }] : [],
      waitlist: [],
    }),
    () => (committed ? 600 : 0), // the answer that explains the change comes late
  );
  await page.route('**/api/holds/*/confirm', (route) => {
    committed = true;
    return route.abort('connectionreset');
  });
  await signIn(page, userName);
  await page.getByRole('button', { name: 'Confirm booking' }).click();
  await expect(page.getByTestId('error')).toContainText('No answer from the server', { timeout: 15_000 });
  // At once, not "soon": the gap is the point.
  expect(await page.getByRole('button', { name: 'Confirm booking' }).isDisabled()).toBe(true);
  await expect(page.getByTestId('your-hold')).toContainText('D-1-1');
  await expect(page.getByRole('button', { name: 'Confirm booking' })).toBeEnabled({ timeout: 5_000 });
});

test('a Leave that turns out to be an offer leaves the focus in the waitlist panel', async ({ page, userName }) => {
  let offered = false;
  await mockMe(page, () => ({
    activeHold: null,
    bookings: [],
    waitlist: [
      {
        entryId: '00000000-0000-4000-8000-0000000000b1',
        section: 'B',
        count: 1,
        status: offered ? 'offered' : 'waiting',
        position: offered ? null : 1,
      },
    ],
  }));
  await page.route('**/api/waitlist/*', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    offered = true;
    return route.fulfill({ status: 404, contentType: 'application/json', body: errorBody('WAITLIST_ENTRY_NOT_FOUND') });
  });
  await signIn(page, userName);
  await page.getByRole('button', { name: /^Leave waitlist/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/An offer is waiting/)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel('Section', { exact: true })).toBeFocused();
});
