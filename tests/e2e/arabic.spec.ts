/// <reference lib="dom" />
import type { Locator, Page } from '@playwright/test';
import { me } from '../support/api.js';
import { ar } from '../../apps/web/src/i18n/ar.js';
import { en, enPlurals } from '../../apps/web/src/i18n/en.js';
import { expect, seatButton, signIn, test } from './fixtures.js';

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
  await expect(page.getByTestId('your-hold')).toContainText('A-3-3, A-3-4');
  await page.getByRole('button', { name: ar.holdConfirm }).click();
  await expect(page.getByTestId('bookings')).toContainText('A-3-3, A-3-4');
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
  await expect(page.getByTestId('your-hold')).toContainText('C-1-1, C-1-2');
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
  await expect(page.getByTestId('selection')).toContainText('A-1-1, A-1-2');

  await focus(page.getByRole('button', { name: ar.holdButton }), 'Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('your-hold')).toContainText('A-1-1, A-1-2');

  await focus(page.getByRole('button', { name: ar.holdConfirm }), 'Shift+Tab');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('bookings')).toContainText('A-1-1, A-1-2');
});
