/// <reference lib="dom" />
import type { Page } from '@playwright/test';
import { hold } from '../support/api.js';
import { newUser } from '../support/api.js';
import { anySeatButton, expect, openSection, seatButton, signIn, test } from './fixtures.js';

test('shows 500 seats and at most 6 can be selected', async ({ page, userName }) => {
  await signIn(page, userName);
  await expect(anySeatButton(page)).toHaveCount(500);

  const seats = ['A-1-1', 'A-1-2', 'A-1-3', 'A-1-4', 'A-1-5', 'A-1-6', 'A-1-7'];
  for (const seat of seats) await seatButton(page, seat, 'free').click();

  await expect(page.locator('button[aria-pressed="true"]')).toHaveCount(6);
  await expect(page.getByText('You can select at most 6 seats')).toBeVisible();
  await expect(page.getByTestId('selection')).toContainText('6 of 6 selected');
  await expect(seatButton(page, 'A-1-7', 'free')).toHaveAttribute('aria-pressed', 'false');
});

test('a seat taken elsewhere changes within 2 seconds', async ({ page, userName, eventId }) => {
  await signIn(page, userName);
  await expect(seatButton(page, 'B-3-4', 'free')).toBeVisible();

  const other = newUser('other');
  const response = await hold(eventId, other, ['B-3-4']);
  expect(response.status).toBe(201);

  await expect(seatButton(page, 'B-3-4', 'held')).toBeVisible({ timeout: 2000 });
});

test("changing the name clears the old user's data", async ({ page, userName, eventId }) => {
  const held = await hold(eventId, userName, ['A-1-1']);
  expect(held.status).toBe(201);

  let delayOldAnswers = false;
  await page.route('**/api/me', async (route) => {
    if (delayOldAnswers && route.request().headers()['x-user-id'] === userName) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    // The page may have given up on this request by now.
    await route.fallback().catch(() => {});
  });

  await signIn(page, userName);
  await expect(page.getByTestId('your-hold')).toContainText('A-1-1');
  await seatButton(page, 'B-2-1', 'free').click();
  await seatButton(page, 'B-2-2', 'free').click();
  await expect(page.getByTestId('selection')).toContainText('2 of 6 selected');

  delayOldAnswers = true;
  await page.waitForRequest((request) => request.url().endsWith('/api/me')); // an old answer is now on its way

  await page.getByRole('button', { name: 'Change name' }).click();
  await page.getByLabel('Your name').fill(newUser('second'));
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByTestId('selection')).not.toContainText('selected');
  await expect(page.locator('button[aria-pressed="true"]')).toHaveCount(0);
  await expect(page.getByTestId('your-hold')).toHaveCount(0);
  await page.waitForTimeout(2500); // longer than the delayed answer
  await expect(page.getByTestId('your-hold')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /, yours$/ })).toHaveCount(0);
  await expect(seatButton(page, 'A-1-1', 'held')).toBeVisible();
});

test('goes offline and recovers', async ({ page, userName }) => {
  let blocked = false;
  await page.route('**/api/**', (route) => (blocked ? route.abort() : route.fallback()));

  await signIn(page, userName);
  await expect(anySeatButton(page)).toHaveCount(500);
  await expect(page.getByText('No connection')).toHaveCount(0);

  blocked = true;
  await expect(page.getByText('No connection')).toBeVisible({ timeout: 8000 });

  blocked = false;
  await expect(page.getByText('No connection')).toHaveCount(0, { timeout: 8000 });
});

test('a stalled connection counts as offline, and polling recovers when it answers again', async ({
  page,
  userName,
}) => {
  let stalled = false;
  const waiting: (() => void)[] = [];
  await page.route('**/api/**', async (route) => {
    if (!stalled) return route.fallback();
    // Neither answered nor failed: the request just hangs, like a phone that lost its network without a reset.
    await new Promise<void>((resolve) => waiting.push(resolve));
    await route.fallback().catch(() => {}); // the page has usually given up on it by now
  });

  await signIn(page, userName);
  await expect(anySeatButton(page)).toHaveCount(500);
  await expect(page.getByText('No connection')).toHaveCount(0);

  stalled = true;
  await expect(page.getByText('No connection')).toBeVisible({ timeout: 15_000 });

  stalled = false;
  waiting.splice(0).forEach((release) => release());
  await expect(page.getByText('No connection')).toHaveCount(0, { timeout: 8000 });
});

test('the server render carries the language and direction of a saved language', async ({ request }) => {
  const arabic = await (await request.get('/', { headers: { cookie: 'locale=ar' } })).text();
  expect(arabic).toMatch(/<html[^>]*lang="ar"/);
  expect(arabic).toMatch(/<html[^>]*dir="rtl"/);
  const english = await (await request.get('/')).text();
  expect(english).toMatch(/<html[^>]*lang="en"/);
  expect(english).toMatch(/<html[^>]*dir="ltr"/);
});

/** The geometry the user sees: every seat that is drawn is whole inside the map, and no two seats overlap. */
async function seatGeometry(page: Page) {
  return page.evaluate(() => {
    const map = document.querySelector('[data-testid="seat-map"]')!;
    const box = map.getBoundingClientRect();
    const seats = [...document.querySelectorAll<HTMLElement>('[data-seat]')]
      .map((el) => ({ id: el.dataset['seat']!, rect: el.getBoundingClientRect() }))
      .filter((seat) => seat.rect.width > 0); // on a phone only the open section is drawn
    const first = document.querySelector('[data-seat="A-1-1"]')!.getBoundingClientRect();
    const rowNumber = document.querySelector('.row-number')!.getBoundingClientRect();
    // There is nothing to scroll sideways, so nothing may lie outside the map or the screen on either side.
    const outside = [rowNumber, ...seats.map((seat) => seat.rect)].filter(
      (r) => r.left < Math.max(0, box.left - 1) || r.right > Math.min(window.innerWidth, box.right + 1),
    ).length;
    let overlaps = 0;
    for (let a = 0; a < seats.length; a++) {
      for (let b = a + 1; b < seats.length; b++) {
        const x = seats[a]!.rect;
        const y = seats[b]!.rect;
        if (x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1) overlaps++;
      }
    }
    return {
      drawn: seats.length,
      seat: { width: first.width, height: first.height },
      outside,
      overlaps,
      pageWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    };
  });
}

test.describe('at 375 px, with a finger', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  for (const locale of ['en', 'ar']) {
    test(`a whole section fits across the screen, with seats a finger can hit (${locale})`, async ({
      page,
      context,
      userName,
    }) => {
      const url = process.env['WEB_URL'] ?? 'http://localhost:3000';
      if (locale === 'ar') await context.addCookies([{ name: 'locale', value: 'ar', url }]);
      await page.goto('/');
      await page.locator('form input').fill(userName);
      await page.locator('form button[type="submit"]').click();
      await expect(page.locator('[data-seat]')).toHaveCount(500);
      const g = await seatGeometry(page);
      expect(g.drawn).toBe(100);
      // Ten seats across 375 px leave 32 px each; there is no dead space between them (WCAG 2.2 asks for 24).
      expect(g.seat.width).toBeGreaterThanOrEqual(32);
      expect(g.seat.height).toBeGreaterThanOrEqual(40);
      expect(g.outside).toBe(0);
      expect(g.overlaps).toBe(0);
      expect(g.pageWidth).toBeLessThanOrEqual(g.viewport);
    });
  }
});

test.describe('on a tablet, with a finger', () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });

  test('no two seats overlap', async ({ page, userName }) => {
    await signIn(page, userName);
    await expect(anySeatButton(page)).toHaveCount(500);
    const g = await seatGeometry(page);
    expect(g.overlaps).toBe(0);
    expect(g.drawn).toBe(500);
    expect(g.outside).toBe(0);
    // Tapping the middle of the last seat of a row picks that seat, not its neighbour in the next section.
    await page.locator('[data-seat="A-1-10"]').tap();
    await expect(page.getByTestId('selection')).toContainText('A-1-10');
  });
});

test.describe('on a phone the map shows one section at a time', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  for (const width of [375, 320]) {
    test(`nothing scrolls sideways at ${width} px, neither the page nor the map`, async ({ page, userName }) => {
      await page.setViewportSize({ width, height: 812 });
      await signIn(page, userName);
      await expect(anySeatButton(page)).toHaveCount(100);
      const sizes = await page.evaluate(() => {
        const map = document.querySelector('[data-testid="seat-map"]')!;
        return {
          page: document.documentElement.scrollWidth - window.innerWidth,
          map: map.scrollWidth - map.clientWidth,
        };
      });
      expect(sizes.page).toBeLessThanOrEqual(0);
      expect(sizes.map).toBeLessThanOrEqual(0);
    });
  }

  test('the plan opens a section, says which one is open and counts what is selected there', async ({
    page,
    userName,
  }) => {
    await signIn(page, userName);
    const planButton = (section: string) => page.locator(`button[data-section="${section}"]`);
    await expect(planButton('A')).toHaveAttribute('aria-current', 'true');
    await seatButton(page, 'A-2-3', 'free').click();

    await openSection(page, 'D');
    await expect(planButton('D')).toHaveAttribute('aria-current', 'true');
    await expect(planButton('A')).not.toHaveAttribute('aria-current');
    await expect(page.locator('[data-seat="A-2-3"]')).toBeHidden();
    await seatButton(page, 'D-4-5', 'free').click();

    // What was chosen in a section that is not shown is still selected, and still said.
    await expect(page.getByTestId('selection')).toContainText('A-2-3, D-4-5');
    await expect(planButton('A')).toHaveAccessibleName(/Section A.*1 selected/);
  });

  test('the arrow keys go on into the next section, which opens', async ({ page, userName }) => {
    await signIn(page, userName);
    await page.locator('[data-seat="A-10-10"]').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-seat="B-1-1"]')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('[data-seat="A-10-10"]')).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.locator('[data-seat="E-10-10"]')).toBeFocused();
  });
});

test('a selected seat can be taken out on its own, and the focus stays on the page', async ({ page, userName }) => {
  await signIn(page, userName);
  await seatButton(page, 'C-1-1', 'free').click();
  await seatButton(page, 'C-1-2', 'free').click();
  await page.getByRole('button', { name: 'Remove C-1-1' }).focus();
  await page.keyboard.press('Enter');
  await expect(seatButton(page, 'C-1-1', 'free')).toBeVisible();
  await expect(seatButton(page, 'C-1-2', 'selected')).toBeVisible();
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
});
