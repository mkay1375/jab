import {
  expect,
  test,
  type Page,
  type APIRequestContext,
} from '@playwright/test';

const fixtureUrl = 'http://127.0.0.1:4199';
const cardFor = (page: Page) =>
  page.locator('.task-card[data-highlight-key="chat:demo-running"]');

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/__fixture/reset`);
});
async function completeTurn(request: APIRequestContext) {
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: { id: 'demo-running', codexStatus: 'Last turn completed' },
      board: { sources: { codex: 'Synthetic completion event delivered.' } },
    },
  });
}

for (const input of ['keyboard', 'pointer'] as const) {
  for (const timing of ['after pickup', 'before pickup'] as const) {
    test(`keeps a ${input} drag through a highlight starting ${timing} and expiring`, async ({
      page,
      request,
    }) => {
      await page.goto('/');
      await expect(page.locator('#task-total')).toHaveText(/^5 tasks/);
      if (timing === 'before pickup') {
        await completeTurn(request);
        await expect(cardFor(page)).toHaveClass(/task-highlight-complete/);
      }
      const handle = cardFor(page).locator('.card-drag-handle');
      if (input === 'keyboard') {
        await handle.focus();
        await handle.press('Enter');
      } else {
        await handle.scrollIntoViewIfNeeded();
        const bounds = await handle.boundingBox();
        if (!bounds) throw new Error('Missing fixture drag handle');
        await page.mouse.move(
          bounds.x + bounds.width / 2,
          bounds.y + bounds.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(
          bounds.x + bounds.width / 2 - 20,
          bounds.y + bounds.height / 2 - 20,
          { steps: 4 },
        );
      }
      await expect(cardFor(page)).toHaveClass(/card-is-dragging/);
      if (timing === 'after pickup') await completeTurn(request);
      await expect(page.locator('#issues')).toHaveText(
        'Synthetic completion event delivered.',
      );
      await expect(cardFor(page)).toHaveClass(/card-is-dragging/);
      // The highlighted class must not let React overwrite the imperative lift at either edge.
      await page.waitForTimeout(2100);
      await request.post(`${fixtureUrl}/__fixture/update`, {
        data: { board: { sources: { codex: 'Highlight deadline passed.' } } },
      });
      await expect(page.locator('#issues')).toHaveText(
        'Highlight deadline passed.',
      );
      await expect(cardFor(page)).toHaveClass(/card-is-dragging/);
      await expect(cardFor(page)).toHaveCSS('pointer-events', 'none');
      if (input === 'keyboard') {
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('Enter');
      } else {
        const lane = page.locator('#lane-later');
        const bounds = await lane.boundingBox();
        if (!bounds) throw new Error('Missing fixture destination lane');
        await page.mouse.move(
          bounds.x + bounds.width / 2,
          Math.min(bounds.y + 90, bounds.y + bounds.height - 8),
          { steps: 6 },
        );
        await expect(lane).toHaveClass(/card-drop-target/);
        await page.mouse.up();
      }
      await expect(
        page.locator(
          '#lane-later .task-card[data-highlight-key="chat:demo-running"]',
        ),
      ).toHaveCount(1);
      await expect(cardFor(page)).not.toHaveClass(
        /card-is-dragging|task-highlight-complete|task-highlight-attention/,
      );
      await expect(page.locator('.card-drag-placeholder')).toHaveCount(0);
      const state = await (
        await request.get(`${fixtureUrl}/__fixture/state`)
      ).json();
      expect(
        state.calls.filter(
          (call: { path: string }) =>
            call.path === '/api/tasks/demo-running/later',
        ),
      ).toHaveLength(1);
    });
  }
}
