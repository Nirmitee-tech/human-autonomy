import { expect, test, type Page } from '@playwright/test';

async function waitReady(page: Page) {
  await expect(page.locator('[data-ready="true"]')).toBeVisible({ timeout: 45_000 });
}

/** Clicks the middle of the canvas. */
async function tapCentre(page: Page) {
  const box = await page.locator('canvas').boundingBox();
  if (!box) throw new Error('canvas has no box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/**
 * Waits until the canvas stops changing (two identical frames in a row), i.e. the ~0.6 s focus
 * animation has finished. Needed because a tap mid-animation interrupts it and leaves the camera
 * part-way, after which no retry can hit the part.
 */
async function waitSettled(page: Page) {
  const canvas = page.locator('canvas');
  let prev = await canvas.screenshot();
  await expect(async () => {
    await page.waitForTimeout(300);
    const next = await canvas.screenshot();
    const same = next.equals(prev);
    prev = next;
    expect(same).toBe(true);
  }).toPass({ timeout: 20_000, intervals: [0] });
}

/** Taps the centre until `last-press` shows `text`; retries cover slow software-WebGL frames and the focus animation. */
async function tapUntil(page: Page, text: string | RegExp) {
  await waitSettled(page);
  await expect(async () => {
    await tapCentre(page);
    await expect(page.getByTestId('last-press')).toContainText(text, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
}

test('tapping the focused femur reports it', async ({ page }) => {
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await tapUntil(page, '"id": "FMA24474"');
});

test('female shows model-unavailable', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('radio', { name: 'Female' }).check();
  await expect(page.getByTestId('errors')).toContainText('model-unavailable');
});

test('hide selected removes the part from taps', async ({ page }) => {
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await tapUntil(page, '"id": "FMA24474"');

  await page.getByRole('button', { name: 'Hide selected' }).click();
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await expect(page.getByTestId('last-press')).toHaveText('');

  // Nothing lies behind the right femur at the centre, so to prove a tap is processed after the
  // hide, focus a different known bone via search (the left femur) and tap until it is reported.
  // The hidden femur must not be the one reported.
  await page.getByLabel('Search parts').fill('left femur');
  await page.getByRole('button', { name: 'Left femur', exact: true }).click();
  await tapUntil(page, '"name": "Left femur"');
  await expect(page.getByTestId('last-press')).not.toContainText('"id": "FMA24474"');
});
