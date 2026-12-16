/// <reference lib="dom" />
import type { Locator, Page } from '@playwright/test';
import { hold, joinWaitlist, me, mustHold, newUser } from '../support/api.js';
import { expect, openSection, openWaitlist, seatButton, signIn, test } from './fixtures.js';

const holdButton = (page: Page) => page.getByRole('button', { name: /^(Hold seats|Holding…)$/ });
const joinButton = (page: Page) => page.getByRole('button', { name: /^(Join waitlist|Joining…)$/ });
const toArabic = (page: Page) => page.getByRole('button', { name: 'العربية' }).click();

const errorBody = (code: string) => JSON.stringify({ error: { code, message: code } });

/** Answers every `me` request with this hold, so that only what the page does with it can pass or fail a test. */
async function mockHold(page: Page, hold: object | null): Promise<void> {
  await page.route('**/api/me', (route) => route.fulfill({ json: { activeHold: hold, bookings: [], waitlist: [] } }));
}

test.describe('one click, one answer', () => {
  test("a name change stops the old user's retry", async ({ page, userName }) => {
    const senders: (string | undefined)[] = [];
    await page.route('**/api/events/*/holds', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      senders.push(route.request().headers()['x-user-id']);
      return route.abort('connectionreset'); // the answer is lost
    });
    await signIn(page, userName);
    await seatButton(page, 'A-1-1', 'free').click();
    await holdButton(page).click();
    await expect.poll(() => senders.length).toBe(1);

    // During the pause before the retry the name changes.
    await page.getByRole('button', { name: 'Change name' }).click();
    await page.getByLabel('Your name').fill(newUser('second'));
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('button', { name: 'Change name' })).toBeVisible();

    await page.waitForTimeout(2500); // longer than both pauses of the old click
    expect(senders).toHaveLength(1);
  });

  for (const status of [503, 409]) {
    test(`an answer of ${status} is sent once`, async ({ page, userName }) => {
      let sent = 0;
      await page.route('**/api/events/*/holds', (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        sent++;
        return route.fulfill({
          status,
          contentType: 'application/json',
          body: errorBody(status === 503 ? 'SERVICE_UNAVAILABLE' : 'SEAT_UNAVAILABLE'),
        });
      });
      await signIn(page, userName);
      await seatButton(page, 'A-1-2', 'free').click();
      await holdButton(page).click();
      await expect(page.getByTestId('error')).toBeVisible();
      await page.waitForTimeout(2500);
      expect(sent).toBe(1);
    });
  }
});

test('Change name, then Cancel, keeps the selection', async ({ page, userName }) => {
  await signIn(page, userName);
  await seatButton(page, 'A-2-1', 'free').click();
  await seatButton(page, 'A-2-2', 'free').click();
  await expect(page.getByTestId('selection')).toContainText('2 of 6 selected');

  await page.getByRole('button', { name: 'Change name' }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await expect(page.getByTestId('selection')).toContainText('2 of 6 selected');
  await expect(page.getByTestId('selection')).toContainText('A-2-1, A-2-2');
  await expect(seatButton(page, 'A-2-1', 'selected')).toBeVisible();
});

test('after a 429 the Hold button stays disabled even when another action clears the message', async ({
  page,
  userName,
  eventId,
}) => {
  void eventId;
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
  await seatButton(page, 'A-3-1', 'free').click();
  await holdButton(page).click();
  await expect(page.getByTestId('wait-seconds')).toBeVisible();
  await expect(holdButton(page)).toBeDisabled();

  // Another action starts, which clears the message of the last one.
  await openWaitlist(page);
  await page.getByLabel('Section', { exact: true }).selectOption('E');
  await joinButton(page).click();
  await expect(page.getByTestId('waitlist')).toContainText('Section E');
  await expect(holdButton(page)).toBeDisabled();
  await expect(page.getByTestId('wait-seconds')).toBeVisible(); // and the page still says why
});

test('at zero, while the server still returns the hold, Confirm stays disabled and nothing is decided', async ({
  page,
  userName,
}) => {
  await mockHold(page, {
    holdId: '00000000-0000-4000-8000-000000000001',
    seatIds: ['A-4-1'],
    expiresAt: new Date(Date.now() + 3000).toISOString(),
    fromWaitlist: false,
  });
  let confirms = 0;
  await page.route('**/api/holds/*/confirm', (route) => {
    confirms++;
    return route.abort();
  });
  await signIn(page, userName);
  await expect(page.getByRole('button', { name: 'Confirm booking' })).toBeEnabled();

  await expect(page.getByTestId('countdown')).toHaveText('0:00', { timeout: 6000 });
  await page.waitForTimeout(2000); // several polls: each one says the hold is still there
  await expect(page.getByTestId('your-hold')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm booking' })).toBeDisabled();
  await expect(page.getByTestId('notice')).toBeEmpty();
  expect(confirms).toBe(0);
});

test.describe('only the pressed button shows its busy text', () => {
  test('Join waitlist', async ({ page, userName }) => {
    await page.route('**/api/events/*/waitlist', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return route.fallback();
    });
    await signIn(page, userName);
    await seatButton(page, 'A-5-1', 'free').click();
    await openWaitlist(page);
    await page.getByLabel('Section', { exact: true }).selectOption('E');
    await joinButton(page).click();

    await expect(joinButton(page)).toHaveText('Joining…');
    await expect(holdButton(page)).toHaveText('Hold seats');
    await expect(holdButton(page)).toBeDisabled();
    await expect(joinButton(page)).toHaveText('Join waitlist', { timeout: 5000 });
  });

  test('Hold seats', async ({ page, userName }) => {
    await page.route('**/api/events/*/holds', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return route.fallback();
    });
    await signIn(page, userName);
    await openWaitlist(page);
    await seatButton(page, 'A-5-2', 'free').click();
    await holdButton(page).click();

    await expect(holdButton(page)).toHaveText('Holding…');
    await expect(joinButton(page)).toHaveText('Join waitlist');
    await expect(joinButton(page)).toBeDisabled();
    await expect(page.getByTestId('your-hold')).toBeVisible({ timeout: 5000 });
  });
});

const inside = (box: { x: number; y: number; width: number; height: number }, viewport: { height: number }) =>
  box.y >= 0 && box.y + box.height <= viewport.height;

test.describe('the page on a phone', () => {
  test.use({ viewport: { width: 375, height: 800 } });

  test('the seat map comes before the waitlist', async ({ page, userName }) => {
    await signIn(page, userName);
    const map = (await page.getByTestId('seat-map').boundingBox())!;
    const waitlist = (await page.getByTestId('waitlist').boundingBox())!;
    expect(map.y + map.height).toBeLessThanOrEqual(waitlist.y);
    expect(map.y).toBeLessThan(page.viewportSize()!.height); // the map is on the first screen
  });

  test('the Hold button is in view once a seat is selected, with the map still on screen', async ({
    page,
    userName,
  }) => {
    await signIn(page, userName);
    await seatButton(page, 'A-1-1', 'free').click();
    const button = holdButton(page);
    await expect(button).toBeEnabled();
    const viewport = page.viewportSize()!;
    expect(inside((await button.boundingBox())!, viewport)).toBe(true);
    const map = (await page.getByTestId('seat-map').boundingBox())!;
    expect(map.y).toBeLessThan(viewport.height - 200); // the map has not been scrolled away
    expect(map.y + map.height).toBeGreaterThan(0);
  });

  test('six selected seats: the panel stays in view and covers no seat that has focus', async ({ page, userName }) => {
    await signIn(page, userName);
    for (let seat = 1; seat <= 6; seat++) await seatButton(page, `A-1-${seat}`, 'free').click();
    const viewport = page.viewportSize()!;
    expect(inside((await holdButton(page).boundingBox())!, viewport)).toBe(true);
    const panel = page.getByTestId('selection');
    const panelBox = (await panel.boundingBox())!;
    expect(panelBox.height).toBeLessThan(viewport.height / 3);

    // Seats low in the map, reached with the keyboard, must end above the panel.
    for (const seat of ['B-9-1', 'D-9-10', 'E-9-5']) {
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
  });

  for (const [status, headers] of [
    [409, {}],
    [429, { 'retry-after': '30' }],
  ] as const) {
    test(`an answer of ${status} to Hold is on screen while the map is in view`, async ({ page, userName }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.route('**/api/events/*/holds', (route) =>
        route.request().method() === 'POST'
          ? route.fulfill({
              status,
              headers,
              contentType: 'application/json',
              body: errorBody(status === 409 ? 'SEAT_UNAVAILABLE' : 'RATE_LIMITED'),
            })
          : route.fallback(),
      );
      await signIn(page, userName);
      await seatButton(page, 'A-1-1', 'free').click();
      await page.evaluate(() => window.scrollTo(0, 330));
      await holdButton(page).click();
      const echo = page.getByTestId('selection').getByTestId('hold-answer');
      await expect(echo).toBeVisible();
      await expect(echo).toBeInViewport();
      if (status === 429) {
        await expect(echo).toContainText(/\d/); // the live wait
        // A disabled button must look disabled.
        await expect(holdButton(page)).toBeDisabled();
        const opacity = await holdButton(page).evaluate((element) => Number(getComputedStyle(element).opacity));
        expect(opacity).toBeLessThan(1);
      }
    });
  }

  test('a real 409 stays on screen after the refresh has dropped the taken seat', async ({
    page,
    userName,
    eventId,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    // The seat polls show the map as it was until the 409 has come, so the rival's hold is not yet seen by the page.
    let frozen: { status: number; body: Buffer; headers: Record<string, string> } | null = null;
    let release = false;
    await page.route('**/api/events/*/seats*', async (route) => {
      const headers = { ...route.request().headers() };
      delete headers['if-none-match'];
      const url = route
        .request()
        .url()
        .replace(/\/events\/[^/]+\/seats/, `/events/${eventId}/seats`);
      const response = await route.fetch({ url, headers });
      if (release) return route.fulfill({ response });
      frozen ??= { status: response.status(), body: await response.body(), headers: response.headers() };
      return route.fulfill(frozen);
    });
    await signIn(page, userName);
    await seatButton(page, 'A-1-1', 'free').click();
    expect((await hold(eventId, newUser('rival'), ['A-1-1'])).status).toBe(201);
    await page.evaluate(() => window.scrollTo(0, 500));
    await holdButton(page).click();
    const echo = page.getByTestId('selection').getByTestId('hold-answer');
    await expect(echo).toBeInViewport();
    release = true;
    await expect(seatButton(page, 'A-1-1', 'held')).toBeVisible({ timeout: 8_000 });
    await expect(page.getByTestId('selection')).toContainText('Choose up to');
    await expect(echo).toBeInViewport();
    await page.waitForTimeout(2_500);
    await expect(echo).toBeInViewport();
  });

  test('Tab from the map to Hold does not scroll the page', async ({ page, userName }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await signIn(page, userName);
    await seatButton(page, 'A-1-1', 'free').click();
    await page.evaluate(() => window.scrollTo(0, 330));
    await page.locator('[data-seat="A-1-1"]').focus();
    const before = await page.evaluate(() => window.scrollY);
    let reached = false;
    for (let press = 0; press < 6 && !reached; press++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => window.scrollY)).toBe(before);
      reached = await holdButton(page).evaluate((element) => element === document.activeElement);
    }
    // The page's own route handler may still be answering a poll: wait for it, or it runs on after the test.
    await page.unrouteAll({ behavior: 'wait' });
    expect(reached, 'Hold never took the focus').toBe(true);
  });

  test('every message comes into sight where the person is, also a second one much later', async ({
    page,
    userName,
  }) => {
    await signIn(page, userName);
    const notice = page.getByTestId('notice');
    const cancelOne = async () => {
      await seatButton(page, 'A-6-1', 'free').click();
      await holdButton(page).click();
      await page.getByRole('button', { name: 'Cancel hold' }).click();
      await expect(page.getByTestId('your-hold')).toHaveCount(0);
      await page.evaluate(() => window.scrollTo(0, 450));
      await expect(notice).toContainText('Hold cancelled');
    };
    await cancelOne();
    await expect(notice).toBeInViewport();
    await expect(notice).not.toBeInViewport({ timeout: 9000 }); // it goes back to its own place by itself
    await cancelOne();
    await expect(notice).toBeInViewport();
  });

  test('an offer that runs out is said in sight, although an older message was still on the page', async ({
    page,
    userName,
  }) => {
    test.setTimeout(45_000);
    let offer: object | null = null;
    await page.route('**/api/me', async (route) => {
      if (!offer) return route.fallback();
      return route.fulfill({ json: { activeHold: offer, bookings: [], waitlist: [] } });
    });
    await signIn(page, userName);
    const notice = page.getByTestId('notice');
    await seatButton(page, 'A-6-2', 'free').click();
    await holdButton(page).click();
    await page.getByRole('button', { name: 'Cancel hold' }).click();
    await expect(notice).toContainText('Hold cancelled');
    await page.evaluate(() => window.scrollTo(0, 450));
    await page.waitForTimeout(7500); // the first message has gone back to its place

    offer = {
      holdId: '00000000-0000-4000-8000-0000000000e1',
      seatIds: ['B-1-1'],
      expiresAt: new Date(Date.now() + 2500).toISOString(),
      fromWaitlist: true,
    };
    await expect(page.getByTestId('your-hold')).toBeVisible();
    await page.waitForTimeout(2500);
    offer = null;
    await expect(notice).toContainText('expired');
    await page.evaluate(() => window.scrollTo(0, 450));
    await expect(notice).toBeInViewport({ timeout: 2000 });
  });

  test('the last content is not covered at the end of the page', async ({ page, userName }) => {
    await signIn(page, userName);
    await seatButton(page, 'A-1-1', 'free').click();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const covered = await page.getByTestId('bookings').evaluate((element) => {
      const box = element.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return box.bottom > window.innerHeight || !(top === element || element.contains(top));
    });
    expect(covered).toBe(false);
  });
});

async function topOf(locator: Locator): Promise<number> {
  return (await locator.boundingBox())!.y;
}

test('the page reads in the order event, hold, map, selection, waitlist, bookings', async ({
  page,
  userName,
  eventId,
}) => {
  await mustHold(eventId, userName, ['D-1-1']);
  await signIn(page, userName);
  await expect(page.getByTestId('your-hold')).toBeVisible();
  await expect(page.getByTestId('seat-map')).toBeVisible();
  const inOrder = await page.evaluate(() => {
    const nodes = ['.poster', '[data-testid="your-hold"]', '[data-testid="seat-map"]'].concat(
      ['selection', 'waitlist', 'bookings'].map((id) => `[data-testid="${id}"]`),
    );
    const found = nodes.map((selector) => document.querySelector(selector)!);
    return found.every((node, index) => index === 0 || !!(found[index - 1]!.compareDocumentPosition(node) & 4));
  });
  expect(inOrder).toBe(true);
});

test.describe('wide screens', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('the panels sit beside the map, on the far side in Arabic', async ({ page, userName }) => {
    await signIn(page, userName);
    const mapX = async () => (await page.getByTestId('seat-map').boundingBox())!.x;
    const sideX = async () => (await page.getByTestId('waitlist').boundingBox())!.x;
    expect(await mapX()).toBeLessThan(await sideX());
    expect(await topOf(page.getByTestId('waitlist'))).toBeLessThan(
      (await page.getByTestId('seat-map').boundingBox())!.y + 400,
    );
    await toArabic(page);
    expect(await mapX()).toBeGreaterThan(await sideX());
  });
});

test.describe('copy', () => {
  test('a cancelled hold does not promise free seats', async ({ page, userName }) => {
    await signIn(page, userName);
    await seatButton(page, 'B-1-1', 'free').click();
    await holdButton(page).click();
    await page.getByRole('button', { name: 'Cancel hold' }).click();
    const notice = page.getByTestId('notice');
    await expect(notice).toContainText('Hold cancelled');
    await expect(notice).not.toContainText(/free|available/i);
  });

  test('in Arabic a cancelled hold does not promise free seats either', async ({ page, userName }) => {
    await signIn(page, userName);
    await toArabic(page);
    await seatButton(page, 'B-1-2', 'متاح').click();
    await page.getByRole('button', { name: 'احجز المقاعد' }).click();
    await page.getByRole('button', { name: 'إلغاء الحجز المؤقت' }).click();
    const notice = page.getByTestId('notice');
    await expect(notice).toContainText('تم إلغاء الحجز المؤقت');
    await expect(notice).not.toContainText('متاحة');
  });

  test('an Arabic offer says the seats are held for a while, with the Arabic comma between them', async ({
    page,
    userName,
  }) => {
    await mockHold(page, {
      holdId: '00000000-0000-4000-8000-000000000002',
      seatIds: ['E-1-1', 'E-1-2'],
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      fromWaitlist: true,
    });
    await signIn(page, userName);
    await toArabic(page);
    const offer = page.getByTestId('offer');
    await expect(offer).toContainText('مؤقتًا');
    await expect(offer).toContainText('E-1-1، E-1-2');
  });

  test('the confirmed notice lists the seats the way the page does, in Arabic too', async ({ page, userName }) => {
    await signIn(page, userName);
    await toArabic(page);
    await seatButton(page, 'B-2-1', 'متاح').click();
    await seatButton(page, 'B-2-2', 'متاح').click();
    await page.getByRole('button', { name: 'احجز المقاعد' }).click();
    await page.getByRole('button', { name: 'تأكيد الحجز' }).click();
    const notice = page.getByTestId('notice');
    await expect(notice).toContainText('B-2-1، B-2-2');
    await expect(notice.locator('bdi.seat-id')).toHaveCount(2);
  });

  for (const [language, hint] of [
    ['en', 'Use the arrow keys to move between seats'],
    ['ar', 'استخدم مفاتيح الأسهم للانتقال بين المقاعد'],
  ] as const) {
    test(`the seat map keyboard hint is shown (${language})`, async ({ page, userName }) => {
      await signIn(page, userName);
      if (language === 'ar') await toArabic(page);
      await expect(page.getByText(hint)).toBeVisible();
      const described = await page.getByTestId('seat-map').getAttribute('aria-describedby');
      expect(described).toBeTruthy();
    });
  }

  for (const language of ['en', 'ar'] as const) {
    test(`the bracketed zone of the event time never breaks (${language})`, async ({ page, userName }) => {
      await page.setViewportSize({ width: 320, height: 700 });
      await signIn(page, userName);
      if (language === 'ar') await toArabic(page);
      const bracket = page.locator('.when bdi');
      await expect(bracket).toHaveText(/^\(Asia\/Amman \d\d:\d\d\)$/);
      expect(await bracket.evaluate((element) => element.getClientRects().length)).toBe(1);
      expect(await bracket.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe('nowrap');
    });
  }
});

test.describe('after Leave waitlist', () => {
  test('focus goes to the next entry, then to the form', async ({ page, userName, eventId }) => {
    await joinWaitlist(eventId, userName, 'B', 1);
    await joinWaitlist(eventId, userName, 'C', 1);
    await signIn(page, userName);
    const leave = page.getByRole('button', { name: /^Leave waitlist/ });
    await expect(leave).toHaveCount(2);
    await leave.first().click();
    await expect(leave).toHaveCount(1);
    await expect(leave.first()).toBeFocused();

    await leave.first().click();
    await expect(leave).toHaveCount(0);
    await expect(page.getByLabel('Section', { exact: true })).toBeFocused();
    expect((await me(userName)).body.waitlist).toEqual([]);
  });

  test('focus still moves when the answer to Leave comes later than the poll', async ({ page, userName, eventId }) => {
    await joinWaitlist(eventId, userName, 'B', 1);
    await joinWaitlist(eventId, userName, 'C', 1);
    await page.route('**/api/waitlist/*', async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      const response = await route.fetch(); // the server commits at once
      await new Promise((resolve) => setTimeout(resolve, 1800)); // the answer comes after a poll
      return route.fulfill({ response });
    });
    await signIn(page, userName);
    const leave = page.getByRole('button', { name: /^Leave waitlist/ });
    await expect(leave).toHaveCount(2);
    await leave.first().click();
    await expect(leave).toHaveCount(1);
    await expect(leave.first()).toBeFocused({ timeout: 8_000 });
  });

  test('focus stays on a seat chosen while Leave was still on its way', async ({ page, userName, eventId }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await joinWaitlist(eventId, userName, 'B', 1);
    await joinWaitlist(eventId, userName, 'C', 1);
    await page.route('**/api/waitlist/*', async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 1800));
      return route.fulfill({ response });
    });
    await signIn(page, userName);
    const leave = page.getByRole('button', { name: /^Leave waitlist/ });
    await expect(leave).toHaveCount(2);
    await leave.first().click();
    const seat = seatButton(page, 'A-1-1', 'free');
    await seat.focus();
    await expect(seat).toBeFocused();
    const scrollY = await page.evaluate(() => window.scrollY);
    await expect(leave).toHaveCount(1, { timeout: 8_000 });
    await page.waitForTimeout(500);
    await expect(seat).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
  });

  test('focus still moves when the answer to Leave is lost', async ({ page, userName, eventId }) => {
    await joinWaitlist(eventId, userName, 'B', 1);
    await joinWaitlist(eventId, userName, 'C', 1);
    await page.route('**/api/waitlist/*', async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      await route.fetch(); // the server commits, the answer never arrives
      return route.abort('connectionreset');
    });
    await signIn(page, userName);
    const leave = page.getByRole('button', { name: /^Leave waitlist/ });
    await expect(leave).toHaveCount(2);
    await leave.first().click();
    await expect(leave).toHaveCount(1);
    await expect(leave.first()).toBeFocused({ timeout: 8_000 });
  });
});

test.describe('a request that never answers', () => {
  test('a stalled join gives the network message and Confirm works again', async ({ page, userName, eventId }) => {
    test.setTimeout(60_000);
    await mustHold(eventId, userName, ['A-1-1']);
    await page.route('**/api/events/*/waitlist', (route) =>
      route.request().method() === 'POST' ? new Promise<void>(() => undefined) : route.fallback(),
    );
    await signIn(page, userName);
    const confirm = page.getByRole('button', { name: 'Confirm booking' });
    await openWaitlist(page);
    await joinButton(page).click();
    await expect(confirm).toBeDisabled();
    await expect(page.getByTestId('error')).toContainText('No answer from the server', { timeout: 30_000 });
    await expect(confirm).toBeEnabled();
  });

  test('a stalled leave gives the network message and Confirm works again', async ({ page, userName, eventId }) => {
    test.setTimeout(60_000);
    await joinWaitlist(eventId, userName, 'B', 1);
    await mustHold(eventId, userName, ['A-1-1']);
    await page.route('**/api/waitlist/*', (route) =>
      route.request().method() === 'DELETE' ? new Promise<void>(() => undefined) : route.fallback(),
    );
    await signIn(page, userName);
    await page.getByRole('button', { name: /^Leave waitlist/ }).click();
    await expect(page.getByTestId('error')).toContainText('No answer from the server', { timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Confirm booking' })).toBeEnabled();
  });
});

test('the name in "Booking as" is isolated', async ({ page, userName }) => {
  await signIn(page, userName);
  await expect(page.locator('.who bdi')).toHaveText(userName);
});
