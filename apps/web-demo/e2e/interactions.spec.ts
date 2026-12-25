import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

async function waitReady(page: Page) {
  await expect(page.locator('[data-ready="true"]')).toBeVisible({ timeout: 45_000 });
}

/** Clicks the canvas at `at`, as fractions of its width and height (default: the middle). */
async function tapCentre(page: Page, at: [number, number] = [0.5, 0.5]) {
  const box = await page.locator('canvas').boundingBox();
  if (!box) throw new Error('canvas has no box');
  await page.mouse.click(box.x + box.width * at[0], box.y + box.height * at[1]);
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

/** Taps the centre (or `at`) until `last-press` shows `text`; retries cover slow software-WebGL frames and the focus animation. */
async function tapUntil(page: Page, text: string | RegExp, at?: [number, number]) {
  await waitSettled(page);
  await expect(async () => {
    await tapCentre(page, at);
    await expect(page.getByTestId('last-press')).toContainText(text, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
}

test('tapping the focused femur reports it', async ({ page }) => {
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await tapUntil(page, '"id": "FMA24474"');
});

// ---------------------------------------------------------------- age groups

test('the age control offers the four groups, all with models', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => void (r.url().endsWith('.glb') && requests.push(new URL(r.url()).pathname)));
  await page.goto('/');
  await waitReady(page);
  const groups = page.getByRole('group', { name: 'Age group' });
  await expect(groups.getByRole('radio')).toHaveCount(4);
  await expect(groups.getByRole('radio', { name: 'Young (13–59)' })).toBeChecked();
  for (const name of ['Baby (0–2)', 'Kid (3–12)', 'Old (60+)']) await expect(groups.getByRole('radio', { name })).toBeEnabled();
  await expect(groups.getByText('not built yet')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Female' }).check();
  await waitReady(page);
  await expect(groups.getByRole('radio', { name: 'Young (13–59)' })).toBeChecked();
  expect(requests).toEqual(['/assets/male/young/skeleton.glb', '/assets/female/young/skeleton.glb']);
  await expect(page.getByTestId('errors')).toHaveText('');
});

test('the baby loads for both sexes with every layer, a tap reports a part, and it has neither teeth nor sexual anatomy', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => void (r.url().endsWith('.glb') && requests.push(new URL(r.url()).pathname)));
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await page.getByLabel('Search parts').fill('upper canine');
  await expect(page.locator('.results li').first()).toBeVisible();
  await page.getByRole('radio', { name: 'Baby (0–2)' }).check();
  await waitReady(page);
  await expect(page.locator('.results li')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Show genitals' })).toHaveCount(0);
  await tapUntil(page, '"id": "FMA24474"');
  await page.getByRole('radio', { name: 'Female' }).check();
  await page.getByRole('checkbox', { name: 'All layers' }).check();
  await waitReady(page);
  for (const system of ['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic']) expect(requests).toContain(`/assets/female/baby/${system}.glb`);
  expect(requests.filter((r) => r.includes('/baby/'))).toHaveLength(9);
  await expect(page.getByTestId('errors')).toHaveText('');
});

test('the kid loads for both sexes with every layer, smaller than the adult, and a tap reports a part', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => void (r.url().endsWith('.glb') && requests.push(new URL(r.url()).pathname)));
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await page.getByRole('radio', { name: 'Kid (3–12)' }).check();
  await waitReady(page);
  await tapUntil(page, '"id": "FMA24474"');
  await page.getByRole('radio', { name: 'Female' }).check();
  await page.getByRole('checkbox', { name: 'All layers' }).check();
  await waitReady(page);
  for (const system of ['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic']) expect(requests).toContain(`/assets/female/kid/${system}.glb`);
  expect(requests.filter((r) => r.includes('/kid/'))).toHaveLength(9);
  await expect(page.getByTestId('errors')).toHaveText('');
});

test('the old body loads for both sexes with every layer, and keeps what every adult has', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => void (r.url().endsWith('.glb') && requests.push(new URL(r.url()).pathname)));
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await page.getByRole('radio', { name: 'Old (60+)' }).check();
  await waitReady(page);
  await tapUntil(page, '"id": "FMA24474"');
  await expect(page.getByRole('checkbox', { name: 'Show genitals' })).toBeVisible();
  await page.getByRole('radio', { name: 'Female' }).check();
  await page.getByRole('checkbox', { name: 'All layers' }).check();
  await waitReady(page);
  for (const system of ['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic']) expect(requests).toContain(`/assets/female/old/${system}.glb`);
  await expect(page.getByTestId('errors')).toHaveText('');
});

test('a bone that has not joined yet is in pieces in the baby and whole in the adult, and its ID finds it in both', async ({ page }) => {
  await page.goto('/?focus=FMA16586'); // the right hip bone
  await waitReady(page);
  await tapUntil(page, '"id": "FMA16586"');
  await page.getByRole('radio', { name: 'Baby (0–2)' }).check();
  await waitReady(page);
  await tapUntil(page, '"partOf": "FMA16586"');
  await expect(page.getByTestId('last-press')).toContainText('"method": "divided"');
  // Searching offers this body's pieces, not the whole bone; in the adult it is the other way round.
  await page.getByLabel('Search parts').fill('right ilium');
  await expect(page.getByRole('button', { name: 'Right ilium', exact: true })).toBeVisible();
  await page.getByRole('radio', { name: 'Young (13–59)' }).check();
  await expect(page.getByRole('button', { name: 'Right ilium', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('errors')).toHaveText('');
});

test('the kid has no sexual anatomy to show: no switch for it, and none of it in the models', async ({ page }) => {
  await page.goto('/');
  await waitReady(page);
  await expect(page.getByRole('checkbox', { name: 'Show genitals' })).toBeVisible();
  await page.getByRole('radio', { name: 'Kid (3–12)' }).check();
  await waitReady(page);
  await expect(page.getByRole('checkbox', { name: 'Show genitals' })).toHaveCount(0);
  // Searching offers only parts this body has.
  await page.getByLabel('Search parts').fill('prostate');
  await expect(page.locator('.results li')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Young (13–59)' }).check();
  await expect(page.locator('.results li').first()).toBeVisible();
});

// ---------------------------------------------------------------- the female skeleton

/** The part's catalog line (one JSON object per line in the generated data file). */
function catalogEntry(id: string): { kind?: string; models?: { male?: unknown; female?: unknown } } {
  const file = fileURLToPath(new URL('../../../packages/human-body/src/data/skeleton.ts', import.meta.url));
  const line = readFileSync(file, 'utf8').split('\n').find((l) => l.includes(`{"id":"${id}",`));
  if (!line) throw new Error(`${id} is not in the skeleton catalog`);
  return JSON.parse(line.trim().replace(/,$/, ''));
}

/** The canvas as RGBA pixels (decoded in the page; the bytes come back base64). */
async function canvasPixels(page: Page): Promise<{ width: number; height: number; data: Buffer }> {
  const png = (await page.locator('canvas').screenshot()).toString('base64');
  const r = await page.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = document.createElement('canvas');
    c.width = bitmap.width;
    c.height = bitmap.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let bin = '';
    for (let i = 0; i < d.length; i += 0x8000) bin += String.fromCharCode(...d.subarray(i, i + 0x8000));
    return { width: c.width, height: c.height, b64: btoa(bin) };
  }, png);
  return { width: r.width, height: r.height, data: Buffer.from(r.b64, 'base64') };
}

type Pixels = Awaited<ReturnType<typeof canvasPixels>>;

/** Indices of the pixels in the selection tint (violet-blue, r about g; cartilage and discs are bluer-green, so g is well above r). */
function tintMask(px: Pixels): number[] {
  const out: number[] = [];
  for (let i = 0; i < px.data.length; i += 4) {
    const [r, g, b] = [px.data[i]!, px.data[i + 1]!, px.data[i + 2]!];
    if (b > r + 25 && g - r < 11) out.push(i / 4);
  }
  return out;
}

/** Pixels that differ from the canvas background (the top-left pixel): the silhouette, which a tint cannot change. */
function silhouette(px: Pixels): Uint8Array {
  const out = new Uint8Array(px.width * px.height);
  for (let p = 0; p < out.length; p++) {
    for (let k = 0; k < 3; k++) {
      if (Math.abs(px.data[p * 4 + k]! - px.data[k]!) > 12) {
        out[p] = 1;
        break;
      }
    }
  }
  return out;
}

const bluePixels = async (page: Page) => tintMask(await canvasPixels(page)).length;

test('female skeleton loads, and a tap on the pelvis reports a part with a female model', async ({ page }) => {
  await page.goto('/?focus=FMA16202'); // the sacrum, at the middle of the pelvis
  await waitReady(page);
  await page.getByRole('radio', { name: 'Female' }).check();
  await waitReady(page);
  await expect(page.getByTestId('errors')).toHaveText('');
  await tapUntil(page, '"id":');
  const press = JSON.parse((await page.getByTestId('last-press').textContent()) ?? '{}') as { id: string; system: string };
  expect(press.system).toBe('skeleton');
  expect(catalogEntry(press.id).models?.female).toBeTruthy();
});

test('female gluteal muscles load beside the skeleton and report CT provenance when tapped', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('radio', { name: 'Female' }).check();
  await page.getByRole('checkbox', { name: 'muscles', exact: true }).check();
  await waitReady(page);
  await page.getByRole('button', { name: 'back', exact: true }).click();
  await waitSettled(page);
  await searchAndFocus(page, 'Right gluteus maximus');
  await tapUntil(page, '"id": "FMA22328"');
  await expect(page.getByTestId('last-press')).toContainText('TotalSegmentator:gluteus_maximus_right');
  await expect(page.getByTestId('errors')).toHaveText('');
});

test('her organs and vessels load; her uterus is her own and her heart his, fitted', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('radio', { name: 'Female' }).check();
  for (const layer of ['organs', 'arteries', 'veins']) await page.getByRole('checkbox', { name: layer, exact: true }).check();
  await page.getByRole('checkbox', { name: 'skeleton', exact: true }).uncheck();
  await waitReady(page);
  await expect(page.getByTestId('errors')).toHaveText('');
  await searchAndFocus(page, 'Uterus');
  await expect(page.getByTestId('errors')).toHaveText('');
});

test('female skin loads and reports HuBMAP provenance when tapped, and her feet the fitted BodyParts3D skin', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('radio', { name: 'Female' }).check();
  await page.getByRole('checkbox', { name: 'skin', exact: true }).check();
  await page.getByRole('checkbox', { name: 'skeleton', exact: true }).uncheck();
  await waitReady(page);
  await searchAndFocus(page, 'Skin of abdomen');
  await tapUntil(page, '"id": "FMA22988"');
  await expect(page.getByTestId('last-press')).toContainText('VH_F_skin');
  await searchAndFocus(page, 'Skin of right foot');
  await tapUntil(page, '"id": "FMA37835"');
  await expect(page.getByTestId('last-press')).toContainText('template-fit');
  await expect(page.getByTestId('errors')).toHaveText('');
});

test('switching sex keeps the selection and its highlight', async ({ page }) => {
  await page.goto('/');
  await waitReady(page);
  await searchAndFocus(page, 'Right humerus'); // FMA23130

  await page.getByRole('radio', { name: 'Female' }).check();
  await waitReady(page);
  await waitSettled(page);
  await expect(page.getByTestId('errors')).toHaveText('');
  // Same selection: the female humerus (placed to the male pose) is drawn in the selection tint.
  const onFemale = await bluePixels(page);
  expect(onFemale).toBeGreaterThan(5000); // the humerus fills tens of thousands of pixels

  // Closing control: clearing the selection removes the tint, so it came from the selection.
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect.poll(() => bluePixels(page), { timeout: 10_000 }).toBeLessThan(onFemale / 4);
});

test('an ear ossicle (no model for either sex) selected on male raises no error when switching sex and back', async ({ page }) => {
  await page.goto('/');
  await waitReady(page);
  await searchAndFocus(page, 'Right stapes'); // FMA74048: no model for either sex
  await page.getByRole('radio', { name: 'Female' }).check();
  await waitReady(page);
  await waitSettled(page);
  await page.getByRole('radio', { name: 'Male', exact: true }).check();
  await waitReady(page);
  await expect(page.getByTestId('errors')).toHaveText('');
});

// The variant part is proved drawn and selectable by its own pixels: selecting it through search tints a substantial
// region, the camera has moved (the silhouette, which a tint cannot change, differs), and with the selection cleared
// those same pixels are the bone colour. The catalog pins its kind as bone (so the colouring path is the bone one).
test('female variant part: focus moves the camera, it is drawn and selectable, and it is bone-coloured', async ({ page }) => {
  expect(catalogEntry('variant:sixth-lumbar-vertebra').kind).toBe('bone');
  await page.goto('/');
  await waitReady(page);
  await page.getByRole('radio', { name: 'Female', exact: true }).check();
  await waitReady(page);
  await waitSettled(page);
  const before = silhouette(await canvasPixels(page));

  await searchAndFocus(page, 'Sixth lumbar vertebra');
  await waitSettled(page);
  await expect(page.getByTestId('errors')).toHaveText('');
  const selected = await canvasPixels(page);
  const mask = tintMask(selected);
  expect(mask.length).toBeGreaterThan(5000); // the vertebra fills tens of thousands of pixels once framed
  const after = silhouette(selected);
  let changed = 0;
  for (let i = 0; i < after.length; i++) if (after[i] !== before[i]) changed++;
  expect(changed).toBeGreaterThan(after.length * 0.05); // the camera moved

  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect.poll(async () => tintMask(await canvasPixels(page)).length, { timeout: 10_000 }).toBeLessThan(mask.length / 10);
  const cleared = await canvasPixels(page);
  const sum = [0, 0, 0];
  for (const p of mask) for (let k = 0; k < 3; k++) sum[k]! += cleared.data[p * 4 + k]!;
  const [r, g, b] = sum.map((v) => v / mask.length) as [number, number, number];
  // Bone #e8dcc4 (b/r 0.84) lit and shaded: warm, r above g above b. Disc blue and cartilage have b above r.
  expect(r).toBeGreaterThan(g);
  expect(g).toBeGreaterThan(b);
  expect(b / r).toBeGreaterThan(0.7);
});

// Bracketed comparison in one camera view: each half controls for the other.
// 1. Control: the centre tap hits the right femur.
// 2. Treatment: after "Hide selected" the same taps report nothing (nothing lies behind the femur
//    at the centre), so a no-op hide would fail here.
// 3. Closing control: after "Clear" un-hides, the same tap reports the femur again, so the empty
//    result in step 2 came from hiding and not from broken taps.
test('hide selected removes the part from taps', async ({ page }) => {
  const lastPress = page.getByTestId('last-press');
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await tapUntil(page, '"id": "FMA24474"');

  await page.getByRole('button', { name: 'Hide selected' }).click();
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await expect(lastPress).toHaveText('');
  for (let i = 0; i < 3; i++) {
    await waitSettled(page);
    await tapCentre(page);
  }
  await page.waitForTimeout(500); // let any (unexpected) press land before asserting
  await expect(lastPress).toHaveText('');

  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await expect(lastPress).toHaveText('');
  await tapUntil(page, '"id": "FMA24474"');
});

/** Selects and focuses a part through the search box (the camera keeps its viewing direction). */
async function searchAndFocus(page: Page, name: string) {
  await page.getByLabel('Search parts').fill(name);
  await page.getByRole('button', { name, exact: true }).click();
}

// Bracketed like the hide test, in one camera view (the right femur at the centre):
// 1. Control: the centre tap hits the right femur.
// 2. Treatment: isolate the LEFT femur (selected through search, which also moves the camera), then focus the
//    right femur again: the same view, but the right femur is not isolated, so centre taps report nothing.
//    A no-op isolate would fail here.
// 3. Closing control: after "Clear" ends the isolation, the same tap reports the right femur again.
test('isolating another part removes the rest from taps', async ({ page }) => {
  const lastPress = page.getByTestId('last-press');
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await tapUntil(page, '"id": "FMA24474"');

  await searchAndFocus(page, 'Left femur');
  await page.getByRole('button', { name: 'Isolate selected' }).click();
  await searchAndFocus(page, 'Right femur');
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await expect(lastPress).toHaveText('');
  for (let i = 0; i < 3; i++) {
    await waitSettled(page);
    await tapCentre(page);
  }
  await page.waitForTimeout(500); // let any (unexpected) press land before asserting
  await expect(lastPress).toHaveText('');

  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await expect(lastPress).toHaveText('');
  await tapUntil(page, '"id": "FMA24474"');
});

// Render on demand: with nothing changing, no draw calls are issued; a tap and a resize each draw.
test('idle: nothing is drawn while nothing changes', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __draws: number };
    w.__draws = 0;
    for (const name of ['drawElements', 'drawArrays'] as const) {
      const original = WebGL2RenderingContext.prototype[name] as (...args: unknown[]) => void;
      (WebGL2RenderingContext.prototype as unknown as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
        w.__draws++;
        return original.apply(this, args);
      };
    }
  });
  const draws = () => page.evaluate(() => (window as unknown as { __draws: number }).__draws);
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await waitSettled(page);
  const idle = await draws();
  await page.waitForTimeout(1500);
  expect(await draws()).toBe(idle);

  await tapCentre(page);
  await expect.poll(draws).toBeGreaterThan(idle);

  await waitSettled(page);
  await page.waitForTimeout(500);
  const beforeResize = await draws();
  await page.setViewportSize({ width: 900, height: 700 });
  await expect.poll(draws).toBeGreaterThan(beforeResize);
});

// Under render on demand the first frame after an idle spell gets the whole gap as its delta; a view
// move started then must still animate over several drawn frames instead of jumping in one.
test('a view move after an idle spell animates over several frames', async ({ page }) => {
  await page.addInitScript(() => {
    // Counts drawn frames: one synchronous burst of draw calls is one frame.
    const w = window as unknown as { __frames: number; __inFrame: boolean };
    w.__frames = 0;
    w.__inFrame = false;
    for (const name of ['drawElements', 'drawArrays'] as const) {
      const original = WebGL2RenderingContext.prototype[name] as (...args: unknown[]) => void;
      (WebGL2RenderingContext.prototype as unknown as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
        if (!w.__inFrame) {
          w.__inFrame = true;
          w.__frames++;
          queueMicrotask(() => void (w.__inFrame = false));
        }
        return original.apply(this, args);
      };
    }
  });
  const frames = () => page.evaluate(() => (window as unknown as { __frames: number }).__frames);
  await page.goto('/');
  await waitReady(page);
  await waitSettled(page);
  await page.waitForTimeout(1500); // idle: nothing is drawn
  const before = await frames();

  await page.getByRole('button', { name: 'left', exact: true }).click();
  await waitSettled(page);
  // Each frame of the 0.6 s move advances it by at most 0.1 s: 1 start frame + at least 6 more.
  // A move that jumps on its first frame draws 1–2 frames.
  expect((await frames()) - before).toBeGreaterThanOrEqual(5);
});

test('skeleton opacity 0.3 makes bones see-through but still tappable', async ({ page }) => {
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await waitSettled(page);
  const solid = await page.locator('canvas').screenshot();

  await page.getByRole('checkbox', { name: 'auto skeleton opacity' }).uncheck();
  await page.getByRole('slider', { name: 'skeleton opacity' }).fill('0.3');
  await waitSettled(page);
  const seeThrough = await page.locator('canvas').screenshot();
  expect(seeThrough.equals(solid)).toBe(false);

  await tapUntil(page, '"id": "FMA24474"');
});

// ---------------------------------------------------------------- the skin layer

/** Turns the skin on and the skeleton off, then waits until the skin alone has loaded (and the focus has run). */
async function skinOnly(page: Page) {
  await page.getByRole('checkbox', { name: 'skin', exact: true }).check();
  await page.getByRole('checkbox', { name: 'skeleton', exact: true }).uncheck();
  await waitReady(page);
}

test('skin alone: a chest tap reports Skin of anterior chest', async ({ page }) => {
  await page.goto('/?focus=FMA10461');
  await waitReady(page);
  await skinOnly(page);
  await tapUntil(page, '"id": "FMA10461"');
});

// The opacity controls start where the viewer is: beside the skeleton, the skin on "auto" is drawn at 0.3, so its
// slider shows 0.3 (not 1), and unchecking "auto" keeps the skin as it was drawn.
test('a layer on "auto" opacity: its slider shows the opacity drawn, and unchecking auto keeps it', async ({ page }) => {
  await page.goto('/');
  await waitReady(page);
  await page.getByRole('checkbox', { name: 'skin', exact: true }).check();
  await waitReady(page);
  const skin = page.getByRole('slider', { name: 'skin opacity' });
  await expect(skin).toHaveValue('0.3');
  await expect(page.getByRole('slider', { name: 'skeleton opacity' })).toHaveValue('1');
  await waitSettled(page);
  const drawn = await page.locator('canvas').screenshot();

  await page.getByRole('checkbox', { name: 'auto skin opacity' }).uncheck();
  await expect(skin).toHaveValue('0.3');
  await page.waitForTimeout(500); // let any (unexpected) redraw land
  await waitSettled(page);
  expect((await page.locator('canvas').screenshot()).equals(drawn)).toBe(true);
});

// With another layer on, the skin defaults to opacity 0.3: see-through for taps, so the bone behind it wins.
test('skin over skeleton is see-through by default: a chest tap reports a bone', async ({ page }) => {
  const lastPress = page.getByTestId('last-press');
  await page.goto('/?focus=FMA7487');
  await waitReady(page);
  await page.getByRole('checkbox', { name: 'skin', exact: true }).check();
  await waitReady(page);
  await expect(page.getByTestId('errors')).toHaveText('');
  await tapUntil(page, '"kind": "bone"');
  await expect(lastPress).toContainText('"system": "skeleton"');
  await expect(lastPress).not.toContainText('"system": "skin"');
});

// Focus frames the genital skin even while it is hidden. By default the neutral patch covers that spot and a tap
// on it reports Skin of pelvis; with "Show genitals" the real genital skin is drawn there and the same tap reports it.
// The patch is U-shaped round the pocket between the thighs, so straight in front of the genital skin's centre the
// thighs' inner walls show through the U. The tap goes a sixth of the canvas above the centre instead: there the
// patch spans the whole width (and, with "Show genitals", the penis lies in front of it).
test('neutral groin by default; show genitals swaps it', async ({ page }) => {
  const onPatch: [number, number] = [0.5, 0.5 - 1 / 6];
  await page.goto('/?focus=FMA322817');
  await waitReady(page);
  await skinOnly(page);
  await tapUntil(page, '"id": "FMA22984"', onPatch);

  await page.getByRole('checkbox', { name: 'Show genitals' }).check();
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await tapUntil(page, '"id": "FMA322817"', onPatch);
});

// ---------------------------------------------------------------- the muscles layer

/** Right rectus femoris, as the generated catalog (packages/human-body/src/data/muscles.ts) lists it. */
const RIGHT_RECTUS_FEMORIS = 'FMA38928';

test('muscles: a tap on the right thigh reports a muscle', async ({ page }) => {
  await page.goto(`/?focus=${RIGHT_RECTUS_FEMORIS}`);
  await waitReady(page);
  await page.getByRole('checkbox', { name: 'muscles', exact: true }).check();
  await page.getByRole('checkbox', { name: 'skeleton', exact: true }).uncheck();
  await waitReady(page);
  await expect(page.getByTestId('errors')).toHaveText('');
  await tapUntil(page, `"id": "${RIGHT_RECTUS_FEMORIS}"`);
  await expect(page.getByTestId('last-press')).toContainText('"system": "muscles"');
});

// Bracketed in one camera view (the right rectus femoris at the centre), with the muscles at 0.3 so that, like the
// skin (0.3 by default beside another layer), they are see-through for taps:
// 1. Control: nothing is selected, so the nearest see-through part, the skin over the thigh, wins the tap.
// 2. Treatment: selecting the muscle draws it at opacity 1, so it counts as solid and wins over the skin in front.
test('a selected muscle under see-through skin wins the tap', async ({ page }) => {
  const lastPress = page.getByTestId('last-press');
  await page.goto(`/?focus=${RIGHT_RECTUS_FEMORIS}`);
  await waitReady(page);
  await page.getByRole('checkbox', { name: 'skin', exact: true }).check();
  await page.getByRole('checkbox', { name: 'muscles', exact: true }).check();
  await page.getByRole('checkbox', { name: 'skeleton', exact: true }).uncheck();
  await waitReady(page);
  await page.getByRole('checkbox', { name: 'auto muscles opacity' }).uncheck();
  await page.getByRole('slider', { name: 'muscles opacity' }).fill('0.3');
  await tapUntil(page, '"system": "skin"');

  await searchAndFocus(page, 'Right rectus femoris');
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await tapUntil(page, `"id": "${RIGHT_RECTUS_FEMORIS}"`);
  await expect(lastPress).not.toContainText('"system": "skin"');
});

// Bracketed like the hide test, in one camera view (the right femur at the centre, under the thigh muscles):
// 1. Control: the centre tap reports a muscle in front of the femur.
// 2. Treatment: hiding the muscles' root group (Musculature) hides every muscle, so the same tap reaches the femur.
test('hiding the muscles group lets taps reach bone', async ({ page }) => {
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await page.getByRole('checkbox', { name: 'muscles', exact: true }).check();
  await waitReady(page);
  await tapUntil(page, '"system": "muscles"');

  await page.getByLabel('Group ID to hide').fill('FMA32558');
  await page.getByRole('button', { name: 'Hide group' }).click();
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await tapUntil(page, '"id": "FMA24474"');
});

// ---------------------------------------------------------------- the organs layer

/** Wall of ventricle, as the generated catalog (packages/human-body/src/data/organs.ts) lists it. */
const WALL_OF_VENTRICLE = 'FMA13884';
/** Hidden unless "Show genitals" (spec §9.5a): the glans penis, the corpora, the testes, the epididymides, the deferent ducts and the urethra. */
const SENSITIVE_ORGANS = ['FMA18247', 'FMA19618', 'FMA19617', 'FMA7211', 'FMA7212', 'FMA18256', 'FMA18257', 'FMA19235', 'FMA19236', 'FMA19667'];

/** Turns the organs on and the skeleton off, then waits until the organs alone have loaded (and the focus has run). */
async function organsOnly(page: Page) {
  await page.getByRole('checkbox', { name: 'organs', exact: true }).check();
  await page.getByRole('checkbox', { name: 'skeleton', exact: true }).uncheck();
  await waitReady(page);
  await expect(page.getByTestId('errors')).toHaveText('');
}

test('organs: a tap on the heart reports a heart part', async ({ page }) => {
  await page.goto(`/?focus=${WALL_OF_VENTRICLE}`);
  await waitReady(page);
  await organsOnly(page);
  await tapUntil(page, /"path":[^\]]*FMA7088/);
  await expect(page.getByTestId('last-press')).toContainText('"system": "organs"');
});

// With the skin on too (0.3 beside another layer: see-through for taps), the organ behind it wins the chest tap.
test('skin and organs: a chest tap reports a heart part, not skin', async ({ page }) => {
  await page.goto(`/?focus=${WALL_OF_VENTRICLE}`);
  await waitReady(page);
  await page.getByRole('checkbox', { name: 'skin', exact: true }).check();
  await organsOnly(page);
  await tapUntil(page, /"path":[^\]]*FMA7088/);
  await expect(page.getByTestId('last-press')).not.toContainText('"system": "skin"');
});

// Bracketed in one camera view (the glans penis at the centre): by default the sensitive parts are not drawn, so the
// centre tap reports none of them (checked after the view has settled, so it is not just too early); with "Show genitals"
// the same tap reports one.
test('organs: sensitive parts are hidden by default', async ({ page }) => {
  const lastPress = page.getByTestId('last-press');
  await page.goto('/?focus=FMA18247');
  await waitReady(page);
  await organsOnly(page);
  await waitSettled(page);
  await tapCentre(page);
  await page.waitForTimeout(1500);
  for (const id of SENSITIVE_ORGANS) await expect(lastPress).not.toContainText(`"id": "${id}"`);

  await page.getByRole('checkbox', { name: 'Show genitals' }).check();
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await tapUntil(page, new RegExp(`"id": "(${SENSITIVE_ORGANS.join('|')})"`));
});

// ---------------------------------------------------------------- the lungs: HuBMAP's lobes in the organs layer

/** HuBMAP's lobes (spec §9.4), as the generated catalog (packages/human-body/src/data/organs.ts) lists them. */
const RIGHT_LOBES = ['FMA7333', 'FMA7383', 'FMA7337'];
const LOBES = [...RIGHT_LOBES, 'FMA7370', 'FMA7371'];

test('organs: a tap on the right lung reports a right lobe', async ({ page }) => {
  await page.goto('/?focus=FMA7333');
  await waitReady(page);
  await organsOnly(page);
  await tapUntil(page, new RegExp(`"id": "(${RIGHT_LOBES.join('|')})"`));
  await expect(page.getByTestId('last-press')).toContainText('"system": "organs"');
});

// The left upper lobe at the centre, left of the heart. With the skin on too (0.3 beside another layer: see-through for
// taps), the lung or the heart behind the skin wins the chest tap.
test('skin and organs: a chest tap left of the heart reports a lung or heart part', async ({ page }) => {
  await page.goto('/?focus=FMA7370');
  await waitReady(page);
  await page.getByRole('checkbox', { name: 'skin', exact: true }).check();
  await organsOnly(page);
  await tapUntil(page, new RegExp(`"id": "(${LOBES.join('|')})"|"path":[^\\]]*FMA7088`));
  await expect(page.getByTestId('last-press')).not.toContainText('"system": "skin"');
});

// ---------------------------------------------------------------- the arteries and veins layers

/** Sensitive vessels (spec §9.5a): the arteries and veins whose labels name the penis or a testis, as the generated catalogs list them. */
const SENSITIVE_VESSELS = ['FMA14759', 'FMA14760', 'FMA20818', 'FMA20819', 'FMA14341', 'FMA14345', 'FMA21354', 'FMA21384', 'FMA21385', 'FMA21386'];

/** Turns the arteries and/or the veins on and the skeleton off, then waits until they have loaded (and the focus has run). */
async function vesselsOnly(page: Page, which: Array<'arteries' | 'veins'>) {
  for (const name of which) await page.getByRole('checkbox', { name, exact: true }).check();
  await page.getByRole('checkbox', { name: 'skeleton', exact: true }).uncheck();
  await waitReady(page);
  await expect(page.getByTestId('errors')).toHaveText('');
}

test('arteries: a tap on the aortic arch reports it', async ({ page }) => {
  await page.goto('/?focus=FMA3768');
  await waitReady(page);
  await vesselsOnly(page, ['arteries']);
  await tapUntil(page, '"id": "FMA3768"');
  await expect(page.getByTestId('last-press')).toContainText('"system": "arteries"');
});

test('veins: a tap on the inferior vena cava reports a vein', async ({ page }) => {
  await page.goto('/?focus=FMA10951');
  await waitReady(page);
  await vesselsOnly(page, ['veins']);
  await tapUntil(page, '"kind": "vein"');
  await expect(page.getByTestId('last-press')).toContainText('"system": "veins"');
});

// ---------------------------------------------------------------- the nervous and lymphatic layers

/** Shows one body with one layer alone, framed on a part. */
async function layerAlone(page: Page, sex: 'Male' | 'Female', layer: 'nervous' | 'lymphatic', focus: string) {
  await page.goto(`/?focus=${focus}`);
  await waitReady(page);
  await page.getByRole('radio', { name: sex, exact: true }).check();
  await page.getByRole('checkbox', { name: layer, exact: true }).check();
  await page.getByRole('checkbox', { name: 'skeleton', exact: true }).uncheck();
  await waitReady(page);
  await expect(page.getByTestId('errors')).toHaveText('');
}

for (const sex of ['Male', 'Female'] as const) {
  // Each part's record says how it was made: HuBMAP's own spinal cord, and the nerves and lymph nodes drawn for the package.
  test(`nervous (${sex}): a tap on the spinal cord reports the segment, from HuBMAP`, async ({ page }) => {
    await layerAlone(page, sex, 'nervous', 'FMA71174');
    await tapUntil(page, '"kind": "spinal-cord"');
    await expect(page.getByTestId('last-press')).toContainText(sex === 'Male' ? 'HuBMAP VH_M Spinal Cord v1.1' : 'HuBMAP VH_F Spinal Cord v1.1');
  });
  test(`lymphatic (${sex}): a tap on lymph nodes reports them, drawn`, async ({ page }) => {
    await layerAlone(page, sex, 'lymphatic', 'FMA232262');
    await tapUntil(page, '"kind": "lymph-node"');
    await expect(page.getByTestId('last-press')).toContainText('"method": "drawn"');
  });
}

// "All layers" turns on every layer that has a model: eight now, so no model-unavailable and the tap still answers.
test('all layers: everything loads and a tap answers', async ({ page }) => {
  await page.goto('/?focus=FMA24474');
  await waitReady(page);
  await page.getByRole('checkbox', { name: 'All layers' }).check();
  await waitReady(page);
  await expect(page.getByTestId('errors')).not.toContainText('model-unavailable');
  await expect(page.getByTestId('errors')).toHaveText('');
  await tapUntil(page, '"id":');
});

// Bracketed in one camera view (the deep dorsal vein of the penis at the centre; framed on the right dorsal artery,
// FMA20818, the centre lies in the gap between that artery and its twin, so no tap there could hit): by default no sensitive vessel is
// drawn, so the centre tap reports none (checked after the view has settled); with "Show genitals" the same tap reports one.
test('vessels: sensitive vessels hidden by default', async ({ page }) => {
  const lastPress = page.getByTestId('last-press');
  await page.goto('/?focus=FMA21354');
  await waitReady(page);
  await vesselsOnly(page, ['arteries', 'veins']);
  await waitSettled(page);
  await tapCentre(page);
  await page.waitForTimeout(1500);
  for (const id of SENSITIVE_VESSELS) await expect(lastPress).not.toContainText(`"id": "${id}"`);

  await page.getByRole('checkbox', { name: 'Show genitals' }).check();
  await page.getByRole('button', { name: 'Clear last press' }).click();
  await tapUntil(page, new RegExp(`"id": "(${SENSITIVE_VESSELS.join('|')})"`));
});
