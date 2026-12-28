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
  await expect(page.locator('#briefing-context')).not.toBeChecked();
  await page.locator('#briefing-context').check();
  await page.locator('#briefing-model').selectOption('demo-large');
  await page.locator('#briefing-reasoning').selectOption('high');
  await button('Save settings').click();
  await button('New briefing').click();
  await expect(page.getByLabel('Time range')).toHaveValue('yesterdayToNow');
  await expect(page.locator('.briefing dialog')).toContainText(
    'open and resolved chat excerpts',
  );
  await button('Generate').click();
  await expect(page.locator('.story-card:visible')).toHaveCount(3);
  await expect(page.locator('.briefing footer')).toContainText(
    'demo-large · high',
  );
  await expect(page.locator('.briefing')).not.toContainText('Prompt');
  await expect(page.locator('.brief-summary,.brief-next')).toHaveCount(0);
  const workspace = page.getByRole('article', {
    name: 'Workspace',
    exact: true,
  });
  await expect(workspace.locator('section h3')).toHaveText([
    'انجام‌شده',
    'در حال انجام',
    'گام پیشنهادی',
  ]);
  const review = workspace.getByRole('link', {
    name: 'Open in Codex: Review the settings flow',
  });
  await expect(review).toHaveAttribute('href', /demo-waiting/);
  await workspace
    .getByRole('button', { name: 'Open details: Review the settings flow' })
    .click();
  await expect(page.locator('#detail-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await button('View saved evidence for Review the settings flow').click();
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
  await expect(page.locator('.story-card:visible')).toHaveCount(3);
  await page.reload();
  await button('Daily briefing').click();
  await expect(page.locator('.story-card:visible')).toHaveCount(3);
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
      preferences: { 'jab-card-click': 'details' },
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

  const workspace = page.getByRole('article', {
    name: 'Workspace',
    exact: true,
  });
  await expect(workspace.locator('header')).toContainText(
    'Workspace Web · Workspace Desktop',
  );
  await expect(workspace.locator('.story-task')).toHaveCount(2);
  await workspace.locator('.story-task').first().click();
  await expect(page.locator('#detail-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  const search = page.getByLabel('Search briefing tasks');
  await search.fill('saved project filters');
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(
    page
      .getByText('Explore saved project filters', { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  await search.clear();
  await workspace.getByRole('button', { name: 'نمایش همه' }).click();
  await expect(workspace.locator('.story-task')).toHaveCount(3);
  await workspace.getByRole('button', { name: 'در حال اجرا' }).click();
  await expect(workspace.locator('.story-task')).toHaveCount(0);
  await workspace.getByRole('button', { name: 'مرتبط با متن' }).click();
  await workspace.getByRole('searchbox').fill('چیدمان');
  await workspace.locator('.story-task').click();
  await expect(page.getByRole('dialog', { name: 'Evidence' })).toContainText(
    'The narrow layout was checked.',
  );
  await page.keyboard.press('Escape');
  await button('Copy Workspace briefing').click();
  expect(await page.locator('body').getAttribute('data-copied')).not.toContain(
    'Shortcuts',
  );
  await button('Copy briefing').click();
  await expect(page.getByText('Briefing copied.')).toBeInViewport({ ratio: 1 });
  const copy = await page.locator('body').getAttribute('data-copied');
  expect(copy).toContain('## Workspace');
  expect(copy).toContain('گام پیشنهادی');
  expect(copy).toContain('## Shortcuts');
  expect(copy).not.toContain('Explore saved project filters');
  await button('Grouped by Codex').click();
  await page.getByLabel('Workspace Desktop', { exact: true }).fill('Desktop');
  await button('Apply groups').click();
  await expect(
    page.getByRole('heading', { name: 'Desktop', exact: true }),
  ).toBeVisible();
  // The dialog can open days after the history was loaded.
  await page.clock.setFixedTime(new Date('2029-03-16T12:00:00Z'));
  const localToday = await page.evaluate(() =>
    new Date().toLocaleDateString('sv-SE'),
  );
  await button('New briefing').click();
  const period = page.getByLabel('Time range');
  await expect(period).toHaveValue('yesterdayToNow');
  await period.selectOption('since');
  await period.selectOption('custom');
  await expect(page.getByLabel('End date')).toHaveValue(localToday);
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
  await expect(page.locator('.briefing footer')).toContainText(
    'demo-large · Auto',
  );
  await button('Regenerate briefing').click();
  await expect(page.locator('.briefing dialog')).toContainText(
    'same time range',
  );
  await button('Regenerate').click();
  await button('Briefing history').click();
  await expect(page.locator('.briefing dialog .brief-row')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await button('Previous briefing').click();
  await expect(page.locator('.briefing footer')).toContainText(
    'demo-small · low',
  );
  await button('Next briefing').click();
  await expect(page.locator('.briefing footer')).toContainText(
    'demo-large · Auto',
  );
  const { calls } = await (await request.get(fixture + 'state')).json();
  const generations = calls.filter(
    (c: { path: string }) => c.path === '/api/briefing/generate',
  );
  expect(generations[0].data).toEqual({
    project: '',
    range: 'yesterdayToNow',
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
