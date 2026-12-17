/// <reference lib="dom" />
import type { Page } from '@playwright/test';
import { joinWaitlist, mustHold } from '../support/api.js';
import { expireIn } from '../support/db.js';
import { expect, openSection, openWaitlist, seatButton, signIn, test } from './fixtures.js';

const holdButton = (page: Page) => page.getByRole('button', { name: /^(Hold seats|Holding…)$/ });
const errorBody = (code: string) => JSON.stringify({ error: { code, message: code } });
const focusIsOnPage = (page: Page) =>
  page.evaluate(() => document.activeElement !== null && document.activeElement !== document.body);

/** Answers every `me` request with what `current()` says at that moment. */
async function mockMe(page: Page, current: () => object): Promise<void> {
  await page.route('**/api/me', (route) => route.fulfill({ json: current() }));
}

test.describe('a hold that ends while a click is on its way (web-1)', () => {
  test('a confirm whose answers are all lost still ends as "confirmed", without an error', async ({
    page,
    userName,
    eventId,
  }) => {
    test.setTimeout(60_000);
    await mustHold(eventId, userName, ['E-4-1']);
    let confirms = 0;
    await page.route('**/api/holds/*/confirm', async (route) => {
      await route.fetch(); // the server commits, the answer never reaches the page
      confirms++;
      return route.abort('connectionreset');
    });
    await signIn(page, userName);
    await page.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByTestId('bookings')).toContainText('E-4-1', { timeout: 15_000 });
    await expect.poll(() => confirms, { timeout: 15_000 }).toBe(3);
    await expect(page.getByTestId('notice')).toContainText('Booking confirmed: E-4-1');
    await expect(page.getByTestId('error')).toHaveCount(0);
  });

  test('a lost confirm is explained as "confirmed" also when an offer has taken the hold\'s place', async ({
    page,
    userName,
  }) => {
    test.setTimeout(60_000);
    const first = {
      holdId: '00000000-0000-4000-8000-0000000000e1',
      seatIds: ['A-1-1'],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      fromWaitlist: false,
    };
    const offer = {
      holdId: '00000000-0000-4000-8000-0000000000e2',
      seatIds: ['D-1-1'],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      fromWaitlist: true,
    };
    const booking = {
      bookingId: '00000000-0000-4000-8000-0000000000e3',
      seatIds: ['A-1-1'],
      confirmedAt: new Date().toISOString(),
    };
    let committed = false;
    await mockMe(page, () => ({
      activeHold: committed ? offer : first,
      bookings: committed ? [booking] : [],
      waitlist: [],
    }));
    await page.route('**/api/holds/*/confirm', (route) => {
      committed = true; // the server commits and the offer arrives, but no answer reaches the page
      return route.abort('connectionreset');
    });
    await signIn(page, userName);
    await expect(page.getByTestId('your-hold')).toContainText('A-1-1');
    await page.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByTestId('your-hold')).toContainText('D-1-1', { timeout: 15_000 });
    await expect(page.getByTestId('notice')).toContainText('Booking confirmed: A-1-1', { timeout: 10_000 });
    await expect(page.getByTestId('error')).toHaveCount(0);
  });

  test('a hold that runs out while Join is on its way is explained afterwards', async ({ page, userName, eventId }) => {
    const holdId = await mustHold(eventId, userName, ['E-4-2']);
    await page.route('**/api/events/*/waitlist', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 4000));
      return route.fallback();
    });
    await signIn(page, userName);
    await expect(page.getByTestId('your-hold')).toBeVisible();
    await openWaitlist(page);
    await joinButton(page).click();
    await expireIn(holdId, 1500);
    await expect(page.getByTestId('notice')).toContainText('Your hold expired', { timeout: 15_000 });
  });
});

const joinButton = (page: Page) => page.getByRole('button', { name: /^(Join waitlist|Joining…)$/ });

test.describe('keyboard focus is never lost on the main flow (web-2)', () => {
  test('Hold moves focus into the new hold panel', async ({ page, userName }) => {
    await signIn(page, userName);
    await seatButton(page, 'A-6-1', 'free').click();
    await holdButton(page).focus();
    await page.keyboard.press('Enter');
    const panel = page.getByTestId('your-hold');
    await expect(panel).toBeVisible();
    await expect.poll(() => panel.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  });

  test('Confirm leaves the focus on the page', async ({ page, userName, eventId }) => {
    await mustHold(eventId, userName, ['A-6-2']);
    await signIn(page, userName);
    await page.getByRole('button', { name: 'Confirm booking' }).focus();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('notice')).toContainText('Booking confirmed');
    await expect(page.getByTestId('your-hold')).toHaveCount(0);
    expect(await focusIsOnPage(page)).toBe(true);
  });

  test('Cancel hold leaves the focus on the page', async ({ page, userName, eventId }) => {
    await mustHold(eventId, userName, ['A-6-3']);
    await signIn(page, userName);
    await page.getByRole('button', { name: 'Cancel hold' }).focus();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('notice')).toContainText('Hold cancelled');
    await expect(page.getByTestId('your-hold')).toHaveCount(0);
    expect(await focusIsOnPage(page)).toBe(true);
  });

  test('Clear selection leaves the focus on the page', async ({ page, userName }) => {
    await signIn(page, userName);
    await seatButton(page, 'A-6-4', 'free').click();
    await page.getByRole('button', { name: 'Clear selection' }).focus();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('selection')).toContainText('Choose up to');
    expect(await focusIsOnPage(page)).toBe(true);
  });

  test('a failed Hold keeps the focus on the Hold button', async ({ page, userName }) => {
    await page.route('**/api/events/*/holds', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 409, contentType: 'application/json', body: errorBody('SEAT_UNAVAILABLE') })
        : route.fallback(),
    );
    await signIn(page, userName);
    await seatButton(page, 'A-6-5', 'free').click();
    await holdButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('error')).toBeVisible();
    await expect(holdButton(page)).toBeFocused();
  });

  /** Where the keyboard is, in words a failed test can show. */
  const focusPlace = (page: Page) =>
    page.evaluate(() => {
      const active = document.activeElement;
      if (!active || active === document.body || (active as HTMLButtonElement).disabled) return 'nowhere';
      return active.closest('[data-focus-target],[data-testid],button')?.getAttribute('data-testid') ?? active.tagName;
    });
  const expectFocusOnPage = (page: Page) => expect.poll(() => focusPlace(page), { timeout: 5000 }).not.toBe('nowhere');

  test('a Hold refused because the seat is really taken leaves the focus on the page', async ({ page, userName }) => {
    let taken = false;
    await page.route('**/api/events/*/holds', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      taken = true;
      return route.fulfill({ status: 409, contentType: 'application/json', body: errorBody('SEAT_UNAVAILABLE') });
    });
    await page.route('**/api/events/*/seats', async (route) => {
      const response = await route.fetch();
      const seats = (await response.json()) as { seatId: string; status: string }[];
      if (taken) for (const seat of seats) if (seat.seatId === 'A-6-7') seat.status = 'held';
      return route.fulfill({ response, json: seats });
    });
    await signIn(page, userName);
    await seatButton(page, 'A-6-7', 'free').click();
    await holdButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(holdButton(page)).toBeDisabled(); // the poll has emptied the selection
    await expect(page.getByTestId('error')).toBeVisible();
    await expectFocusOnPage(page);
  });

  test('a Hold that must wait (429) leaves the focus on the page, also when the wait ends', async ({
    page,
    userName,
  }) => {
    await page.route('**/api/events/*/holds', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status: 429,
            headers: { 'retry-after': '3' },
            contentType: 'application/json',
            body: errorBody('RATE_LIMITED'),
          })
        : route.fallback(),
    );
    await signIn(page, userName);
    await seatButton(page, 'A-6-8', 'free').click();
    await holdButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('wait-seconds')).toBeVisible();
    await expect(holdButton(page)).toBeDisabled();
    await expectFocusOnPage(page);
    await expect(page.getByTestId('wait-seconds')).toHaveCount(0, { timeout: 8000 });
    await expect(holdButton(page)).toBeEnabled();
    await expectFocusOnPage(page);
  });

  test('a Hold refused because a hold exists goes to the hold panel', async ({ page, userName }) => {
    const existing = {
      holdId: '00000000-0000-4000-8000-0000000000d4',
      seatIds: ['A-1-1'],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      fromWaitlist: false,
    };
    let hasHold = false;
    await mockMe(page, () => ({ activeHold: hasHold ? existing : null, bookings: [], waitlist: [] }));
    await page.route('**/api/events/*/holds', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      hasHold = true;
      return route.fulfill({ status: 409, contentType: 'application/json', body: errorBody('ACTIVE_HOLD_EXISTS') });
    });
    await signIn(page, userName);
    await seatButton(page, 'A-6-9', 'free').click();
    await holdButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('your-hold')).toBeVisible();
    await expect
      .poll(() => page.getByTestId('your-hold').evaluate((panel) => panel.contains(document.activeElement)), {
        timeout: 5000,
      })
      .toBe(true);
  });

  test('a hold that runs out while Confirm has the focus leaves the focus on the page', async ({
    page,
    userName,
    eventId,
  }) => {
    const holdId = await mustHold(eventId, userName, ['A-7-2']);
    await signIn(page, userName);
    await page.getByRole('button', { name: 'Confirm booking' }).focus();
    await expireIn(holdId, 1500);
    await expect(page.getByTestId('your-hold')).toHaveCount(0, { timeout: 8000 });
    await expect(page.getByTestId('notice')).toContainText('Your hold expired');
    await expect.poll(() => focusPlace(page), { timeout: 5000 }).toBe('notice');
  });

  test('a person who has moved on keeps the focus they chose', async ({ page, userName }) => {
    await page.route('**/api/events/*/holds', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 1200));
      return route.fallback();
    });
    await signIn(page, userName);
    await seatButton(page, 'A-6-6', 'free').click();
    await holdButton(page).focus();
    await page.keyboard.press('Enter');
    const other = seatButton(page, 'A-7-1', 'free');
    await other.focus();
    await expect(page.getByTestId('your-hold')).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(300);
    await expect(other).toBeFocused();
  });
});

test.describe('a new hold in place of the old one (web-3)', () => {
  test('the end of the first hold is explained, and the panel starts again', async ({ page, userName }) => {
    const first = {
      holdId: '00000000-0000-4000-8000-0000000000a1',
      seatIds: ['A-1-1'],
      expiresAt: new Date(Date.now() + 3000).toISOString(),
      fromWaitlist: false,
    };
    const second = {
      holdId: '00000000-0000-4000-8000-0000000000b2',
      seatIds: ['D-1-1'],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      fromWaitlist: true,
    };
    let swapAt = Number.POSITIVE_INFINITY;
    await mockMe(page, () => ({
      activeHold: Date.now() < swapAt ? first : second,
      bookings: [],
      waitlist: [],
    }));
    await signIn(page, userName);
    await expect(page.getByTestId('your-hold')).toContainText('A-1-1');
    swapAt = Date.now() + 2800; // the first hold ends and the offer replaces it between two polls
    await expect(page.getByTestId('your-hold')).toContainText('D-1-1', { timeout: 8000 });
    await expect(page.getByTestId('notice')).toContainText('Your hold expired');
    // The buttons act on the new hold only after a moment, so a click meant for the old one does not reach it.
    await expect(page.getByRole('button', { name: 'Cancel hold' })).toBeEnabled({ timeout: 3000 });
  });
});

test('a clock correction during a 429 wait does not change its length (web-4)', async ({ page, userName }) => {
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
  await page.clock.install({ time: Date.now() });
  await signIn(page, userName);
  await seatButton(page, 'A-8-1', 'free').click();
  await holdButton(page).click();
  await expect(page.getByTestId('wait-seconds')).toBeVisible();

  // The device clock is set back an hour, as a time service can do. The next poll tells the page the server's time,
  // and the wait that is left is then what the server asked for, not an hour more.
  await page.clock.setSystemTime(Date.now() - 3_600_000);
  await expect
    .poll(
      async () => {
        await page.clock.runFor(250); // timers of the page run on the fake clock
        await page.waitForTimeout(100); // real time for the answer of a poll
        return Number(await page.getByTestId('wait-seconds').textContent());
      },
      { timeout: 15_000 },
    )
    .toBeLessThanOrEqual(30);
  await expect(holdButton(page)).toBeDisabled();
});

test('a Leave that came too late does not steal the focus minutes later (web-5)', async ({ page, userName }) => {
  const entry = (status: 'waiting' | 'offered') => ({
    entryId: '00000000-0000-4000-8000-0000000000c3',
    section: 'B',
    count: 1,
    status,
    position: status === 'waiting' ? 1 : null,
  });
  let waitlist: object[] = [entry('waiting')];
  await mockMe(page, () => ({ activeHold: null, bookings: [], waitlist }));
  await page.route('**/api/waitlist/*', (route) => route.fulfill({ status: 204 })); // nothing changed: it was offered
  await signIn(page, userName);
  await page.getByRole('button', { name: /^Leave waitlist/ }).click();
  waitlist = [entry('offered')];
  await expect(page.getByTestId('waitlist')).toContainText('An offer is waiting');
  await page.waitForTimeout(6000);

  await seatButton(page, 'A-9-1', 'free').click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  waitlist = [];
  await expect(page.getByTestId('waitlist')).not.toContainText('An offer is waiting');
  await page.waitForTimeout(500);
  await expect(page.getByLabel('Section', { exact: true })).not.toBeFocused();
});

test.describe('the name form (web-6)', () => {
  test('a refused name takes the focus to the field and is announced', async ({ page }) => {
    await page.goto('/');
    const field = page.getByLabel('Your name');
    const submit = page.getByRole('button', { name: 'Continue' });
    await submit.focus();
    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
    await expect(field).toHaveAccessibleDescription('Use 1 to 50 characters.');
    // Again, with the message already on screen: the focus goes back to the field.
    await submit.focus();
    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
  });
});

test('the page answers with headers against framing and sniffing (web-7)', async ({ request }) => {
  const response = await request.get('/');
  const headers = response.headers();
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('same-origin');
});

test.describe('the answer in the sticky panel', () => {
  test('it is the answer to the last Hold and goes away when the selection changes', async ({ page, userName }) => {
    await page.route('**/api/events/*/holds', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 409, contentType: 'application/json', body: errorBody('SEAT_UNAVAILABLE') })
        : route.fallback(),
    );
    await signIn(page, userName);
    await seatButton(page, 'B-6-1', 'free').click();
    await holdButton(page).click();
    const echo = page.getByTestId('selection').getByTestId('hold-answer');
    await expect(echo).toHaveCount(1);
    await seatButton(page, 'B-6-2', 'selected')
      .or(seatButton(page, 'B-6-2', 'free'))
      .click();
    await expect(echo).toHaveCount(0);
    await expect(page.getByTestId('selection')).toContainText('2 of 6 selected');

    await holdButton(page).click();
    await expect(echo).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear selection' }).click();
    await expect(echo).toHaveCount(0);
  });

  test('the error of another action does not appear in it', async ({ page, userName }) => {
    await page.route('**/api/events/*/waitlist', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 503, contentType: 'application/json', body: errorBody('SERVICE_UNAVAILABLE') })
        : route.fallback(),
    );
    await signIn(page, userName);
    await seatButton(page, 'B-6-3', 'free').click();
    await openWaitlist(page);
    await joinButton(page).click();
    await expect(page.getByTestId('error')).toBeVisible();
    await expect(page.getByTestId('hold-answer')).toHaveCount(0);
  });
});

test.describe('the sticky panel is never taller than the room kept for it', () => {
  test.use({ viewport: { width: 320, height: 640 } });

  for (const language of ['en', 'ar'] as const) {
    test(`six seats and an error (${language})`, async ({ page, userName }) => {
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
      if (language === 'ar') await page.getByRole('button', { name: 'العربية' }).click();
      const free = language === 'ar' ? 'متاح' : 'free';
      for (let seat = 1; seat <= 6; seat++) await seatButton(page, `A-1-${seat}`, free).click();
      await page.locator('button.primary').last().click();
      await expect(page.getByTestId('selection').getByTestId('hold-answer')).toBeVisible();

      const room = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="selection"]')!.getBoundingClientRect();
        const padding = parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom);
        return { panel: panel.height, padding };
      });
      expect(room.panel).toBeLessThanOrEqual(room.padding);

      // A seat low in the map ends above the panel, and the last content can be reached.
      for (const seat of ['D-9-10', 'E-9-5']) {
        await openSection(page, seat[0]!);
        await page.locator(`[data-seat="${seat}"]`).focus();
        const covered = await page.evaluate((id) => {
          const element = document.querySelector(`[data-seat="${id}"]`)!;
          const box = element.getBoundingClientRect();
          const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return top !== element && !element.contains(top);
        }, seat);
        expect(covered, `${seat} is covered`).toBe(false);
      }
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const last = await page.getByTestId('bookings').evaluate((element) => {
        const box = element.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return box.bottom <= window.innerHeight && (top === element || element.contains(top));
      });
      expect(last).toBe(true);
    });
  }
});

test('Leave waitlist does not scroll the page away from what the person looks at', async ({
  page,
  userName,
  eventId,
}) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await joinWaitlist(eventId, userName, 'B', 1);
  await joinWaitlist(eventId, userName, 'C', 1);
  await signIn(page, userName);
  const leave = page.getByRole('button', { name: /^Leave waitlist/ });
  await expect(leave).toHaveCount(2);
  await seatButton(page, 'A-1-1', 'free').click(); // the sticky panel and its scroll padding are there
  await leave.first().scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 120)); // the first Leave sits near the top edge
  const before = await page.evaluate(() => window.scrollY);
  await leave.first().click();
  await expect(leave).toHaveCount(1);
  await expect(leave.first()).toBeFocused();
  // A shorter page may pull the scroll position back to its own end, which is not the focus moving the page.
  const scrolled = await page.evaluate(
    (was) => window.scrollY - Math.min(was, document.documentElement.scrollHeight - window.innerHeight),
    before,
  );
  expect(scrolled).toBe(0);
});

test.describe('a confirm that answered 503 but committed (edge0)', () => {
  const first = {
    holdId: '00000000-0000-4000-8000-0000000000f1',
    seatIds: ['A-1-1'],
    fromWaitlist: false,
  };
  const booking = { bookingId: '00000000-0000-4000-8000-0000000000f3', seatIds: ['A-1-1'] };
  const busy = { status: 503, contentType: 'application/json', body: errorBody('SERVICE_UNAVAILABLE') };
  const mockCommitted = (page: Page, committed: () => boolean) =>
    mockMe(page, () => ({
      activeHold: committed() ? null : { ...first, expiresAt: new Date(Date.now() + 600_000).toISOString() },
      bookings: committed() ? [{ ...booking, confirmedAt: new Date().toISOString() }] : [],
      waitlist: [],
    }));

  test('clears its own "service unavailable" message when the next poll shows the booking', async ({
    page,
    userName,
  }) => {
    test.setTimeout(60_000);
    let committed = false;
    await mockCommitted(page, () => committed);
    await page.route('**/api/holds/*/confirm', (route) => {
      committed = true; // the deadline answered 503, and the handler committed afterwards
      return route.fulfill(busy);
    });
    await signIn(page, userName);
    await page.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByTestId('notice')).toContainText('Booking confirmed: A-1-1', { timeout: 10_000 });
    await expect(page.getByTestId('error')).toHaveCount(0);
  });

  test('keeps the same message of another action', async ({ page, userName }) => {
    test.setTimeout(60_000);
    let committed = false;
    await mockCommitted(page, () => committed);
    await page.route('**/api/events/*/waitlist', (route) =>
      route.request().method() === 'POST' ? route.fulfill(busy) : route.fallback(),
    );
    await signIn(page, userName);
    await openWaitlist(page);
    await joinButton(page).click();
    await expect(page.getByTestId('error')).toContainText('The service is busy or unavailable');
    committed = true; // a booking whose confirm this page never sent appears
    await expect(page.getByTestId('notice')).toContainText('Booking confirmed: A-1-1', { timeout: 10_000 });
    await expect(page.getByTestId('error')).toContainText('The service is busy or unavailable');
  });
});
