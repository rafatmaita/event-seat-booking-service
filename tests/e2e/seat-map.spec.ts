/// <reference lib="dom" />
import { hold } from '../support/api.js';
import { newUser } from '../support/api.js';
import { anySeatButton, expect, seatButton, signIn, test } from './fixtures.js';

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

test('the server render carries the language and direction of a saved language', async ({ request }) => {
  const arabic = await (await request.get('/', { headers: { cookie: 'locale=ar' } })).text();
  expect(arabic).toMatch(/<html[^>]*lang="ar"/);
  expect(arabic).toMatch(/<html[^>]*dir="rtl"/);
  const english = await (await request.get('/')).text();
  expect(english).toMatch(/<html[^>]*lang="en"/);
  expect(english).toMatch(/<html[^>]*dir="ltr"/);
});

test.describe('at 375 px', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('only the map scrolls sideways, never the page', async ({ page, userName }) => {
    await signIn(page, userName);
    await expect(anySeatButton(page)).toHaveCount(500);
    const sizes = await page.evaluate(() => {
      const map = document.querySelector('[data-testid="seat-map"]')!;
      return {
        pageWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
        mapScrollable: map.scrollWidth > map.clientWidth,
        mapOverflow: getComputedStyle(map).overflowX,
      };
    });
    expect(sizes.pageWidth).toBeLessThanOrEqual(sizes.viewport);
    expect(sizes.mapScrollable).toBe(true);
    expect(sizes.mapOverflow).toBe('auto');
  });
});
