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

test('tapping the focused femur reports it', async ({ page }) => {
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await page.waitForTimeout(1200); // focus animation is ~0.6 s
  await tapCentre(page);
  await expect(page.getByTestId('last-press')).toContainText('"id": "FMA24474"');
});

test('female shows model-unavailable', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('radio', { name: 'Female' }).check();
  await expect(page.getByTestId('errors')).toContainText('model-unavailable');
});

test('hide selected removes the part from taps', async ({ page }) => {
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await page.waitForTimeout(1200);
  await tapCentre(page);
  await expect(page.getByTestId('last-press')).toContainText('"id": "FMA24474"');

  await page.getByRole('button', { name: 'Hide selected' }).click();
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await expect(page.getByTestId('last-press')).not.toContainText('FMA24474');
  await tapCentre(page);
  await page.waitForTimeout(500);
  await expect(page.getByTestId('last-press')).not.toContainText('FMA24474');
});
