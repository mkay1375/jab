import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:4199/__fixture/reset');
});

test('task tags survive reload, filter both views and keep the toolbar order', async ({
  page,
}) => {
  await page.goto('/');
  const toolbar = page.locator('.compact-toolbar');
  const filters = toolbar.locator('#status-trigger');
  const card = page.locator('#board [data-highlight-key="chat:demo-running"]');
  const picker = page.locator('.tag-picker:visible');
  const done = picker.getByRole('button', { name: 'Done', exact: true });
  const total = page.locator('#task-total');
  await expect(card).toBeVisible();
  const positions = await toolbar
    .locator(':scope > *')
    .evaluateAll((nodes) =>
      nodes.map((node) => [node.className, node.getBoundingClientRect().left]),
    );
  expect(positions.map(([name]) => name)).toEqual([
    'search',
    'status-filter',
    'display-settings',
  ]);
  expect(positions[0][1]).toBeLessThan(positions[1][1]);
  expect(positions[1][1]).toBeLessThan(positions[2][1]);
  const trigger = card.getByRole('button', { name: /^Add tag for / });
  await expect(trigger).toHaveText('');
  await trigger.click();
  for (const name of ['Frontend', 'Bug']) {
    await picker.getByRole('button', { name: 'New tag' }).click();
    await picker.locator('#tag-name').fill(name);
    await picker.getByRole('button', { name: 'Create & add' }).click();
    await expect(picker.getByRole('checkbox', { name })).toBeChecked();
  }
  await done.click();
  await page.reload();
  await expect(card.locator('.tag-link')).toHaveCount(2);
  const second = page.locator(
    '#board [data-highlight-key="chat:demo-waiting"]',
  );
  await second.locator('.tag-trigger').click();
  await picker.getByRole('checkbox', { name: 'Bug' }).click();
  await expect(picker.getByRole('checkbox', { name: 'Bug' })).toBeChecked();
  await done.click();
  await card.locator('.tag-link').filter({ hasText: 'Frontend' }).click();
  await expect(total).toHaveText('1 task');
  await filters.click();
  await page
    .locator('.filter-tags')
    .getByRole('checkbox', { name: 'Bug' })
    .check();
  await expect(total).toHaveText('2 tasks');
  await page.locator('#status-panel .tag-match').selectOption('all');
  await expect(total).toHaveText('1 task');
  await page.locator('#done-status').click();
  await page.locator('#list-view-button').click();
  await expect(page.locator('.list-entry')).toHaveCount(1);
  await page.locator('.list-entry .tag-trigger').click();
  await picker.getByRole('checkbox', { name: 'Bug' }).click();
  await expect(picker.getByRole('checkbox', { name: 'Bug' })).not.toBeChecked();
  await expect(picker).toBeVisible();
  await done.click();
  await expect(page.locator('#status-no-results')).toBeVisible();
  await page.locator('#clear-task-filters').click();
  await expect(total).toHaveText('5 tasks');
  await page.locator('#search').fill('frontend');
  await expect(total).toHaveText('1 task');
});

test('manage a shared tag from details and filter untagged tasks', async ({
  page,
  request,
}) => {
  await request.post('http://127.0.0.1:4199/__fixture/update', {
    data: {
      board: { tags: [{ id: 'one', name: 'Design', color: 'Violet' }] },
      task: { id: 'demo-running', tagIds: ['one'] },
    },
  });
  await page.goto('/');
  const card = page.locator('#board [data-highlight-key="chat:demo-running"]');
  await card.locator('.open-details-button').click();
  const details = page.locator('#detail-dialog');
  await details.locator('.tag-trigger').click();
  const picker = details.locator('.tag-picker');
  await picker.getByLabel('Edit Design tag').click();
  await picker.locator('#tag-name').fill('Review');
  await picker.getByRole('radio', { name: 'Blue' }).check();
  await picker.getByRole('button', { name: 'Save' }).click();
  await expect(picker.getByRole('checkbox', { name: 'Review' })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await details.locator('.tag-link').click();
  await expect(page.locator('#task-total')).toHaveText('1 task');
  await page.locator('#status-trigger').click();
  await page
    .locator('.filter-tags')
    .getByRole('checkbox', { name: 'Untagged' })
    .check();
  await expect(page.locator('#task-total')).toHaveText('4 tasks');
  await page.locator('#done-status').click();
  await page.locator('#reset-statuses').click();
  await card.locator('.tag-trigger').click();
  await card.getByLabel('Edit Review tag').click();
  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await card.getByRole('button', { name: 'Delete tag' }).click();
  await expect(card.locator('.tag-link')).toHaveCount(0);
});

test('keeps edits intact and reveals the matching lane on a narrow board', async ({
  page,
  request,
}) => {
  await request.post('http://127.0.0.1:4199/__fixture/update', {
    data: {
      board: {
        columnLayout: { collapsedColumns: [], revision: 2 },
        tags: [{ id: 'one', name: 'Docs', color: 'Amber' }],
      },
      task: { id: 'demo-resolved', tagIds: ['one'] },
    },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const card = page.locator('#board [data-highlight-key="chat:demo-running"]');
  await card.locator('[data-note]').click();
  const editor = card.locator('textarea');
  await editor.fill('Unfinished note');
  await card.locator('.tag-trigger').click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('Unfinished note');
  await editor.press('Escape');
  await page.locator('#status-trigger').click();
  await page
    .locator('.filter-tags')
    .getByRole('checkbox', { name: 'Docs' })
    .check();
  await page.locator('#done-status').click();
  await expect(page.locator('#lane-resolved .task-card')).toBeInViewport({
    ratio: 0.9,
  });
});
