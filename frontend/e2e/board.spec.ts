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

test('preserves search when clearing a project and switching to List', async ({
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
  const picker = page.locator('#project-trigger');
  await expect(page.locator('.project-nav')).toBeHidden();
  await expect(picker).toHaveText('All projects');
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  const projects = page.getByRole('navigation', { name: 'Projects' });
  const all = projects.getByRole('button', { name: 'All projects' });
  await expect(all).toHaveAttribute('aria-current', 'page');
  await expect(all.locator('.count')).toHaveText('5');
  await projects
    .getByRole('button', { name: 'Demo Project', exact: true })
    .click();
  await expect(all).not.toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('/');
  await expect(page.locator('#search')).toBeFocused();
  await page.locator('#search').fill('keyboard');
  await expect(page.locator('#task-total')).toHaveText(/^0 tasks/);
  await expect(all.locator('.count')).toHaveText('1');
  await expect(picker).toHaveText('Demo Project');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.locator('.project-nav')).toBeHidden();
  await picker.click();
  await page.getByRole('menuitem', { name: 'All projects' }).click();
  await expect(picker).toHaveText('All projects');
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(all).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#search')).toHaveValue('keyboard');
  await expect(taskCard(page, 'demo-running')).toBeVisible();
  await expect(page.locator('#lane-later')).toBeVisible();
  await page.locator('#lane-later .column-toggle').click();
  await expect(page.locator('#lane-later .empty')).toContainText(
    'No matching tasks',
  );
  await expect(page.locator('#bulk-done-later')).not.toBeVisible();
  await page.locator('#list-view-button').click();
  await expect(page.locator('#list-view')).toBeVisible();
  await expect(page.locator('#list-view .list-entry')).toHaveCount(1);
});

test('keeps mixed Persian and English text left aligned in RTL reading order', async ({
  page,
  request,
}) => {
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: {
        id: 'demo-running',
        title: 'جست‌وجو در **JAB**',
        note: 'نسخهٔ ۲ را بررسی کنید.\nCheck the update.',
      },
    },
  });
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  const title = card.locator('.card-title-row h3');
  await expect(title).toHaveCSS('direction', 'rtl');
  // The final English word belongs to the left of the Persian words.
  const positions = await title.evaluate((heading) => {
    const range = document.createRange();
    range.selectNodeContents(
      heading.querySelector('.task-title-open')!.firstChild!,
    );
    return {
      headingLeft: heading.getBoundingClientRect().left,
      englishLeft: heading.querySelector('strong')!.getBoundingClientRect()
        .left,
      persian: range.getBoundingClientRect().left,
      english: heading.querySelector('strong')!.getBoundingClientRect().right,
    };
  });
  expect(Math.abs(positions.englishLeft - positions.headingLeft)).toBeLessThan(
    2,
  );
  expect(positions.english).toBeLessThanOrEqual(positions.persian + 1);
  const lines = await card.locator('.task-note p').evaluate((paragraph) => {
    const range = document.createRange();
    range.selectNodeContents(paragraph.firstChild!);
    const first = range.getBoundingClientRect();
    range.selectNodeContents(paragraph.lastChild!);
    const last = range.getBoundingClientRect();
    return { firstLeft: first.left, lastLeft: last.left };
  });
  expect(Math.abs(lines.firstLeft - lines.lastLeft)).toBeLessThan(2);
  await cardAction(page, 'demo-running', 'Edit note');
  const editor = card.getByRole('textbox', { name: 'Task note' });
  await expect(editor).toHaveCSS('direction', 'rtl');
  await editor.fill('Review JAB');
  await expect(editor).toHaveCSS('direction', 'ltr');
});

test('keeps direct task actions and inline editing stable through pushed snapshots', async ({
  page,
  request,
}) => {
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  const pulse = await card
    .locator('.status-dot')
    .evaluateHandle((dot) => dot.getAnimations()[0]);
  await expect(page.locator('#sync-status')).toHaveText('Synced now');
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      board: { lastSync: Date.now() - 60000 },
      task: { id: 'demo-running', note: 'Updated in the background.' },
    },
  });
  await expect(page.locator('#sync-status')).toHaveText(/^Synced at /);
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
  await expect(page.locator('#sync-status')).toHaveText('Synced now');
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
  expect(
    await card
      .locator('.status-dot')
      .evaluate(
        (dot, original) =>
          Boolean(original) && dot.getAnimations()[0] === original,
        pulse,
      ),
  ).toBe(true);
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

test('reuses saved requests until a new turn syncs while details are closed', async ({
  page,
  request,
}) => {
  const id = 'demo-running';
  const content = page.locator('#detail-content');
  const open = () => cardAction(page, id, 'Open details');
  const close = () =>
    page.getByRole('button', { name: 'Close task details' }).click();
  let reads = 0;
  let prompt = 'Check keyboard navigation.';
  await page.route('**/api/chats/demo-running', async (route) => {
    reads++;
    await route.fulfill({
      json: { messages: [{ role: 'You', text: prompt }] },
    });
  });
  await openBoard(page);
  await open();
  await expect(content).toContainText(prompt);
  // Development Strict Mode may cancel and restart the initial read.
  reads = 0;
  await close();

  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: { task: { id, title: 'Review keyboard navigation' } },
  });
  await expect(taskCard(page, id)).toContainText('Review keyboard navigation');
  await open();
  await expect(content).toContainText(prompt);
  await close();
  expect(reads).toBe(0);

  prompt = 'Also test the Escape key.';
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: {
      task: {
        id,
        title: 'Test keyboard shortcuts',
        turn: { id: 'follow-up', startedAt: Date.now() },
        userMessageCount: 2,
      },
    },
  });
  await expect(taskCard(page, id)).toContainText('Test keyboard shortcuts');
  expect(reads).toBe(0);
  await open();
  await expect(content).toContainText(prompt);
  expect(reads).toBe(1);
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

test('keeps the toolbar, headings and footer in view as columns scroll independently', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await openBoard(page);
  const history = page.getByRole('button', { name: 'Load previous 7 days' });
  await expect(history).toBeInViewport({ ratio: 1 });
  await page.locator('#lane-later .column-toggle').click();
  await expect(taskCard(page, 'demo-later')).toBeInViewport();
  const positions = () =>
    page
      .locator('.board-controls, .lane-header, #later .task-card')
      .evaluateAll((elements) =>
        elements.map((el) => el.getBoundingClientRect().top),
      );
  const initial = await positions();
  const cards = page.locator('#lane-open-body');
  await cards.hover();
  await page.mouse.wheel(0, 400);
  await expect
    .poll(() => cards.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  expect(await positions()).toEqual(initial);
  await expect(history).toBeInViewport({ ratio: 1 });

  await page.locator('#search').fill('keyboard');
  await expect(history).toBeInViewport({ ratio: 1 });
  const bottomGaps = () =>
    page
      .locator('#lane-resolved, #load-more')
      .evaluateAll((elements) =>
        elements.map((el) => innerHeight - el.getBoundingClientRect().bottom),
      );
  const gaps = await bottomGaps();
  await page.setViewportSize({ width: 1280, height: 960 });
  await expect.poll(bottomGaps).toEqual(gaps);

  await history.click();
  await expect(history).toBeHidden();
  await expect(page.locator('#today-only')).not.toBeChecked();
});

test('loads task date history on Done and keeps the selected range in List', async ({
  page,
}) => {
  const start = new Date();
  await page.clock.setFixedTime(start);
  start.setDate(start.getDate() - 6);
  const history: unknown[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/history/more'))
      history.push([request.method(), request.postDataJSON()]);
  });
  await openBoard(page);
  await page.locator('#lane-resolved .column-toggle').click();
  await expect(taskCard(page, 'demo-resolved')).toBeVisible();

  const filters = page.locator('#status-trigger');
  await filters.click();
  await page.locator('#date-row').click();
  const week = page.getByRole('button', { name: 'Last 7 days', exact: true });
  const done = page.locator('#done-status');
  await week.press('Space');
  await expect(week).toHaveAttribute('aria-pressed', 'true');
  await expect(done).toBeInViewport();
  expect(history).toHaveLength(0);
  await done.press('Enter');
  await expect(filters).toBeFocused();
  await expect(taskCard(page, 'demo-history')).toBeVisible();

  await page.locator('#list-view-button').click();
  await expect(page.locator('#list-view')).toContainText(
    'Review archived shortcuts',
  );
  await page.locator('#edit-dates').click();
  await expect(week).toHaveAttribute('aria-pressed', 'true');
  await done.click();
  await expect(done).toBeHidden();
  expect(history).toEqual([
    ['POST', { since: start.toLocaleDateString('sv-SE') }],
  ]);
});

test('reorders pinned projects in the shared menu and restores shortcuts after reload', async ({
  page,
  request,
}) => {
  const names = [
    'Atlas',
    'Design Kit',
    'Workbench',
    'Portal',
    'Studio',
    'Library',
    'Mobile',
    'Gateway',
    'Sandbox',
  ];
  await page.route('**/api/projects?*', (route) =>
    route.fulfill({
      json: names.map((name, index) => ({
        name,
        path: '/workspace/' + index,
        projectOpenUrl: 'codex://project/' + index,
        lastUsed: names.length - index - 1,
      })),
    }),
  );
  await page.setViewportSize({ width: 390, height: 760 });
  await openBoard(page);
  const footer = page.locator('.board-footer');
  const more = footer.getByRole('button', { name: 'Manage project shortcuts' });
  const pins = footer.locator('[data-pinned=true]');
  const row = footer.locator('.recent-scroll');
  const menu = page.getByRole('dialog', { name: 'Project shortcuts' });
  const search = menu.getByRole('textbox');
  await expect(row.locator('.shortcut-open')).toHaveText(names.slice(0, -1));
  await row.hover();
  await page.mouse.wheel(0, 300);
  await expect
    .poll(() => row.evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(0);
  await expect(more).toBeInViewport({ ratio: 1 });

  await more.click();
  await expect(search).toBeFocused();
  await search.fill('sand');
  await search.press('Enter');
  await search.clear();
  await menu.getByRole('checkbox', { name: 'Design Kit' }).click();
  await menu.getByRole('checkbox', { name: 'Workbench' }).click();
  await expect(pins).toHaveText(['Sandbox', 'Design Kit', 'Workbench']);

  const grip = (name: string) =>
    menu.getByRole('button', { name: 'Reorder ' + name });
  await grip('Workbench').dragTo(grip('Sandbox'));
  await expect(pins).toHaveText(['Workbench', 'Sandbox', 'Design Kit']);
  await grip('Design Kit').press('ArrowUp');
  await expect(grip('Design Kit')).toBeFocused();
  await expect(pins).toHaveText(['Workbench', 'Design Kit', 'Sandbox']);
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await expect
    .poll(async () => {
      const preferences = await (
        await request.get(fixtureUrl + '/api/preferences')
      ).json();
      return JSON.parse(preferences['jab-pinned-projects'] ?? '[]');
    })
    .toEqual([2, 1, 8].map((i) => ['demo', 'local', '/workspace/' + i]));

  await page.reload();
  await expect(pins).toHaveText(['Workbench', 'Design Kit', 'Sandbox']);
  await expect(row.locator('.shortcut-open')).toHaveCount(names.length);
  const launch = page.waitForRequest('**/api/open-codex');
  await pins.first().locator('.shortcut-open').click();
  expect((await launch).postDataJSON()).toEqual({ url: 'codex://project/2' });
  await expect(page.locator('#task-total')).toHaveText(/^5 tasks/);
  await more.click();
  await menu.getByRole('checkbox', { name: 'Sandbox' }).click();
  await menu.getByRole('button', { name: 'Done' }).click();
  await expect(row).not.toContainText('Sandbox');
});

test('hides the shortcuts without moving history and restores a closed pin', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await openBoard(page);
  const footer = page.locator('.board-footer');
  const toggle = footer.locator('#project-shortcuts-label');
  const row = footer.locator('.recent-scroll');
  const more = footer.getByRole('button', { name: 'Manage project shortcuts' });
  const pin = footer.locator('[data-pinned=true]');
  const launches: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/open-codex')) launches.push(req.url());
  });
  await more.click();
  await page.getByRole('checkbox', { name: 'Sample Tools' }).click();
  await page.keyboard.press('Escape');
  await expect(pin).toHaveText('Sample Tools');
  const bounds = await footer.boundingBox();
  await pin
    .getByRole('button', { name: 'Close Sample Tools shortcut' })
    .click();
  await expect(row).not.toContainText('Sample Tools');
  await page.locator('#toast-action').click();
  await expect(pin).toHaveText('Sample Tools');
  await pin.locator('.shortcut-open').press('Delete');
  await expect(row.locator('.shortcut-open')).toBeFocused();
  await toggle.click();
  await expect(row).toBeHidden();
  const folded = await footer.boundingBox();
  expect(folded?.height).toEqual(bounds?.height);
  expect(folded!.y).toBeCloseTo(bounds!.y, 0);
  await expect(footer.locator('#load-more')).toBeVisible();
  await expect
    .poll(
      async () =>
        (await (await request.get(fixtureUrl + '/api/preferences')).json())[
          'jab-hide-projects'
        ],
    )
    .toBe('true');
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(row).toBeVisible();
  await more.click();
  await page.getByRole('button', { name: 'Restore Sample Tools' }).click();
  await page.keyboard.press('Escape');
  await expect(pin).toHaveText('Sample Tools');
  expect(launches).toEqual([]);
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
  await request.post(`${fixtureUrl}/__fixture/update`, {
    data: { task: { id: 'demo-complete', codexGenerated: true } },
  });
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  await expect(card.locator('.task-runtime-bar')).toBeVisible();
  const linkedCard = taskCard(page, 'demo-complete');
  const prLink = linkedCard.locator('.pr-number');
  const actions = linkedCard.locator('.card-actions');
  const grip = linkedCard.locator('.card-drag-handle');
  const toggle = page.getByRole('switch', {
    name: 'Show card actions on hover',
  });
  await expect(actions).toHaveCSS('opacity', '0');
  await expect(prLink).toHaveCSS('opacity', '0');
  await expect(grip).toHaveCSS('opacity', '1');
  await expect(
    taskCard(page, 'demo-waiting').locator('.attention-strip'),
  ).toHaveCSS('opacity', '1');
  await expect(linkedCard.getByLabel('Codex-generated chat')).toHaveCSS(
    'opacity',
    '1',
  );
  await linkedCard.scrollIntoViewIfNeeded();
  const bounds = await linkedCard.boundingBox();
  await linkedCard.hover();
  await expect(actions).toHaveCSS('opacity', '1');
  await expect(prLink).toHaveCSS('opacity', '1');
  expect(await linkedCard.boundingBox()).toEqual(bounds);
  await page.locator('#settings').hover();
  await expect(actions).toHaveCSS('opacity', '0');
  await expect(prLink).toHaveCSS('opacity', '0');
  await grip.focus();
  await page.keyboard.press('Tab');
  await expect(actions).toHaveCSS('opacity', '1');
  await expect(prLink).toHaveCSS('opacity', '1');
  await page.locator('#settings').click();
  await toggle.uncheck();
  await page.locator('label:has(#theme-dark)').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('#cancel-settings').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');
  await page.locator('#settings').click();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await page.locator('label:has(#card-click-details)').click();
  await page.getByRole('radio', { name: 'Bottom edge' }).check();
  await page.locator('label:has(#theme-dark)').click();
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  await expect(page.locator('#settings-dialog')).not.toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(card.locator('.task-runtime-edge')).toBeVisible();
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
    'jab-hover-actions': 'false',
    'jab-runtime-indicator': 'edge',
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
  await page.locator('#settings').hover();
  await expect(actions).toHaveCSS('opacity', '1');
  await expect(prLink).toHaveCSS('opacity', '1');
  await expect(card.locator('.task-runtime-edge')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(card.locator('.card-actions .open-codex-link')).toBeVisible();
  await expect(card.locator('.card-actions .open-details-button')).toHaveCount(
    0,
  );
});

test('respects reduced motion for Aurora and Bottom edge', async ({ page }) => {
  await openBoard(page);
  await page.locator('#settings').click();
  await page.getByRole('radio', { name: 'Aurora' }).check();
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  await expect(page.locator('#settings-dialog')).toBeHidden();
  await page.reload();

  const card = taskCard(page, 'demo-running');
  const aurora = card.locator('.task-runtime-aurora');
  const canvas = aurora.locator('canvas');
  await expect(canvas).toBeVisible();
  if (
    await page.evaluate(
      () => !!document.createElement('canvas').getContext('webgl'),
    )
  ) {
    const sample = () =>
      canvas.evaluate((el: HTMLCanvasElement) => {
        const ctx = el.getContext('2d')!;
        return Array.from(
          ctx.getImageData(el.width / 2, el.height / 2, 1, 1).data,
        );
      });
    await expect.poll(async () => (await sample())[3]).toBe(255);
    const first = await sample();
    await expect.poll(sample).not.toEqual(first);
  }

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(canvas).toBeHidden();
  await expect(aurora).toBeVisible();
  await page.locator('#settings').click();
  await page.getByRole('radio', { name: 'Bottom edge' }).check();
  await page
    .getByRole('button', { name: 'Save settings', exact: true })
    .click();
  const edge = card.locator('.task-runtime-edge');
  await expect(edge).toBeVisible();
  const animations = () =>
    edge.evaluate((el) => el.getAnimations({ subtree: true }).length);
  expect(await animations()).toBe(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(animations).toBeGreaterThan(0);
});

test('settings sidebar navigation and validation reveal invalid fields across sections', async ({
  page,
}) => {
  await openBoard(page);
  await page.locator('#settings').click();
  const save = page.getByRole('button', { name: 'Save settings' });
  await expect(save).toBeDisabled();
  await expect(page.locator('#tab-updates')).toHaveCount(0);
  await page.locator('#tab-general').press('ArrowDown');
  await expect(page.locator('#tab-auto')).toBeFocused();
  await page.locator('#your-rules summary').click();
  const delay = page.locator('#auto-resolve-delay');
  await delay.fill('3601');
  await page.locator('#tab-instances').click();
  await page.locator('#add-agent').click();
  await page
    .locator('#agent-setup')
    .getByRole('button', { name: /Codex/ })
    .click();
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
  const cancel = card.getByRole('button', { name: /^Cancel auto-resolve:/ });
  await page.mouse.move(0, 0);
  await expect(card.locator('.card-actions')).toHaveCSS('opacity', '0');
  await expect(cancel).toHaveCSS('opacity', '1');
  await cancel.click();
  await expect(card.locator('.auto-resolve-panel')).toHaveCount(0);
  await expect(card).toBeVisible();
});

test('drops a card in the gap beside the nearest column and persists the move', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1550, height: 850 });
  await openBoard(page);
  await page.locator('#display-settings summary').click();
  await page.locator('#expand-columns').click();
  await expect(page.locator('.column-collapsed')).toHaveCount(0);
  await page.locator('#display-settings summary').click();

  const open = page.locator('#lane-open');
  const later = page.locator('#lane-later');
  const card = taskCard(page, 'demo-later');
  await card.locator('.card-drag-handle').hover();
  const left = await open.boundingBox();
  const right = await later.boundingBox();
  if (!left || !right) throw new Error('Missing fixture columns');
  const edge = left.x + left.width;
  const x = edge + (right.x - edge) / 3;
  const y = left.y + 160;
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 8 });
  await expect(open).toHaveClass(/card-drop-target/);
  await page.mouse.up();
  await expect(open.locator(card)).toBeVisible();
  await page.reload();
  await expect(open.locator(card)).toBeVisible();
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
  await expect(handle).toHaveCSS('opacity', '1');
  await expect(page.locator('.card-is-dragging .card-actions')).toHaveCSS(
    'opacity',
    '0',
  );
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

test('requires confirmation for suggested PRs and allows restoring automatic matching', async ({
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
  await page.locator('#detail-link-pr').click();
  await page.locator('#auto-link').click();
  await expect(page.locator('#detail-link-pr')).toContainText(
    'Link a pull request',
  );
});

test('adds and removes a custom Codex instance through settings', async ({
  page,
}) => {
  await openBoard(page);
  await page.locator('#settings').click();
  await page.locator('#tab-instances').click();
  await page.locator('#add-agent').click();
  await page
    .locator('#agent-setup')
    .getByRole('button', { name: /Codex/ })
    .click();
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
    name: 'Remove instance Codex · Secondary Codex',
    exact: true,
  });
  await remove.click();
  const undo = page
    .locator('#instances')
    .getByRole('button', { name: 'Undo removal of Codex · Secondary Codex' });
  await expect(undo).toBeFocused();
  await undo.press('Enter');
  await expect(remove).toBeFocused();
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

test('preserves IME composition and keyboard navigation after canceling a rename', async ({
  page,
}) => {
  await openBoard(page);
  const card = taskCard(page, 'demo-running');
  await expect(card.locator('.card-more-trigger, [role="menu"]')).toHaveCount(
    0,
  );
  const rename = card.getByRole('button', { name: /^Rename task:/ });
  await rename.click();
  const input = card.getByRole('textbox', { name: 'Task title', exact: true });
  await input.fill('Draft composed title');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(input).toHaveValue('Draft composed title');
  await input.press('Escape');
  await expect(card.locator('h3')).toHaveText('Improve keyboard navigation');
  await expect(rename).toBeFocused();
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
  await page.locator('#done-status').click();
  await page.reload();
  await expect(page.locator('#active-status-filters')).toBeVisible();
  await page.locator('#status-trigger').click();
  await expect(page.locator('#status-pr')).toBeChecked();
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
});

test('keeps mobile navigation, filters and card actions reachable on a narrow board', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  const cards = page.locator('#lane-open-body');
  await cards.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect
    .poll(() => cards.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await expect(page.locator('#mobile-menu')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#refresh')).toBeHidden();
  await page.locator('#display-settings summary').click();
  await expect(page.locator('#refresh')).toBeInViewport({ ratio: 1 });
  const refresh = page.waitForRequest('**/api/refresh');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await refresh;
  await expect(page.locator('#sync-status')).toHaveText('Synced now');
  await page.keyboard.press('Escape');
  await page.locator('#mobile-menu').click();
  await expect(page.locator('#rail')).toHaveAttribute('aria-modal', 'true');
  await expect(page.locator('.project-nav')).toBeVisible();
  await expect(page.locator('#go-to-project')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#mobile-menu')).toBeFocused();
  await expect(page.locator('#rail')).not.toHaveClass(/open/);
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
  await page.locator('#status-trigger').click();
  await expect(page.locator('#instance-filter')).toBeVisible();
  await expect(page.locator('#done-status')).toBeInViewport();
  const bounds = await page.locator('#status-panel').boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.locator('#instance-filter').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#status-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#status-trigger')).toBeFocused();
  await page.locator('#display-settings summary').click();
  await expect(page.locator('#task-sort')).toBeVisible();
  await page.locator('#task-sort').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#task-sort')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#display-settings summary')).toBeFocused();
});

test('shows an orphan under its newly loaded parent in board and list views', async ({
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
  const badge = page.getByRole('button', { name: '1 child thread · Running' });
  await expect(taskCard(page, 'demo-running')).toHaveCount(0);
  await expect(badge).toHaveCSS('opacity', '1');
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

test('copies native chat links from either tab and resets on task changes', async ({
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
  for (const [harness, name, chatLink] of [
    ['opencode', 'OpenCode', 'opencode://session/ses_demo'],
    [
      'cursor',
      'Cursor',
      'cursor://anysphere.cursor-deeplink/agent?id=' + thread,
    ],
  ]) {
    await request.post(fixtureUrl + '/__fixture/update', {
      data: {
        task: {
          id: 'demo-complete',
          harness,
          openUrl: 'jab-agent:demo-complete',
          chatLink,
        },
      },
    });
    const button = page.getByRole('button', { name: 'Copy ' + name + ' link' });
    await button.click();
    await expect(page.locator('body')).toHaveAttribute('data-copied', chatLink);
    await expect(button).toHaveText(/Link copied/);
  }
  await request.post(fixtureUrl + '/__fixture/update', {
    data: { task: { id: 'demo-complete', openUrl: null } },
  });
  await expect(page.getByRole('button', { name: /Copy .* link/ })).toHaveCount(
    0,
  );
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

test('windows long columns while retaining an active editor and drag across scrolls', async ({
  page,
  request,
}) => {
  const { board } = await (
    await request.get(fixtureUrl + '/__fixture/state')
  ).json();
  const tasks = Array.from({ length: 100 }, (_, index) => ({
    ...board.tasks[1],
    id: 'window-' + index,
    threadId: 'window-' + index,
    title: 'Review navigation ' + index,
    note: index % 2 ? 'Verify keyboard access and mouse input. '.repeat(5) : '',
  }));
  await request.post(fixtureUrl + '/__fixture/update', {
    data: { board: { tasks } },
  });
  await page.goto('/');
  const lane = page.locator('#lane-open');
  const first = taskCard(page, 'window-0');
  const last = taskCard(page, 'window-99');
  const cards = lane.locator('.column-body');
  const end = () => cards.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const start = () => cards.evaluate((el) => el.scrollTo(0, 0));
  await expect(lane.locator('.lane-count')).toHaveText('100');
  await expect(last).toHaveCount(0);
  await expect(first).toBeInViewport();
  await first.locator('[data-rename]').click();
  const title = first.getByRole('textbox', { name: 'Task title' });
  await title.fill('Unsaved new title');
  await end();
  await expect(last).toBeInViewport();
  await expect(title).toHaveValue('Unsaved new title');
  await expect(title).toBeFocused();
  await start();
  await expect(first).toBeInViewport();
  const toggle = lane.locator('.project-collapse');
  await toggle.click();
  await expect(title).toBeHidden();
  await toggle.click();
  await expect(title).toHaveValue('Unsaved new title');
  await lane.locator('.column-toggle').click();
  await expect(title).toBeHidden();
  await lane.locator('.column-toggle').click();
  await expect(title).toHaveValue('Unsaved new title');
  await page.getByRole('button', { name: 'Daily briefing' }).click();
  await expect(lane).toBeHidden();
  await page.getByRole('button', { name: 'Task board' }).click();
  await expect(title).toHaveValue('Unsaved new title');
  await title.press('Escape');
  await expect(first.locator('[data-rename]')).toBeFocused();
  await first.locator('.card-drag-handle').press('Enter');
  await expect(first).toHaveClass(/card-is-dragging/);
  await end();
  await expect(last).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(lane.locator('.card-drag-handle').first()).toBeFocused();
  await start();
  await expect(first).toBeInViewport();
  await expect(last).toHaveCount(0);
  await toggle.click();
  await expect(first).toHaveCount(0);
  await toggle.click();
  await expect(first).toBeInViewport();
});
