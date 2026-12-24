import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request, page }) => {
  await request.post('http://127.0.0.1:4199/__fixture/reset');
  await page.goto('/');
  await expect(page.locator('#task-total')).toHaveText(/^5 tasks/);
});

test('custom columns retain order and task assignments through reordering, deletion and undo', async ({
  page,
}) => {
  const dialog = page.locator('.column-dialog');
  const display = page.locator('#display-settings summary');
  const names = page.locator('#board .column-name');
  const custom = page.locator('.lane[id^="lane-custom-"]');
  const grip = custom.locator('.column-drag-handle');
  const title = dialog.locator('input[placeholder="e.g. Ready for QA"]');
  const submit = dialog.locator('[type=submit]');
  await display.click();
  await page.locator('#expand-columns').click();
  await page.locator('#add-column').click();
  await title.fill(' on  HOLD ');
  await expect(submit).toBeDisabled();
  await title.fill('In review');
  await dialog.locator('select').selectOption('open');
  await dialog.getByRole('radio', { name: 'Amber' }).check();
  await page.evaluate(() => {
    Object.defineProperty(crypto, 'randomUUID', { value: undefined });
  });
  await submit.click();
  await expect(names).toHaveText([
    'Todo',
    'Open',
    'In review',
    'On Hold',
    'Resolved',
  ]);
  await custom.getByText('Move tasks here').click();
  await dialog.locator('input[type=checkbox]').first().check();
  await dialog.locator('input[type=checkbox]').nth(1).check();
  await submit.click();
  await expect(custom.locator('.task-card')).toHaveCount(2);
  await grip.dragTo(page.locator('#lane-later .lane-header'));
  await expect(names).toHaveText([
    'Todo',
    'Open',
    'On Hold',
    'In review',
    'Resolved',
  ]);
  await page.reload();
  await expect(custom.locator('.task-card')).toHaveCount(2);
  await grip.press('Space');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(names).toHaveText([
    'Todo',
    'Open',
    'In review',
    'On Hold',
    'Resolved',
  ]);
  await custom.locator('.column-menu').click();
  await page.getByText('Edit column', { exact: true }).click();
  await title.fill('QA');
  await submit.click();
  await expect(custom.locator('.column-name')).toHaveText('QA');
  const search = page.getByRole('searchbox', { name: 'Search tasks' });
  await search.click();
  await search.fill('local setup');
  await expect(custom.locator('.task-card')).toHaveCount(0);
  await custom.locator('.column-menu').click();
  await page.getByText('Delete column', { exact: true }).click();
  await dialog.locator('select').selectOption('later');
  await submit.click();
  await expect(custom).toHaveCount(0);
  // Click to regain focus after the dialog closes and the board reflows.
  await search.click();
  await search.clear();
  await expect(search).toHaveValue('');
  await expect(page.locator('#lane-later .task-card')).toHaveCount(3);
  await page.locator('#toast-action').click();
  await expect(custom.locator('.task-card')).toHaveCount(2);
});

test('insert to the right, move by card grip and return from List', async ({
  page,
}) => {
  await page.locator('#lane-open .column-drag-handle').click();
  await page.getByText('Add column to the right').click();
  const dialog = page.locator('.column-dialog');
  await expect(dialog.locator('select')).toHaveValue('open');
  await dialog.locator('input[required]').fill('Ready for QA');
  await dialog.locator('button[type=submit]').click();
  const custom = page.locator('.lane[id^="lane-custom-"]');
  await expect(custom).toBeVisible();
  await page.locator('#lane-open .card-drag-handle').first().click();
  await page.locator('.task-column-menu').getByText('Ready for QA').click();
  await expect(custom.locator('.task-card')).toHaveCount(1);
  await page.locator('#list-view-button').click();
  const columnId = (await custom.getAttribute('id'))!.slice(5);
  await page
    .locator('#list-view select.task-column-select')
    .filter({ has: page.locator('option[value="' + columnId + '"]:checked') })
    .selectOption('open');
  await page.locator('#board-view-button').click();
  await expect(custom.locator('.task-card')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#display-settings summary').click();
  await page.locator('#add-column').click();
  await expect(dialog).toBeInViewport();
});

test('task move buttons switch from direct moves to column choices on cards and in details', async ({
  page,
}) => {
  const first = page.locator('#lane-open .task-card').first();
  const menu = page.locator('.task-column-menu');
  await expect(first.locator('[data-later]')).toHaveAttribute(
    'title',
    'Move to On Hold',
  );
  await page.locator('#lane-open .column-drag-handle').click();
  await page.getByText('Add column to the right').click();
  await page.locator('.column-dialog input[required]').fill('In review');
  await page.locator('.column-dialog button[type=submit]').click();
  const custom = page.locator('.lane[id^="lane-custom-"]');
  await first.locator('.task-move-trigger').click();
  await expect(menu.locator('button')).toHaveText([
    'Open',
    'In review',
    'On Hold',
    'Resolved',
    'Add column',
  ]);
  await expect(menu.locator('[aria-current=true]')).toBeDisabled();
  await menu.getByText('In review').click();
  await expect(custom.locator('.task-card')).toHaveCount(1);
  await custom.locator('.open-details-button').click();
  const detail = page.locator('#detail-dialog');
  await detail.locator('#detail-later').click();
  await expect(menu.locator('[aria-current=true]')).toHaveText('In review');
  await expect(menu.locator('[aria-current=true]')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(detail).toBeVisible();
  await detail.locator('#detail-later').click();
  await menu.getByText('On Hold').click();
  await expect(detail.locator('.task-column-select option:checked')).toHaveText(
    'On Hold',
  );
  await page.keyboard.press('Escape');
  await custom.locator('.column-menu').click();
  await page.getByText('Delete column', { exact: true }).click();
  await page.locator('.column-dialog button[type=submit]').click();
  await expect(first.locator('[data-later]')).toHaveAttribute(
    'title',
    'Move to On Hold',
  );
});

test('Display opens Add column when clicking the button leaves focus unset', async ({
  page,
}) => {
  const summary = page.locator('#display-settings summary');
  await summary.click();
  await summary.focus();
  const add = page.locator('#add-column');
  await add.evaluate((button) => {
    // Simulate a macOS webview where clicking a button blurs the summary
    // without focusing the button.
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      (document.activeElement as HTMLElement).blur();
    });
  });
  await add.click();
  const dialog = page.locator('.column-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[required]').fill('Ready for QA');
  await page.keyboard.press('Escape');
  await summary.click();
  await page.getByRole('searchbox', { name: 'Search tasks' }).focus();
  await expect(add).toBeHidden();
});

test('expanded columns fit project cards after text reflows', async ({
  page,
}) => {
  const lane = page.locator('#lane-resolved');
  await lane.locator('.column-toggle').click();
  const content = lane.locator('.project-content');
  await expect(content).toBeVisible();
  await lane.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations().map((animation) => animation.finished),
    );
  });

  const trailingSpace = await content.evaluate((element) => {
    const card = element.querySelector('.task-card:last-child')!;
    return (
      element.getBoundingClientRect().bottom -
      card.getBoundingClientRect().bottom -
      parseFloat(getComputedStyle(card).marginBottom)
    );
  });
  expect(Math.abs(trailingSpace)).toBeLessThan(1);
});

test('flies a resolved card to the folded rail and respects reduced motion', async ({
  page,
}) => {
  const lane = page.locator('#lane-resolved');
  const toggle = lane.locator('.column-toggle');
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (
        this.classList.contains('card-motion-ghost') ||
        animation.id === 'board-layout'
      ) {
        animation.pause();
        animation.currentTime = 80;
      }
      return animation;
    };
  });
  await toggle.click();
  const layout = await lane.evaluate((el) =>
    el.getAnimations().map((a) => a.id),
  );
  expect(layout).toContain('board-layout');
  await toggle.evaluate((el) => (el as HTMLElement).click());
  await page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.id === 'board-layout')
      .forEach((a) => a.finish()),
  );
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page
    .locator('#lane-open [aria-label^="Mark as resolved: Review"]')
    .click();
  const ghost = page.locator('.card-motion-ghost');
  await expect(ghost).toBeVisible();
  expect(
    await ghost.evaluate((el) => el.getBoundingClientRect().left),
  ).toBeGreaterThan(
    await page
      .locator('#lane-open')
      .evaluate((el) => el.getBoundingClientRect().left),
  );
  await expect(ghost).toHaveCount(0);
  await expect(lane.locator('.lane-count')).toHaveText('2');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await toggle.click();
  expect(await lane.evaluate((el) => el.getAnimations().length)).toBe(0);
});
