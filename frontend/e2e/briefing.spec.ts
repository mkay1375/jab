import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:4199/__fixture/';

test('daily briefing is opt-in and keeps the previous report on failure', async ({
  page,
  request,
}) => {
  await request.post(fixture + 'reset');
  await page.setViewportSize({ width: 1360, height: 940 });
  await page.goto('/');
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Daily briefing').click();
  await expect(button('New briefing')).toHaveCount(0);
  await button('Briefing settings').click();
  await page
    .locator('[name=briefingInstance][value=demo]')
    .check({ force: true });
  await page.locator('#briefing-model').selectOption('demo-large');
  await page.locator('#briefing-reasoning').selectOption('high');
  await button('Save settings').click();
  await button('New briefing').click();
  await expect(page.getByLabel('Time range')).toHaveValue('since');
  await expect(page.locator('.briefing dialog')).toContainText(
    'first briefing',
  );
  await button('Generate').click();
  await expect(page.locator('.brief-step')).toHaveCount(2);
  await expect(page.locator('.briefing footer')).toContainText(
    'demo-large · high',
  );
  await expect(page.locator('.briefing')).not.toContainText('Prompt');
  await page.locator('.brief-step').first().click();
  await expect(page.getByRole('dialog', { name: 'Evidence' })).toContainText(
    'Waiting for input',
  );
  await page.keyboard.press('Escape');
  await request.post(fixture + 'fail', {
    data: { path: '/api/briefing/generate', error: 'Codex unavailable' },
  });
  await button('Regenerate briefing').click();
  await button('Regenerate').click();
  await expect(page.locator('.brief-warning')).toContainText(
    'Codex unavailable',
  );
  await expect(page.locator('.brief-step')).toHaveCount(2);
  await page.reload();
  await button('Daily briefing').click();
  await expect(page.locator('.brief-step')).toHaveCount(2);
  await button('Task board').click();
  await expect(page.locator('#task-total')).toBeVisible();
});

test('daily briefing groups, date ranges and same-day history', async ({
  page,
  request,
}) => {
  await request.post(fixture + 'reset');
  await request.post(fixture + 'update', {
    data: {
      board: {
        briefing: {
          instanceId: 'demo',
          notes: false,
          chats: false,
          other: false,
          model: 'demo-small',
          reasoning: 'low',
        },
      },
    },
  });
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text;
        },
      },
    }),
  );
  await page.goto('/');
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Daily briefing').click();
  await button('New briefing').click();
  await button('Generate').click();
  await expect(page.locator('.briefing footer')).toContainText(
    'demo-small · low',
  );
  await expect(page.locator('.brief-step').nth(1)).toContainText('Since');
  const workspace = page
    .locator('.brief-group')
    .filter({ hasText: 'Workspace Desktop' })
    .first();
  await workspace.locator('summary').first().click();
  await expect(workspace.locator('.brief-detail p')).toContainText(
    'Workspace Web · Workspace Desktop',
  );
  await expect(workspace.getByText('Review the settings flow')).toBeVisible();
  await expect(
    workspace.getByText('Add a compact list view'),
  ).not.toBeVisible();
  await button('Copy briefing').click();
  await expect(page.getByText('Briefing copied.')).toBeInViewport({ ratio: 1 });
  const copy = await page.locator('body').getAttribute('data-copied');
  expect(copy).toContain('Workspace —');
  expect(copy).not.toContain('Explore saved project filters');
  await button('Grouped by Codex').click();
  await page.getByLabel('Workspace Desktop', { exact: true }).fill('Desktop');
  await button('Apply groups').click();
  await expect(
    page.locator('.brief-group-title').filter({ hasText: 'Desktop' }),
  ).toBeVisible();
  await button('New briefing').click();
  const period = page.getByLabel('Time range');
  await expect(period).toHaveValue('since');
  await period.selectOption('custom');
  await page.getByLabel('Start date').fill('2025-03-10');
  await page.getByLabel('End date').fill('2025-03-09');
  await expect(button('Generate')).toBeDisabled();
  await page.getByLabel('End date').fill('2025-03-11');
  await expect(page.locator('.brief-window')).toContainText('won’t change');
  await button('Change').click();
  await page.locator('#briefing-model').selectOption('demo-large');
  await page.locator('#briefing-reasoning').selectOption('');
  await button('Save settings').click();
  await expect(page.locator('.brief-config')).toContainText(
    'demo-large · Auto',
  );
  await expect(page.getByLabel('Start date')).toHaveValue('2025-03-10');
  await page
    .getByRole('switch', { name: /Include earlier requests/ })
    .uncheck();
  await button('Generate').click();
  await expect(page.locator('.brief-step')).toHaveCount(1);
  await button('Regenerate briefing').click();
  await expect(page.locator('.briefing dialog')).toContainText(
    'same time range',
  );
  await button('Regenerate').click();
  await button('Briefing history').click();
  await expect(page.locator('.briefing dialog .brief-row')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await button('Previous briefing').click();
  await expect(page.locator('.brief-step')).toHaveCount(2);
  await button('Next briefing').click();
  await expect(page.locator('.brief-step')).toHaveCount(1);
  const { calls } = await (await request.get(fixture + 'state')).json();
  const generations = calls.filter(
    (c: { path: string }) => c.path === '/api/briefing/generate',
  );
  expect(generations[0].data).toEqual({
    project: '',
    range: 'since',
    earlier: true,
  });
  expect(generations[1].data).toEqual({
    project: '',
    range: 'custom',
    from: '2025-03-10',
    to: '2025-03-11',
    earlier: false,
  });
  expect(generations[2].data.regenerate).toEqual(expect.any(Number));
});
