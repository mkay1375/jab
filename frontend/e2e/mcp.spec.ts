import { expect, test } from '@playwright/test';

test('MCP grants are opt-in, scoped, and reset when disabled', async ({
  page,
  request,
}) => {
  const fixture = 'http://127.0.0.1:4199/';
  await request.post(fixture + '__fixture/reset');
  await page.goto('/');
  const settings = async () => {
    await page.locator('#settings').click();
    await page.locator('#tab-mcp').click();
  };
  const save = async () => {
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.locator('#settings-dialog')).toBeHidden();
  };
  await settings();
  await expect(page.locator('[name=mcpInstance][value=""]')).toBeChecked();
  await page.locator('[name=mcpInstance][value=demo]').check();
  await page.locator('#mcp-chats').check();
  await expect(page.locator('#mcp-excerpts')).toBeChecked();
  await page.locator('#mcp-briefings').check();
  await page.locator('#mcp summary').click();
  await page.getByLabel('/workspace/demo-project').check();
  await expect(page.locator('#mcp-briefings')).toBeDisabled();
  await expect(page.locator('#mcp-briefings')).not.toBeChecked();
  const payload = page.waitForRequest((req) =>
    req.url().endsWith('/api/mcp/settings'),
  );
  await save();
  expect((await payload).postDataJSON()).toEqual({
    enabled: true,
    instanceId: 'demo',
    projects: ['/workspace/demo-project'],
    other: false,
    chats: true,
    excerpts: false,
    notes: false,
    briefings: false,
  });
  await page.reload();
  await settings();
  await expect(page.locator('#mcp-chats')).toBeChecked();
  await page.locator('[name=mcpInstance][value=""]').check();
  await save();
  await settings();
  await page.locator('[name=mcpInstance][value=demo]').check();
  await expect(page.locator('#mcp-chats')).not.toBeChecked();
});
