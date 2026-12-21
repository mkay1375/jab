import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:4199/__fixture';
const manager = (page: Page) =>
  page.getByRole('dialog', { name: 'Manage tags', exact: true });
test.beforeEach(async ({ request }) => {
  await request.post(fixture + '/reset');
});

test('create an unused tag from Filters, retry a failed save and delete the last tag', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const dialog = manager(page);
  await page.locator('#status-trigger').click();
  await page
    .locator('#status-panel')
    .getByRole('button', { name: 'Manage tags' })
    .click();
  await expect(dialog.getByText('No tags yet')).toBeVisible();
  await dialog.getByRole('button', { name: 'New tag', exact: true }).click();
  const field = dialog.getByLabel('New tag name');
  const create = dialog.getByRole('button', {
    name: 'Create tag',
    exact: true,
  });
  await field.fill('UNTAGGED');
  await expect(create).toBeDisabled();
  await field.fill('Release');
  await request.post(fixture + '/fail', {
    data: { path: '/api/tag', error: 'Could not write tags.' },
  });
  await create.click();
  await expect(dialog.getByText('Could not write tags.')).toBeVisible();
  await expect(field).toHaveValue('Release');
  await create.click();
  await expect(
    dialog.getByRole('button', { name: 'Release', exact: true }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: /^Unused/ }).click();
  await dialog.getByRole('button', { name: 'Release', exact: true }).click();
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete tag', exact: true }).click();
  await page.reload();
  await page.locator('.manage-nav').click();
  await expect(dialog.getByText('No tags yet')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close tag manager' }).click();
  await expect(page.locator('#task-total')).toHaveText('5 tasks');
});

test('manage task assignments in bulk from the sidebar and reopen from a task picker', async ({
  page,
}) => {
  await page.goto('/');
  const dialog = manager(page);
  await page.locator('.manage-nav').click();
  await dialog.getByRole('button', { name: 'New tag', exact: true }).click();
  await dialog.getByLabel('New tag name').fill('Review');
  const running = dialog.getByRole('checkbox', {
    name: 'Improve keyboard navigation',
  });
  await running.check();
  await dialog
    .getByRole('checkbox', { name: 'Review the settings flow' })
    .check();
  await dialog.getByRole('button', { name: 'Create tag', exact: true }).click();
  await expect(dialog.locator('.tm-used li')).toHaveCount(2);
  await dialog.getByLabel('Tag name', { exact: true }).fill('Design');
  await dialog.getByRole('radio', { name: 'Violet' }).check();
  await dialog.getByRole('button', { name: 'Edit tasks' }).click();
  await running.uncheck();
  await dialog.getByLabel('Find tasks').fill('list view');
  await dialog
    .getByRole('checkbox', { name: 'Add a compact list view' })
    .check();
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await dialog.getByRole('button', { name: 'View on board' }).click();
  await expect(page.locator('#task-total')).toHaveText('2 tasks');
  await expect(
    page.locator('#board .tag-pill[data-color="Violet"]'),
  ).toHaveText(['Design', 'Design']);
  await expect(
    page.locator('#board [data-highlight-key="chat:demo-running"]'),
  ).toHaveCount(0);
  await page.locator('#board .tag-trigger').first().click();
  await page
    .locator('.tag-picker')
    .getByRole('button', { name: 'Manage tags' })
    .click();
  await expect(
    dialog.getByRole('button', { name: 'Design', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.tag-picker')).toHaveCount(0);
});

test('merge overlapping tags on mobile and keep the active filter on the destination', async ({
  page,
  request,
}) => {
  await request.post(fixture + '/update', {
    data: {
      board: {
        tags: [
          { id: 'one', name: 'Frontend', color: 'Blue' },
          { id: 'two', name: 'UI', color: 'Red' },
        ],
      },
      task: { id: 'demo-running', tagIds: ['one', 'two'] },
    },
  });
  await request.post(fixture + '/update', {
    data: { task: { id: 'demo-waiting', tagIds: ['one'] } },
  });
  await request.post(fixture + '/update', {
    data: { task: { id: 'demo-complete', tagIds: ['two'] } },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page
    .locator('#board [data-highlight-key="chat:demo-running"]')
    .getByRole('button', { name: 'Filter by Frontend' })
    .click();
  await expect(page.locator('#task-total')).toHaveText('2 tasks');
  await page.locator('#status-trigger').click();
  await page
    .locator('#status-panel')
    .getByRole('button', { name: 'Manage tags' })
    .click();
  const dialog = manager(page);
  await dialog.getByLabel('Search tags').fill('front');
  await dialog.getByRole('button', { name: 'Frontend', exact: true }).click();
  await dialog.getByLabel('Tag name', { exact: true }).fill(' ui ');
  await expect(
    dialog.getByRole('button', { name: 'Save changes' }),
  ).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Merge tags', exact: true });
  await confirm.getByRole('button', { name: 'Merge into UI' }).click();
  await expect(confirm.getByRole('status')).toContainText('3 tasks');
  await confirm
    .getByRole('button', { name: 'Merge tags', exact: true })
    .click();
  await expect(dialog.getByLabel('Tag name', { exact: true })).toHaveValue(
    'UI',
  );
  await dialog.getByRole('button', { name: 'Back to tags' }).click();
  await expect(
    dialog.getByRole('button', { name: 'Frontend', exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close tag manager' }).click();
  await expect(page.locator('.remove-tag')).toHaveText('UI');
  await expect(page.locator('#task-total')).toHaveText('3 tasks');
  await page.reload();
  await expect(page.locator('#board .tag-pill')).toHaveText(['UI', 'UI', 'UI']);
});
