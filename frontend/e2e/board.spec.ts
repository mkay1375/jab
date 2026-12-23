import { expect, test, type Page } from '@playwright/test';

const fixtureUrl = 'http://127.0.0.1:4199';
const taskCard = (page: Page, id: string) =>
  page.locator(`.task-card[data-highlight-key="chat:${id}"]`);

test.beforeEach(async ({ request }) => {
  await request.post(`${fixtureUrl}/__fixture/reset`);
});

async function openBoard(page: Page) {
  await page.goto('/');
  await expect(page.locator('#task-total')).toHaveText(/^5 tasks/);
}

async function cardAction(page: Page, id: string, action: string) {
  const card = taskCard(page, id);
  await card
    .locator('.card-title-row, .card-actions')
    .getByRole('button', { name: new RegExp(`^${action}(?::|$)`) })
    .click();
}

test('preserves the board layout, list view, and search shortcut', async ({
  page,
}) => {
  await openBoard(page);
  await expect(page).toHaveTitle('JAB');
  await expect(page.getByRole('link', { name: 'JAB', exact: true })).toHaveText(
    'jab.',
  );
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.locator('#home-link + #go-to-project')).toBeVisible();
  await expect(
    page
      .locator('#rail')
      .getByRole('button', { name: /^(All tasks|Needs attention)$/ }),
  ).toHaveCount(0);
  const project = page.locator('.project-select').first();
  await project.click();
  await expect(project).toHaveAttribute('aria-current', 'page');
  await project.click();
  await expect(page.locator('#breadcrumb')).toHaveText('All tasks');
  await expect(page.locator('#lane-open .task-card')).toHaveCount(3);
  await expect(page.locator('#lane-later')).toHaveClass(/column-collapsed/);
  await expect(page.locator('#lane-resolved')).toHaveClass(/column-collapsed/);
  await page.keyboard.press('/');
  await expect(page.locator('#search')).toBeFocused();
  await page.locator('#search').fill('keyboard');
  await expect(page.locator('#lane-open .task-card')).toHaveCount(1);
  await page.locator('#search').fill('');
  await page.locator('#list-view-button').click();
  await expect(page.locator('#list-view')).toBeVisible();
  await expect(page.locator('#list-view .list-entry')).toHaveCount(5);
  await page.locator('#board-view-button').click();
  await expect(page.locator('#board')).toBeVisible();
});

test('All projects clears only the project selection and counts matching tasks', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: {
        id: 'demo-running',
        project: 'sample-tools',
        projectFolder: '/workspace/sample-tools',
        mainProjectFolder: '/workspace/sample-tools',
        cwd: '/workspace/sample-tools',
      },
    },
  });
  await openBoard(page);
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  const projects = page.getByRole('navigation', { name: 'Projects' });
  const all = projects.getByRole('button', { name: 'All projects' });
  await expect(all).toHaveAttribute('aria-current', 'page');
  await expect(all.locator('.count')).toHaveText('5');
  await projects
    .getByRole('button', { name: 'Demo Project', exact: true })
    .click();
  await expect(all).not.toHaveAttribute('aria-current', 'page');
  await page.locator('#search').fill('keyboard');
  await expect(page.locator('#task-total')).toHaveText(/^0 tasks/);
  await expect(all.locator('.count')).toHaveText('1');
  await all.click();
  await expect(all).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#search')).toHaveValue('keyboard');
  await expect(taskCard(page, 'demo-running')).toBeVisible();
});

test('can turn off the attention filter after search hides all matches', async ({
  page,
}) => {
  await openBoard(page);
  const attention = page.locator('#attention-filter');
  await attention.click();
  await page.locator('#search').fill('keyboard');
  await expect(page.locator('#task-total')).toHaveText(/^0 tasks/);
  await expect(attention).toHaveAttribute('aria-pressed', 'true');
  await attention.click();
  await expect(taskCard(page, 'demo-running')).toBeVisible();
  await expect(attention).toBeHidden();
});

test('persists status choices, handles no selection, and restores all statuses', async ({
  page,
}) => {
  await openBoard(page);
  await page.locator('#status-trigger').click();
  await page.locator('#all-statuses').uncheck();
  await expect(page.locator('#status-no-results')).toBeVisible();
  await page.locator('#status-running').check();
  await expect(page.locator('#status-result-count')).toHaveText('1 task shown');
  await page.locator('#done-status').click();
  await expect(page.locator('#status-trigger')).toBeFocused();
  await expect(page.locator('#lane-open .task-card')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('#lane-open .task-card')).toHaveCount(1);
  await expect(page.locator('#active-status-filters')).toBeVisible();
  await page.locator('#reset-statuses').click();
  await expect(page.locator('#lane-open .task-card')).toHaveCount(3);
});

test('keeps direct task actions and inline editing stable through pushed snapshots', async ({
  page,
  request,
}) => {
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: { task: { id: 'demo-running', note: 'Updated in the background.' } },
  });
  await expect(
    card.getByRole('button', { name: /^Rename task(?::|$)/ }),
  ).toBeVisible();
  await card.getByRole('button', { name: /^Rename task(?::|$)/ }).click();
  const title = card.getByRole('textbox', { name: 'Task title', exact: true });
  await expect(card.getByRole('button', { name: 'Clear note' })).toHaveCount(0);
  await title.fill('Preserve accessible shortcuts');
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: { board: { lastSync: Date.now() } },
  });
  await expect(title).toHaveValue('Preserve accessible shortcuts');
  await title.press('Enter');
  await expect(card.locator('h3')).toHaveText('Preserve accessible shortcuts');
  await cardAction(page, 'demo-running', 'Edit note');
  const note = card.getByRole('textbox', { name: 'Task note', exact: true });
  await note.fill('Keep the same appearance.');
  await card.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect(card.locator('.task-note')).toContainText(
    'Keep the same appearance.',
  );
});

test('clears only the note draft until saved from the card or details', async ({
  page,
}) => {
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  await cardAction(page, 'demo-running', 'Edit note');
  const note = card.getByRole('textbox', { name: 'Task note' });
  const clear = card.getByRole('button', { name: 'Clear note' });
  await note.fill('Unsaved draft');
  await clear.click();
  await expect(note).toBeFocused();
  await expect(note).toHaveValue('');
  await expect(clear).toBeDisabled();
  await note.press('ControlOrMeta+z');
  await expect(note).toHaveValue('Unsaved draft');
  await clear.click();
  await card.getByRole('button', { name: 'Cancel editing' }).click();
  await expect(card.locator('.task-note')).toHaveText(
    'Keep shortcuts consistent across views.',
  );

  await cardAction(page, 'demo-running', 'Open details');
  const drawer = page.locator('#detail-dialog');
  await drawer.locator('.task-note').click();
  await drawer.getByRole('button', { name: 'Clear note' }).click();
  await drawer.getByRole('button', { name: 'Save note' }).click();
  await expect(drawer.locator('.task-note')).toHaveText('Add note');
  await page.reload();
  await cardAction(page, 'demo-running', 'Add note');
  await expect(clear).toBeDisabled();
  await note.fill('Replacement');
  await expect(clear).toBeEnabled();
});

test('opens task details, reads saved chat, and loads earlier messages', async ({
  page,
}) => {
  await openBoard(page);
  await cardAction(page, 'demo-running', 'Open details');
  await expect(page.locator('#detail-dialog')).toBeVisible();
  await expect(page.locator('#detail-content')).toContainText(
    'Keep the current interface',
  );
  await expect(
    page.locator('#detail-content').getByRole('link', { name: '$demo' }),
  ).toHaveAttribute('href', '/workspace/demo-project/SKILL.md');
  await page.locator('#chat-tab').click();
  await expect(page.locator('#detail-content strong')).toContainText(
    'keyboard navigation',
  );
  await expect(page.locator('#detail-content img')).toHaveCount(0);
  await expect(page.locator('#detail-content script')).toHaveCount(0);
  await expect(
    page.locator('#detail-content a', { hasText: 'Reference' }),
  ).toHaveAttribute('target', '_blank');
  await page.locator('#detail-older').click();
  await expect(page.locator('#detail-content')).toContainText(
    'An earlier saved request.',
  );
  await page
    .getByRole('button', { name: 'Close task details', exact: true })
    .click();
  await expect(page.locator('#detail-dialog')).not.toBeVisible();
  await expect(
    taskCard(page, 'demo-running').getByRole('button', {
      name: /^Open details:/,
    }),
  ).toBeFocused();
});

test('shows pending moves, rejects duplicate actions, and supports undo', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/__fixture/delay`, {
    data: { path: '/api/tasks/demo-running/done', ms: 900 },
  });
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  await card
    .getByRole('button', {
      name: 'Mark as resolved: Improve keyboard navigation',
      exact: true,
    })
    .click();
  await expect(card).toHaveAttribute('aria-busy', 'true');
  await expect(card).toContainText('Resolving');
  await expect(
    card.getByRole('button', { name: /^Rename task:/ }),
  ).toBeDisabled();
  await expect(page.locator('#lane-resolved .task-card')).toHaveCount(2);
  await page.locator('#toast-action').click();
  await expect(page.locator('#lane-open .task-card')).toHaveCount(3);
  const state = await (
    await request.get(`${fixtureUrl}/__fixture/state`)
  ).json();
  expect(
    state.calls.filter(
      (call: { path: string }) => call.path === '/api/tasks/demo-running/done',
    ),
  ).toHaveLength(2);
});

test('keeps failed task moves in place and provides a working retry', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/__fixture/fail`, {
    data: {
      path: '/api/tasks/demo-running/done',
      error: 'Temporary fixture failure.',
    },
  });
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  await card
    .getByRole('button', {
      name: 'Mark as resolved: Improve keyboard navigation',
      exact: true,
    })
    .click();
  await expect(card.locator('.task-move-error')).toBeVisible();
  await expect(page.locator('#lane-open .task-card')).toHaveCount(3);
  await card.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.locator('#lane-resolved .task-card')).toHaveCount(2);
});

test('moves a task using the keyboard grip and restores focus', async ({
  page,
}) => {
  await openBoard(page);
  const handle = taskCard(page, 'demo-running').getByRole('button', {
    name: 'Move task: Improve keyboard navigation',
    exact: true,
  });
  await handle.focus();
  await handle.press('Enter');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.locator('#lane-later .task-card')).toHaveCount(2);
  await expect(page.locator('#lane-later .column-toggle')).toBeFocused();
});

test('persists column layout and width on the server', async ({ page }) => {
  await openBoard(page);
  await page.locator('#display-settings summary').click();
  await page.locator('#expand-columns').click();
  await expect(page.locator('.column-collapsed')).toHaveCount(0);
  await page.locator('#column-width').click();
  await expect(page.locator('#board')).toHaveClass(/limited-width/);
  await page.reload();
  await expect(page.locator('#task-total')).toHaveText(/^5 tasks/);
  await expect(page.locator('.column-collapsed')).toHaveCount(0);
  await expect(page.locator('#board')).toHaveClass(/limited-width/);
});

test('saves board preferences only after saving settings', async ({
  page,
  request,
}) => {
  await openBoard(page);
  await page.locator('#settings').click();
  await page.locator('label:has(#theme-dark)').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('#cancel-settings').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');
  await page.locator('#settings').click();
  await page.locator('label:has(#card-click-details)').click();
  await page.locator('label:has(#theme-dark)').click();
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  await expect(page.locator('#settings-dialog')).not.toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const card = taskCard(page, 'demo-running');
  await expect(card.locator('.card-actions .open-details-button')).toHaveCount(
    0,
  );
  await expect(card.locator('.card-actions .open-codex-link')).toBeVisible();
  const state = await (
    await request.get(`${fixtureUrl}/__fixture/state`)
  ).json();
  expect(state.preferences).toMatchObject({
    'jab-theme': 'dark',
    'jab-card-click': 'details',
  });
  expect(
    await page.evaluate(() => ({
      theme: localStorage.getItem('jab-theme'),
      cardClick: localStorage.getItem('jab-card-click'),
    })),
  ).toEqual({ theme: null, cardClick: null });
  await taskCard(page, 'demo-running').locator('.task-title-open').click();
  await expect(page.locator('#detail-dialog')).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(card.locator('.card-actions .open-codex-link')).toBeVisible();
  await expect(card.locator('.card-actions .open-details-button')).toHaveCount(
    0,
  );
});

test('settings keyboard navigation and validation reveal invalid fields across tabs', async ({
  page,
}) => {
  await openBoard(page);
  await page.locator('#settings').click();
  const save = page.getByRole('button', { name: 'Save settings' });
  await expect(save).toBeDisabled();
  await page.locator('#tab-general').press('ArrowRight');
  await expect(page.locator('#tab-auto')).toBeFocused();
  await page.locator('#your-rules summary').click();
  const delay = page.locator('#auto-resolve-delay');
  await delay.fill('3601');
  await page.locator('#tab-instances').click();
  await page.locator('#add-instance').click();
  const row = page.locator('.instance-row').last();
  await row.locator('.instance-name').click();
  await page.locator('#tab-general').click();
  await save.click();
  await expect(delay).toBeFocused();
  await delay.fill('45');
  await expect(page.locator('#personal-hint')).toContainText('45');
  await page.locator('#max-user-messages').fill('0');
  await expect(page.locator('#personal-hint')).toContainText('stay open');
  await page.locator('#restore').click();
  await expect(delay).toHaveValue('30');
  await expect(page.locator('#max-user-messages')).toHaveValue('3');
  await save.click();
  await expect(row.getByLabel('Display name')).toBeFocused();
  await page.locator('#cancel-settings').click();
  await expect(page.locator('#settings-dialog')).not.toBeVisible();
});

test('keeps failed settings edits available for retry', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/__fixture/fail`, {
    data: { path: '/api/settings', error: 'Settings could not be saved.' },
  });
  await openBoard(page);
  await page.locator('#settings').click();
  await page.locator('#tab-auto').click();
  await page.locator('#auto-resolve-enabled').check();
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  await expect(page.locator('#settings-error')).toContainText(
    'Settings could not be saved.',
  );
  await expect(page.locator('#auto-resolve-enabled')).toBeChecked();
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  await expect(page.locator('#settings-dialog')).not.toBeVisible();
});

test('searches saved projects and opens the selected project in Codex', async ({
  page,
  request,
}) => {
  await openBoard(page);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('#project-finder')).toBeVisible();
  await expect(page.locator('#project-results [role="option"]')).toHaveCount(2);
  await page.locator('#project-query').fill('sample');
  await expect(page.locator('#project-results [role="option"]')).toHaveCount(1);
  await page.locator('#project-query').press('Enter');
  await expect(page.locator('#project-finder')).toBeHidden();
  await expect
    .poll(async () => {
      const state = await (
        await request.get(`${fixtureUrl}/__fixture/state`)
      ).json();
      return state.calls.some(
        (call: { path: string; data: { url?: string } }) =>
          call.path === '/api/open-codex' &&
          call.data.url === 'codex://project/sample',
      );
    })
    .toBe(true);
});

test('closes project search when a project is clicked', async ({ page }) => {
  await openBoard(page);
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('#project-results [role="option"]').first().click();
  await expect(page.locator('#project-finder')).toBeHidden();
});

test('keeps full transcript pagination and safe Markdown rendering', async ({
  page,
}) => {
  await page.goto('/chats/demo-running');
  await expect(page.locator('#chat-title')).toHaveText(
    'Improve keyboard navigation',
  );
  await expect(page).toHaveTitle('Improve keyboard navigation · JAB');
  await expect(page.locator('#chat-messages .chat-message')).toHaveCount(2);
  await expect(
    page.locator('#chat-messages img, #chat-messages script'),
  ).toHaveCount(0);
  await page.locator('#older').click();
  await expect(page.locator('#chat-messages .chat-message')).toHaveCount(3);
  await expect(page.locator('#older')).not.toBeVisible();
});

test('keeps the mobile navigation accessible and the board usable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  await page.locator('#mobile-menu').click();
  await expect(page.locator('#rail')).toHaveAttribute('aria-modal', 'true');
  await expect(page.locator('#go-to-project')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#mobile-menu')).toBeFocused();
  await expect(page.locator('#rail')).not.toHaveClass(/open/);
  await expect(taskCard(page, 'demo-running')).toBeVisible();
});

test('bulk completion respects visible filters and undo restores the original lane', async ({
  page,
}) => {
  await openBoard(page);
  await page.locator('#search').fill('settings');
  await page.locator('#bulk-done-open').click();
  await expect(page.locator('#lane-open .task-card')).toHaveCount(0);
  await page.locator('#toast-action').click();
  await expect(page.locator('#lane-open .task-card')).toHaveCount(1);
  await page.locator('#search').fill('');
  await expect(page.locator('#lane-open .task-card')).toHaveCount(3);
  await page.locator('#lane-later .column-toggle').click();
  await page.locator('#bulk-done-later').click();
  await expect(page.locator('#lane-later .task-card')).toHaveCount(0);
  await page.locator('#toast-action').click();
  await expect(page.locator('#lane-later .task-card')).toHaveCount(1);
  await expect(page.locator('#lane-open .task-card')).toHaveCount(3);
});

test('retains per-task auto-resolve overrides, reset, and countdown cancellation', async ({
  page,
  request,
}) => {
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  await card.locator('[data-auto-task]').click();
  await expect(card.locator('[data-auto-task]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await cardAction(page, 'demo-running', 'Open details');
  await page.locator('#detail-body [data-auto-reset]').click();
  await page
    .getByRole('button', { name: 'Close task details', exact: true })
    .click();
  await expect(card.locator('[data-auto-task]')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: {
        id: 'demo-running',
        codexStatus: 'Last turn completed',
        autoResolve: {
          state: 'pending',
          deadline: Date.now() + 30000,
          delayMs: 30000,
          turnId: 'auto-turn',
          reason: 'close',
        },
      },
    },
  });
  await expect(card.locator('.auto-resolve-panel')).toBeVisible();
  await card.getByRole('button', { name: /^Cancel auto-resolve:/ }).click();
  await expect(card.locator('.auto-resolve-panel')).toHaveCount(0);
  await expect(card).toBeVisible();
});

test('links a pull request and can return to automatic matching', async ({
  page,
}) => {
  await openBoard(page);
  await cardAction(page, 'demo-running', 'Open details');
  await page.locator('#detail-link-pr').click();
  await page
    .locator('#pull-url')
    .fill('https://github.com/example/demo-project/pull/57');
  await page.getByRole('button', { name: 'Save PR link', exact: true }).click();
  await expect(page.locator('#link-dialog')).not.toBeVisible();
  await expect(page.locator('#detail-link-pr')).toContainText('#57');
  await page.locator('#detail-link-pr').click();
  await page.locator('#auto-link').click();
  await expect(page.locator('#detail-link-pr')).toContainText(
    'Link a pull request',
  );
});

test('cancels a lifted pointer drag without moving the task', async ({
  page,
  request,
}) => {
  await openBoard(page);
  const handle = taskCard(page, 'demo-running').locator('.card-drag-handle');
  await handle.scrollIntoViewIfNeeded();
  const bounds = await handle.boundingBox();
  if (!bounds) throw new Error('Missing drag handle');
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
  await expect(page.locator('.card-is-dragging')).toHaveCount(1);
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: { board: { lastSync: Date.now() } },
  });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.card-is-dragging')).toHaveCount(0);
  await expect(page.locator('#lane-open .task-card')).toHaveCount(3);
  const state = await (
    await request.get(`${fixtureUrl}/__fixture/state`)
  ).json();
  expect(
    state.calls.filter((call: { path: string }) =>
      /\/demo-running\/(done|later)$/.test(call.path),
    ),
  ).toHaveLength(0);
});

test('dispatches normal Codex clicks and retains the modified-click launcher', async ({
  page,
  context,
  request,
}) => {
  await openBoard(page);
  const link = taskCard(page, 'demo-running').locator('.task-title-open');
  await expect(link).toHaveAttribute('href', /\/open-codex#chat=/);
  await link.click();
  await expect
    .poll(async () => {
      const state = await (
        await request.get(`${fixtureUrl}/__fixture/state`)
      ).json();
      return state.calls.filter(
        (call: { path: string }) => call.path === '/api/open-codex',
      ).length;
    })
    .toBe(1);
  const popupPromise = context.waitForEvent('page');
  await link.click({ modifiers: ['ControlOrMeta'] });
  await popupPromise;
  await expect
    .poll(async () => {
      const state = await (
        await request.get(`${fixtureUrl}/__fixture/state`)
      ).json();
      return state.calls.filter(
        (call: { path: string }) => call.path === '/api/open-codex',
      ).length;
    })
    .toBe(2);
});

test('keeps an empty or filtered On Hold lane available', async ({ page }) => {
  await openBoard(page);
  await page.locator('#search').fill('keyboard');
  await expect(page.locator('#lane-later')).toBeVisible();
  await page.locator('#lane-later .column-toggle').click();
  await expect(page.locator('#lane-later .empty')).toContainText(
    'No matching tasks',
  );
  await expect(page.locator('#bulk-done-later')).not.toBeVisible();
});

test('keeps IME composition in an editor and returns focus on cancellation', async ({
  page,
}) => {
  await openBoard(page);
  await cardAction(page, 'demo-running', 'Rename task');
  const card = taskCard(page, 'demo-running');
  const input = card.getByRole('textbox', { name: 'Task title', exact: true });
  await input.fill('Draft composed title');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(input).toHaveValue('Draft composed title');
  await input.press('Escape');
  await expect(card.locator('h3')).toHaveText('Improve keyboard navigation');
  await expect(
    card.getByRole('button', { name: /^Rename task:/ }),
  ).toBeFocused();
});

test('keeps mentioned PRs as suggestions until explicitly confirmed', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: {
        id: 'demo-running',
        pullSuggestions: [
          {
            repository: 'example/demo-project',
            number: 73,
            url: 'https://github.com/example/demo-project/pull/73',
          },
        ],
      },
    },
  });
  await openBoard(page);
  await cardAction(page, 'demo-running', 'Open details');
  await expect(page.locator('.pull-suggestions')).toContainText(
    'These links are references.',
  );
  await page
    .getByRole('button', {
      name: 'Link example/demo-project PR #73 to this task',
      exact: true,
    })
    .click();
  await expect(page.locator('#pull-url')).toHaveValue(
    'https://github.com/example/demo-project/pull/73',
  );
  const state = await (
    await request.get(`${fixtureUrl}/__fixture/state`)
  ).json();
  expect(
    state.calls.some(
      (call: { path: string }) => call.path === '/api/tasks/demo-running/pull',
    ),
  ).toBe(false);
  await page.getByRole('button', { name: 'Save PR link', exact: true }).click();
  await expect(page.locator('#detail-link-pr')).toContainText('#73');
});

test('adds and removes a custom Codex instance through settings', async ({
  page,
}) => {
  await openBoard(page);
  await page.locator('#settings').click();
  await page.locator('#tab-instances').click();
  await page.locator('#add-instance').click();
  const row = page.locator('.instance-row').last();
  await row.getByLabel('Display name', { exact: true }).fill('Secondary Codex');
  await row
    .getByLabel('Codex home', { exact: true })
    .fill('/workspace/demo-codex');
  await row.getByText('Optional connections').click();
  await row
    .getByLabel('Desktop profile folder')
    .fill('/workspace/demo-profile');
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  await expect(page.locator('#instance-filter option')).toHaveCount(3);
  await page.locator('#settings').click();
  await page.locator('#tab-instances').click();
  await expect(page.locator('.instance-row')).toHaveCount(2);
  await row.locator('.instance-name').click();
  await expect(row.getByLabel('Display name')).toHaveValue('Secondary Codex');
  const remove = row.getByRole('button', {
    name: 'Remove instance',
    exact: true,
  });
  await remove.click();
  await page
    .locator('#instances')
    .getByRole('button', { name: 'Undo' })
    .click();
  await expect(
    page.getByRole('button', { name: 'Save settings' }),
  ).toBeDisabled();
  if (!(await remove.isVisible())) await row.locator('.instance-name').click();
  await remove.click();
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  await expect(page.locator('#instance-filter option')).toHaveCount(2);
});

test('exposes direct action icons in keyboard order without a More menu', async ({
  page,
}) => {
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  await expect(card.locator('.card-more-trigger, [role="menu"]')).toHaveCount(
    0,
  );
  const rename = card.getByRole('button', { name: /^Rename task:/ });
  await rename.focus();
  await page.keyboard.press('Tab');
  await expect(
    card
      .locator('.card-title-row')
      .getByRole('button', { name: /^Edit note:/ }),
  ).toBeFocused();
  await card.getByRole('button', { name: /^Open details:/ }).focus();
  await page.keyboard.press('Tab');
  await expect(
    card.getByRole('button', { name: /^Open Terminal:/ }),
  ).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(card.locator('.card-actions .open-codex-link')).toHaveCount(0);
  await expect(
    card.getByRole('button', { name: /^Move to On Hold:/ }),
  ).toBeFocused();
});

test('matches footer and auto-resolve icons at 14px while keeping their hit areas', async ({
  page,
}) => {
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  await expect(
    card.locator('.card-actions .open-details-button'),
  ).toBeVisible();
  for (const icon of await card
    .locator('.card-actions .icon, .task-auto-icon .icon')
    .all()) {
    await expect(icon).toHaveCSS('width', '14px');
    await expect(icon).toHaveCSS('height', '14px');
  }
  const footerButton = await card.locator('.open-details-button').boundingBox();
  expect(footerButton!.width).toBe(31);
  expect(footerButton!.height).toBe(31);
  const autoButton = await card.locator('.task-auto-icon').boundingBox();
  expect(autoButton!.width).toBeGreaterThanOrEqual(28);
  expect(autoButton!.height).toBeGreaterThanOrEqual(28);
});

test('imports legacy browser preferences once without writing them and preserves canonical board preferences on reload', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: { preferences: { 'jab-theme': 'light' } },
  });
  const legacy = {
    'jab-theme': 'dark',
    'jab-card-click': 'details',
    'unrelated-setting': 'keep-me',
  };
  await page.addInitScript((values) => {
    for (const [key, value] of Object.entries(values))
      localStorage.setItem(key, value);
  }, legacy);
  await openBoard(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  let state = await (await request.get(`${fixtureUrl}/__fixture/state`)).json();
  expect(state.preferences).toMatchObject({
    'jab-theme': 'light',
    'jab-card-click': 'details',
  });
  expect(state.preferences).not.toHaveProperty('unrelated-setting');
  await page.locator('#settings').click();
  await expect(page.locator('#theme-light')).toBeChecked();
  await expect(page.locator('#sound-enabled')).toBeChecked();
  await page.locator('#sound-enabled').uncheck();
  await page.locator('label:has(#card-click-codex)').click();
  await page.locator('label:has(#theme-system)').click();
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  await expect(page.locator('#settings-dialog')).not.toBeVisible();
  state = await (await request.get(`${fixtureUrl}/__fixture/state`)).json();
  expect(state.preferences).toMatchObject({
    'jab-theme': 'system',
    'jab-card-click': 'codex',
  });
  expect(
    await page.evaluate(() => Object.fromEntries(Object.entries(localStorage))),
  ).toEqual(legacy);
  await page.reload();
  await expect(page.locator('#task-total')).toHaveText(/^5 tasks/);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');
  await expect(
    taskCard(page, 'demo-running').locator('a.task-title-open'),
  ).toHaveAttribute('href', /open-codex/);
  expect(
    await page.evaluate(() => Object.fromEntries(Object.entries(localStorage))),
  ).toEqual(legacy);
  await page.locator('#settings').click();
  await expect(page.locator('#sound-enabled')).not.toBeChecked();
});

test('keeps failed durable preference selections editable and retries them before closing settings', async ({
  page,
  request,
}) => {
  await openBoard(page);
  await expect
    .poll(
      async () =>
        (await (await request.get(`${fixtureUrl}/__fixture/state`)).json())
          .preferences['jab-collapsed-columns'],
    )
    .toBe('["later","resolved"]');
  await request.post(`${fixtureUrl}/__fixture/fail`, {
    data: {
      path: '/api/preferences',
      error: 'Preference storage unavailable.',
      // Each preference queues a write that can retry the failed batch.
      times: 3,
    },
  });
  await page.locator('#settings').click();
  await page.locator('label:has(#card-click-details)').click();
  await page.locator('#sound-enabled').uncheck();
  await page.locator('label:has(#theme-dark)').click();
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  await expect(page.locator('#settings-error')).toHaveText(
    'Could not save board preferences. Check the board connection and try Save again.',
  );
  await expect(page.locator('#settings-dialog')).toBeVisible();
  await expect(page.locator('#card-click-details')).toBeChecked();
  await expect(page.locator('#theme-dark')).toBeChecked();
  await expect(page.locator('#sound-enabled')).not.toBeChecked();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  await expect(page.locator('#settings-dialog')).not.toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const state = await (
    await request.get(`${fixtureUrl}/__fixture/state`)
  ).json();
  expect(state.preferences).toMatchObject({
    'jab-theme': 'dark',
    'jab-sound': 'false',
    'jab-card-click': 'details',
  });
  expect(
    await page.evaluate(() => localStorage.getItem('jab-theme')),
  ).toBeNull();
  await page.reload();
  await expect(page.locator('#task-total')).toHaveText(/^5 tasks/);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(
    taskCard(page, 'demo-running').locator('button.task-title-open'),
  ).toBeVisible();
});

test('keeps task moves and linked pull requests directly in the card footer', async ({
  page,
}) => {
  await openBoard(page);
  const linked = taskCard(page, 'demo-complete');
  await expect(linked.locator('.card-footer > .pr-number')).toHaveAttribute(
    'href',
    'https://github.com/example/demo-project/pull/42',
  );
  await expect(linked.locator('.card-more-trigger, [role="menu"]')).toHaveCount(
    0,
  );
  const card = taskCard(page, 'demo-running');
  await card.locator('.card-footer [data-later]').click();
  await expect(page.locator('#lane-later .task-card')).toHaveCount(2);
  await page.locator('#lane-later .column-toggle').click();
  await card.locator('.card-footer [data-later]').click();
  await expect(page.locator('#lane-open .task-card')).toHaveCount(3);
});

test('preserves running indicator nodes and pulse animation through title and note updates', async ({
  page,
  request,
}) => {
  await openBoard(page);
  type IndicatorFixture = {
    dot: Element;
    runtime: Element;
    fill: Element;
    animation: Animation | undefined;
  };
  const hasPulse = await page.evaluate(() => {
    const card = document.querySelector(
      '.task-card[data-highlight-key="chat:demo-running"]',
    )!;
    const dot = card.querySelector('.status-dot')!;
    const refs: IndicatorFixture = {
      dot,
      runtime: card.querySelector('.task-runtime')!,
      fill: card.querySelector('.task-runtime-fill')!,
      animation: dot.getAnimations()[0],
    };
    (
      window as typeof window & { runningIndicatorFixture?: IndicatorFixture }
    ).runningIndicatorFixture = refs;
    return Boolean(refs.animation);
  });
  expect(hasPulse).toBe(true);
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: {
        id: 'demo-running',
        title: 'Updated synthetic running task',
        note: 'Updated synthetic task note.',
      },
    },
  });
  await expect(taskCard(page, 'demo-running').locator('h3')).toHaveText(
    'Updated synthetic running task',
  );
  await expect(
    taskCard(page, 'demo-running').locator('.task-note'),
  ).toContainText('Updated synthetic task note.');
  const unchanged = await page.evaluate(() => {
    const refs = (
      window as typeof window & { runningIndicatorFixture?: IndicatorFixture }
    ).runningIndicatorFixture!;
    const card = document.querySelector(
      '.task-card[data-highlight-key="chat:demo-running"]',
    )!;
    return (
      refs.dot === card.querySelector('.status-dot') &&
      refs.runtime === card.querySelector('.task-runtime') &&
      refs.fill === card.querySelector('.task-runtime-fill') &&
      refs.dot.isConnected &&
      refs.animation === refs.dot.getAnimations()[0]
    );
  });
  expect(unchanged).toBe(true);
});

test('groups sort in Display and combines instance, today, and status in Filters', async ({
  page,
  request,
}) => {
  await openBoard(page);
  const updatedAt = Math.floor(Date.now() / 1000) - 2 * 86400;
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: { task: { id: 'demo-resolved', updatedAt, instanceId: 'laptop' } },
  });
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: {
        id: 'demo-complete',
        updatedAt,
        instanceId: 'laptop',
      },
      board: {
        instances: [
          { id: 'demo', name: 'Demo desktop', enabled: true, custom: false },
          { id: 'laptop', name: 'Demo laptop', enabled: true, custom: false },
        ],
      },
    },
  });
  await expect(page.locator('#status-trigger')).toHaveAccessibleName(
    'Filters, 1 active',
  );
  await page.locator('#display-settings summary').click();
  await expect(page.locator('#display-settings #task-sort')).toBeVisible();
  await page.locator('#task-sort').selectOption('created');
  await page.locator('#status-trigger').click();
  await expect(page.locator('#display-settings')).not.toHaveAttribute(
    'open',
    '',
  );
  await expect(page.locator('#status-panel #today-only')).toBeFocused();
  await page.locator('#instance-filter').selectOption('laptop');
  await expect(page.locator('#status-result-count')).toHaveText('1 task shown');
  await page.getByLabel('Hide older resolved chats').uncheck();
  await expect(page.locator('#status-result-count')).toHaveText(
    '2 tasks shown',
  );
  await page.locator('#all-statuses').uncheck();
  await page.locator('#status-pr').check();
  await expect(page.locator('#status-result-count')).toHaveText('1 task shown');
  await expect(page.locator('#status-trigger')).toHaveAccessibleName(
    'Filters, 2 active',
  );
  await page.locator('#reset-all-filters').click();
  await expect(page.locator('#instance-filter')).toHaveValue('');
  await expect(page.locator('#all-statuses')).toBeChecked();
  await expect(page.locator('#today-only')).not.toBeChecked();
  await expect(page.locator('#status-result-count')).toHaveText(
    '5 tasks shown',
  );
  await page.locator('#done-status').click();
  await page.locator('#list-view-button').click();
  await page.locator('#display-settings summary').click();
  await expect(page.locator('#task-sort')).toHaveValue('created');
  await expect(page.locator('#column-layout')).not.toBeVisible();
  await page.reload();
  await page.locator('#display-settings summary').click();
  await expect(page.locator('#task-sort')).toHaveValue('created');
});

test('shows PR merged in cards, list, and status filters', async ({
  page,
  request,
}) => {
  await openBoard(page);
  const openCard = taskCard(page, 'demo-complete');
  await expect(openCard.locator('.status-label')).toHaveText('PR open');
  await expect(openCard.locator('.pr-number use')).toHaveAttribute(
    'href',
    '#i-pr',
  );
  const green = await openCard
    .locator('.status')
    .evaluate((el) => getComputedStyle(el).color);
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: { id: 'demo-complete', pullState: 'merged', reopened: true },
    },
  });
  await expect(openCard.locator('.status-label')).toHaveText('PR merged');
  await expect(openCard.locator('.status')).toHaveCSS('color', green);
  await expect(openCard.locator('.pr-number .lucide-git-merge')).toBeVisible();
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: {
        id: 'demo-complete',
        pullState: 'merged',
        autoResolve: { state: 'resolved', reason: 'merge' },
      },
    },
  });
  await page.locator('#lane-resolved .column-toggle').click();
  const card = taskCard(page, 'demo-complete');
  await expect(card.locator('.status-label')).toHaveText('PR merged');
  await expect(card.locator('.pr-number .lucide-git-merge')).toBeVisible();
  await page.locator('#status-trigger').click();
  await page.locator('#all-statuses').uncheck();
  await page.locator('#status-merged').check();
  await expect(page.locator('#status-result-count')).toHaveText('1 task shown');
  await page.locator('#done-status').click();
  await page.locator('#list-view-button').click();
  await expect(page.locator('#list-view .list-entry')).toHaveCount(1);
  await expect(page.locator('#list-view .status-label')).toHaveText(
    'PR merged',
  );
});

test('shows fresh syncs as Synced now and older syncs with their time', async ({
  page,
  request,
}) => {
  await openBoard(page);
  await expect(page.locator('#sync-status')).toHaveText('Synced now');
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: { board: { lastSync: Date.now() - 60000 } },
  });
  await expect(page.locator('#sync-status')).toHaveText(/^Synced at /);
  await page.locator('#refresh').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced now');
});

test('keeps grouped controls reachable on mobile in light and dark themes', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['light', 'dark']) {
    await request.post(`${fixtureUrl}/__fixture/update`, {
      data: { preferences: { 'jab-theme': theme } },
    });
    await openBoard(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.locator('#status-trigger').click();
    await expect(page.locator('#instance-filter')).toBeVisible();
    await expect(page.locator('#done-status')).toBeInViewport();
    const bounds = await page.locator('#status-panel').boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
    await page.keyboard.press('Escape');
    await expect(page.locator('#status-trigger')).toBeFocused();
    await page.locator('#display-settings summary').click();
    await expect(page.locator('#task-sort')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#display-settings summary')).toBeFocused();
    await page.keyboard.press('/');
    await expect(page.locator('#search')).toBeFocused();
  }
});

test('dismisses native select pickers before their surrounding panels', async ({
  page,
}) => {
  await openBoard(page);
  await page.locator('#display-settings summary').click();
  await page.locator('#task-sort').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#task-sort')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#task-sort')).not.toBeVisible();
  await page.locator('#status-trigger').click();
  await page.locator('#instance-filter').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#status-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#status-panel')).not.toBeVisible();
});

test('wraps card actions without hiding activity on narrow columns', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  const card = taskCard(page, 'demo-complete');
  const status = card.locator('.status-label');
  await expect(status).toHaveText('PR open');
  const statusBounds = await status.boundingBox();
  expect(statusBounds!.width).toBeGreaterThan(30);
  const actionsBounds = await card.locator('.card-actions').boundingBox();
  const footerBounds = await card.locator('.card-footer').boundingBox();
  expect(actionsBounds!.x).toBeGreaterThanOrEqual(footerBounds!.x);
  expect(actionsBounds!.x + actionsBounds!.width).toBeLessThanOrEqual(
    footerBounds!.x + footerBounds!.width,
  );
  expect(actionsBounds!.y).toBeGreaterThan(statusBounds!.y);
});

test('shows attached chats in a count popover on the parent card and list row', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: { task: { id: 'demo-running', attachedParentId: 'demo-waiting' } },
  });
  await page.goto('/');
  const badge = page.getByRole('button', { name: '1 child thread · Running' });
  await expect(page.locator('#task-total')).toHaveText(/^4 tasks/);
  await expect(taskCard(page, 'demo-running')).toHaveCount(0);
  await badge.click();
  const link = page.locator('.thread-row');
  await expect(link).toBeVisible();
  await expect(link).toContainText('Improve keyboard navigation');
  await expect(link).toHaveAttribute('href', /demo-running/);
  await page.keyboard.press('Escape');
  await expect(link).toBeHidden();
  await page.locator('#list-view-button').click();
  await badge.click();
  await expect(link).toBeVisible();
  await page.getByRole('button', { name: 'Close child threads' }).click();
  await expect(link).toBeHidden();
});

test('hides orphan tasks until enabled and attaches them when their parent appears', async ({
  page,
  request,
}) => {
  const attach = (attachedParentId: string) =>
    request.post(`${fixtureUrl}/__fixture/update`, {
      data: { task: { id: 'demo-running', attachedParentId } },
    });
  await attach('missing');
  await page.goto('/');
  const count = page.locator('#task-total');
  await expect(count).toHaveText(/^4 tasks/);
  await page.locator('#status-trigger').click();
  await page.getByLabel('Orphan Tasks').check();
  await expect(count).toHaveText(/^5 tasks/);
  await page.locator('#reset-all-filters').click();
  await expect(count).toHaveText(/^4 tasks/);
  await page.getByLabel('Orphan Tasks').check();
  await page.locator('#done-status').click();
  await attach('demo-waiting');
  await expect(count).toHaveText(/^4 tasks/);
  await expect(page.locator('.thread-badge:visible')).toBeVisible();
});

test('copies a native Codex link from either tab and resets on task changes', async ({
  page,
  request,
}) => {
  const thread = '019472b3-d172-7b6e-9af0-42a50db4f2d0';
  const native = 'codex://threads/' + thread;
  await request.post(fixtureUrl + '/__fixture/update', {
    data: {
      task: { id: 'demo-running', openUrl: 'jab://work/threads/' + thread },
    },
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text;
        },
      },
    });
  });
  await openBoard(page);
  await cardAction(page, 'demo-running', 'Open details');
  const copy = page.getByRole('button', { name: 'Copy Codex link' });
  await copy.click();
  await expect(page.locator('body')).toHaveAttribute('data-copied', native);
  await expect(copy).toHaveText(/Link copied/);
  await expect(page.locator('#detail-open-codex')).toHaveAttribute(
    'href',
    /jab%3A%2F%2Fwork/,
  );
  await page.keyboard.press('Escape');
  await cardAction(page, 'demo-complete', 'Open details');
  await expect(copy).toHaveCount(0);
  await request.post(fixtureUrl + '/__fixture/update', {
    data: {
      task: {
        id: 'demo-complete',
        openUrl: 'codex://threads/019472b3-d172-7b6e-9af0-42a50db4f2d1',
      },
    },
  });
  await page.locator('#chat-tab').click();
  await expect(copy).toHaveText('Copy Codex link');
  await copy.press('Enter');
  await expect(page.locator('body')).toHaveAttribute(
    'data-copied',
    'codex://threads/019472b3-d172-7b6e-9af0-42a50db4f2d1',
  );
  await expect(copy).toHaveText('Copy Codex link');
  await request.post(fixtureUrl + '/__fixture/update', {
    data: { task: { id: 'demo-complete', openUrl: null } },
  });
  await expect(copy).toHaveCount(0);
});

test('offers a selected link when clipboard access fails', async ({
  page,
  request,
}) => {
  const native = 'codex://threads/019472b3-d172-7b6e-9af0-42a50db4f2d0';
  await request.post(fixtureUrl + '/__fixture/update', {
    data: { task: { id: 'demo-running', openUrl: native } },
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async () => {
          throw new DOMException('Denied', 'NotAllowedError');
        },
      },
    });
  });
  await page.setViewportSize({ width: 320, height: 568 });
  await openBoard(page);
  await cardAction(page, 'demo-running', 'Open details');
  const copy = page.getByRole('button', { name: 'Copy Codex link' });
  await copy.click();
  const field = page.getByRole('textbox', { name: 'Codex deep link' });
  await expect(field).toBeFocused();
  expect(
    await field.evaluate((el: HTMLTextAreaElement) =>
      el.value.slice(el.selectionStart, el.selectionEnd),
    ),
  ).toBe(native);
  await page.locator('#detail-link-pr').click();
  await expect(page.locator('#link-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#link-dialog')).toBeHidden();
  await expect(field).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(copy).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#detail-dialog')).toBeHidden();
});

test('generated chats use independent defaults and an icon-only origin filter', async ({
  page,
  request,
}) => {
  await openBoard(page);
  await page.locator('#settings').click();
  await page.locator('#show-generated').check();
  await page.locator('#tab-auto').click();
  await expect(page.locator('#auto-resolve-enabled')).not.toBeChecked();
  await expect(page.locator('#generated-enabled')).toBeChecked();
  const preview = page.locator('#auto .summary');
  await expect(preview).not.toContainText(/45 sec|45 min/);
  const running = page.locator('#keep-running-open');
  await expect(running).not.toBeChecked();
  await running.check();
  await expect(
    preview.locator('.rule-outcome').filter({ hasText: 'running' }),
  ).toContainText('Stays open');
  await running.uncheck();
  await page.locator('#generated-delay').fill('12');
  await expect(preview).toContainText('Resolves in 12s');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#settings-dialog')).not.toBeVisible();
  const result = await request.get(`${fixtureUrl}/__fixture/state`);
  expect((await result.json()).board.autoResolve).toMatchObject({
    enabled: false,
    showGenerated: true,
    generatedEnabled: true,
    generatedDelaySeconds: 12,
    keepRunningOpen: false,
    keepFailedOpen: true,
    keepWaitingOpen: true,
  });
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: {
        id: 'demo-running',
        codexGenerated: true,
        autoResolve: {
          state: 'pending',
          deadline: Date.now() + 12000,
          delayMs: 12000,
          turnId: 'running-countdown',
        },
      },
    },
  });
  const card = taskCard(page, 'demo-running');
  await expect(card.locator('.running-time')).toBeVisible();
  await expect(card.locator('.auto-resolve-panel')).toBeVisible();
  const icon = card.getByRole('button', { name: 'Codex-generated chat' });
  await expect(icon).toHaveText('');
  await expect(card.locator('.task-auto-icon')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await icon.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Codex-generated chat');
  await page.locator('#status-trigger').click();
  await page
    .getByRole('button', { name: 'Codex-generated', exact: true })
    .click();
  await expect(page.locator('#board .task-card')).toHaveCount(1);
  await expect(card).toBeVisible();
});
