/// <reference lib="dom" />
import type { Locator, Page } from '@playwright/test';
import { me } from '../support/api.js';
import { ar } from '../../apps/web/src/i18n/ar.js';
import { en, enPlurals } from '../../apps/web/src/i18n/en.js';
import { expect, openSection, openWaitlist, seatButton, signIn, test } from './fixtures.js';

const toArabic = (page: Page) => page.getByRole('button', { name: 'العربية' }).click();

/** The English words of the dictionary that Arabic does not share, without their `{placeholders}`. */
function englishFragments(): string[] {
  const english: string[] = [];
  for (const key of Object.keys(en) as (keyof typeof en)[]) if (en[key] !== ar[key]) english.push(en[key]);
  for (const forms of Object.values(enPlurals)) english.push(...Object.values(forms));
  const fragments: string[] = [];
  for (const phrase of english) {
    for (const part of phrase.split(/\{\w+\}/)) {
      const text = part.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
      if (/[A-Za-z]{3}/.test(text)) fragments.push(text);
    }
  }
  return fragments;
}

test('the whole page is right to left', async ({ page, userName }) => {
  await signIn(page, userName);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await toArabic(page);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('button', { name: ar.nameChange })).toBeVisible();
});

test('seat ids stay left to right', async ({ page, userName }) => {
  await signIn(page, userName);
  await toArabic(page);
  await seatButton(page, 'B-4-7', 'متاح').click();
  const id = page.getByTestId('selection').locator('bdi', { hasText: 'B-4-7' });
  await expect(id).toBeVisible();
  expect(await id.evaluate((element) => getComputedStyle(element).direction)).toBe('ltr');
  expect(await page.getByTestId('seat-map').evaluate((element) => getComputedStyle(element).direction)).toBe('ltr');
});

test('no English label is left', async ({ page, userName }) => {
  await page.goto('/');
  await toArabic(page);
  const bodyText = async () => page.locator('body').innerText();
  for (const word of englishFragments()) expect(await bodyText(), `name form: ${word}`).not.toContain(word);

  await page.getByLabel(ar.nameLabel).fill(userName);
  await page.getByRole('button', { name: ar.nameContinue }).click();
  await seatButton(page, 'A-1-1', 'متاح').click();
  await page.getByRole('button', { name: ar.holdButton }).click();
  await expect(page.getByTestId('your-hold')).toBeVisible();
  await openWaitlist(page);
  await page.getByLabel(ar.waitlistSection, { exact: true }).selectOption('C');
  await page.getByRole('button', { name: ar.waitlistJoin }).click();
  await expect(page.getByTestId('position')).toBeVisible();
  await page.getByRole('button', { name: ar.holdConfirm }).click();
  await expect(page.getByTestId('bookings')).toContainText('A-1-1');

  const text = await bodyText();
  for (const word of englishFragments()) {
    // The event name and the user's name come from the server and the visitor, not from the dictionary.
    expect(text, `board: ${word}`).not.toContain(word);
  }
  // The only button named with Latin letters is the one that switches back to English.
  await expect(page.getByRole('button', { name: /[A-Za-z]{4,}/ })).toHaveText(['English']);
});

test('a user named سلمى can hold and confirm', async ({ page, eventId }) => {
  void eventId;
  await page.goto('/');
  await toArabic(page);
  await page.getByLabel(ar.nameLabel).fill('سلمى');
  await page.getByRole('button', { name: ar.nameContinue }).click();
  await expect(page.getByText('سلمى')).toBeVisible();

  await seatButton(page, 'A-3-3', 'متاح').click();
  await seatButton(page, 'A-3-4', 'متاح').click();
  await page.getByRole('button', { name: ar.holdButton }).click();
  await expect(page.getByTestId('your-hold')).toContainText('A-3-3، A-3-4');
  await page.getByRole('button', { name: ar.holdConfirm }).click();
  await expect(page.getByTestId('bookings')).toContainText('A-3-3، A-3-4');
  expect((await me('سلمى')).body.bookings.some((b: { seatIds: string[] }) => b.seatIds.includes('A-3-3'))).toBe(true);
});

test('switching the language keeps the name, the selection and the hold', async ({ page, userName }) => {
  await signIn(page, userName);
  await seatButton(page, 'C-1-1', 'free').click();
  await seatButton(page, 'C-1-2', 'free').click();
  await page.getByRole('button', { name: 'Hold seats' }).click();
  await expect(page.getByTestId('your-hold')).toContainText('C-1-1, C-1-2');
  await seatButton(page, 'C-2-1', 'free').click();
  await expect(page.getByTestId('selection')).toContainText('C-2-1');
  const before = await page.getByTestId('countdown').textContent();

  await toArabic(page);
  await expect(page.getByText(userName)).toBeVisible();
  await expect(page.getByTestId('selection')).toContainText('C-2-1');
  await expect(page.getByTestId('your-hold')).toContainText('C-1-1، C-1-2');
  expect(before).toMatch(/^\d+:\d\d$/);

  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByTestId('your-hold')).toContainText('C-1-1, C-1-2');
  await expect(page.getByText(userName)).toBeVisible();
});

test('the page works with the keyboard only', async ({ page, userName }) => {
  await signIn(page, userName);
  await toArabic(page);
  /** Tab (or Shift+Tab) until the wanted control has focus, the way a person does. */
  async function focus(target: Locator, key = 'Tab') {
    for (let step = 0; step < 60; step++) {
      if (await target.evaluate((element) => element === document.activeElement)) return;
      await page.keyboard.press(key);
    }
    throw new Error('the control cannot be reached with the keyboard');
  }

  await focus(page.locator('[data-seat="A-1-1"]'));
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('selection')).toContainText('A-1-1، A-1-2');

  await focus(page.getByRole('button', { name: ar.holdButton }), 'Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('your-hold')).toContainText('A-1-1، A-1-2');

  await focus(page.getByRole('button', { name: ar.holdConfirm }), 'Shift+Tab');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('bookings')).toContainText('A-1-1، A-1-2');
});

/** The left (or right) edge of the first occurrence of `needle` in the text of `root`, as drawn on screen. */
async function drawnX(root: Locator, needle: string, edge: 'left' | 'right' = 'left'): Promise<number> {
  return root.evaluate(
    (element, args) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node.textContent ?? '').indexOf(args.needle);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + args.needle.length);
        const box = range.getBoundingClientRect();
        return args.edge === 'left' ? box.left : box.right;
      }
      throw new Error(`not drawn: ${args.needle}`);
    },
    { needle, edge },
  );
}

test('a waitlist entry of 3 seats reads section first, then the count', async ({ page, userName }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn(page, userName);
  await toArabic(page);
  await openWaitlist(page);
  await page.getByLabel(ar.waitlistSection, { exact: true }).selectOption('B');
  await page.getByLabel(ar.waitlistSeatsWanted).selectOption('3');
  await page.getByRole('button', { name: ar.waitlistJoin }).click();
  const entry = page.getByTestId('waitlist').locator('li');
  await expect(entry).toContainText('القسم B');
  // Right to left: the word "section" and its letter come first (right), the number of seats after them (left).
  const letter = await drawnX(entry, 'B');
  const digit = await drawnX(entry, '3');
  expect(letter, 'the letter is drawn to the right of the count').toBeGreaterThan(digit);
});

test('on a phone every section can be opened, and its heading is in view', async ({ page, userName }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn(page, userName);
  await toArabic(page);
  const map = page.getByTestId('seat-map');
  await expect(map).toBeVisible();
  const mapBox = (await map.boundingBox())!;
  for (const section of ['A', 'B', 'C', 'D', 'E']) {
    await openSection(page, section);
    const heading = page.locator(`#section-${section}`);
    const left = await drawnX(heading, 'القسم', 'left');
    const right = await drawnX(heading, section, 'right');
    expect(left, `heading ${section} starts inside the map`).toBeGreaterThanOrEqual(mapBox.x);
    expect(right, `heading ${section} ends inside the map`).toBeLessThanOrEqual(mapBox.x + mapBox.width);
  }
});

test('the list of taken seats follows the words that introduce it', async ({ page, userName }) => {
  await page.route('**/api/events/*/holds', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'SEAT_UNAVAILABLE', message: 'taken', unavailable: ['B-4-7', 'B-4-8'] },
          }),
        })
      : route.fallback(),
  );
  await signIn(page, userName);
  await toArabic(page);
  await seatButton(page, 'B-4-7', 'متاح').click();
  await page.getByRole('button', { name: ar.holdButton }).click();
  const alert = page.getByTestId('error').getByRole('alert');
  await expect(alert).toContainText('B-4-7، B-4-8');
  // Right to left: "not available" is drawn to the right of the ids it introduces.
  const word = await drawnX(alert, 'غير', 'right');
  const ids = await drawnX(alert, 'B-4-7', 'right');
  expect(word).toBeGreaterThan(ids);
});
