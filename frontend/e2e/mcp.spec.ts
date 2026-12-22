import { expect, test } from '@playwright/test';

test('MCP grants are opt-in, scoped, and preserved when disabled', async ({
  page,
  request,
}) => {
  const fixture = 'http://127.0.0.1:4199/';
  await request.post(fixture + '__fixture/reset');
  await request.post(fixture + '__fixture/update', {
    data: {
      board: {
        instances: ['demo', 'work', 'sandbox'].map((id) => ({
          id,
          name: id,
          enabled: true,
          custom: false,
        })),
      },
    },
  });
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
  const access = page.locator('#mcp-enabled');
  const saveButton = page.getByRole('button', { name: 'Save settings' });
  await expect(access).not.toBeChecked();
  await access.check();
  await expect(saveButton).toBeDisabled();
  await page.locator('[name=mcpInstance][value=work]').check();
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
    instanceIds: ['demo', 'work'],
    projects: ['/workspace/demo-project'],
    chats: true,
    excerpts: false,
    notes: false,
    briefings: false,
  });
  await page.reload();
  await settings();
  await expect(page.locator('#mcp-chats')).toBeChecked();
  await access.uncheck();
  await save();
  await page.reload();
  await settings();
  await expect(access).not.toBeChecked();
  await expect(page.locator('#mcp-chats')).toBeDisabled();
  await access.check();
  await expect(page.locator('#mcp-chats')).toBeChecked();
  await expect(page.locator('[name=mcpInstance][value=demo]')).toBeChecked();
  await expect(page.locator('[name=mcpInstance][value=work]')).toBeChecked();
  await expect(
    page.locator('[name=mcpInstance][value=sandbox]'),
  ).not.toBeChecked();
  await page.locator('#mcp summary').click();
  await expect(page.getByLabel('/workspace/demo-project')).toBeChecked();
});
