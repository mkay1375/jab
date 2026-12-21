import { expect, test } from '@playwright/test';

test('daily briefing is opt-in and keeps the previous report on failure', async ({
  page,
  request,
}) => {
  const fixture = 'http://127.0.0.1:4199/__fixture/';
  await request.post(fixture + 'reset');
  await page.setViewportSize({ width: 1360, height: 940 });
  await page.goto('/');
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Daily briefing').click();
  await expect(button('Generate')).toHaveCount(0);
  await button('Briefing settings').click();
  await page
    .locator('[name=briefingInstance][value=demo]')
    .check({ force: true });
  await button('Save settings').click();
  await button('Generate').click();
  await expect(page.locator('.brief-step')).toHaveCount(3);
  await expect(page.locator('.briefing')).not.toContainText('Prompt');
  await page.locator('.brief-step').first().click();
  await expect(page.getByRole('dialog', { name: 'Evidence' })).toContainText(
    'Waiting for input',
  );
  await page.keyboard.press('Escape');
  await request.post(fixture + 'fail', {
    data: { path: '/api/briefing/generate', error: 'Codex unavailable' },
  });
  await button('Regenerate').click();
  await expect(page.locator('.brief-warning')).toContainText(
    'Codex unavailable',
  );
  await expect(page.locator('.brief-step')).toHaveCount(3);
  await page.reload();
  await button('Daily briefing').click();
  await expect(page.locator('.brief-step')).toHaveCount(3);
  await button('Task board').click();
  await expect(page.locator('#task-total')).toBeVisible();
});
