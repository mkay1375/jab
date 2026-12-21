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
  await submit.click();
  await expect(names).toHaveText(['Open', 'In review', 'On Hold', 'Resolved']);
  await custom.getByText('Move tasks here').click();
  await dialog.locator('input[type=checkbox]').first().check();
  await dialog.locator('input[type=checkbox]').nth(1).check();
  await submit.click();
  await expect(custom.locator('.task-card')).toHaveCount(2);
  await grip.dragTo(page.locator('#lane-later .lane-header'));
  await expect(names).toHaveText(['Open', 'On Hold', 'In review', 'Resolved']);
  await page.reload();
  await expect(custom.locator('.task-card')).toHaveCount(2);
  await grip.press('Space');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(names).toHaveText(['Open', 'In review', 'On Hold', 'Resolved']);
  await custom.locator('.column-menu').click();
  await page.getByText('Edit column', { exact: true }).click();
  await title.fill('QA');
  await submit.click();
  await expect(custom.locator('.column-name')).toHaveText('QA');
  await page.locator('#search').fill('local setup');
  await custom.locator('.column-menu').click();
  await page.getByText('Delete column', { exact: true }).click();
  await dialog.locator('select').selectOption('later');
  await submit.click();
  await expect(custom).toHaveCount(0);
  await page.locator('#search').clear();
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
