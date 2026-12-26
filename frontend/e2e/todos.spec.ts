import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:4199/__fixture/';
const instances = [
  { id: 'demo', name: 'Personal', enabled: true, custom: false },
  { id: 'work', name: 'Work', enabled: true, custom: false },
];

async function openTodos(page: Page) {
  await page.goto('/');
  const lane = page.locator('#lane-todo');
  await expect(lane).toBeVisible();
  await expect(page.locator('#rail [aria-label="Todos"]')).toHaveCount(0);
  return lane;
}

test.beforeEach(async ({ request }) => {
  await request.post(fixture + 'reset');
  await request.post(fixture + 'update', { data: { board: { instances } } });
});

test('a saved Todo stays private until opened and becomes one correctly routed chat', async ({
  page,
  request,
}) => {
  await page.route('**/api/briefing/models', async (route) => {
    const { instanceId } = route.request().postDataJSON();
    const response = await route.fetch();
    const { models } = await response.json();
    const slug = instanceId === 'work' ? 'demo-large' : 'demo-small';
    await route.fulfill({
      json: {
        models: models.filter((model: { slug: string }) => model.slug === slug),
      },
    });
  });
  await page.emulateMedia({ colorScheme: 'light' });
  const lane = await openTodos(page);
  const dialog = page.locator('.todo-dialog');
  const task = 'Fix the "Share" command.\nCheck it with a Unicode name → café.';
  const note = 'Show the result at the next review.';
  const cwd = '/workspace/sample-tools';
  await lane.getByRole('button', { name: 'New Todo' }).click();
  const model = dialog.getByRole('combobox', { name: 'Model', exact: true });
  await expect(model).toHaveValue('');
  const effort = dialog.getByRole('combobox', { name: 'Reasoning effort' });
  await expect(effort).toHaveValue('');
  await effort.selectOption('high');
  await model.selectOption('demo-small');
  await expect(effort).toHaveValue('');
  await expect(effort.locator('option[value="high"]')).toHaveCount(0);
  await effort.selectOption('low');
  await dialog
    .getByRole('combobox', { name: 'Codex instance' })
    .selectOption('work');
  await expect(model).toHaveValue('');
  await expect(effort).toHaveValue('');
  await model.selectOption('demo-large');
  await effort.selectOption('high');
  await expect(model.locator('option[value="demo-small"]')).toHaveCount(0);
  const project = dialog.getByRole('combobox', {
    name: 'Project',
    exact: true,
  });
  await project.selectOption(cwd);
  await expect(project.locator('option').last()).toHaveText('Browse folder…');
  await dialog.getByLabel('Title').fill('Review the share command');
  const field = dialog.getByLabel('Prompt');
  await field.fill(task);
  await field.selectText();
  await field.press('ArrowLeft');
  await field.pressSequentially('$keyboard');
  await expect(
    dialog.getByRole('option', { name: /accessibility/ }),
  ).toBeVisible();
  await field.press('Enter');
  await expect(field).toBeFocused();
  await field.press('ArrowLeft');
  await field.pressSequentially(' $');
  await expect(dialog.getByRole('listbox')).toBeVisible();
  await field.press('Escape');
  await expect(dialog.getByRole('listbox')).toBeHidden();
  await field.press('Backspace');
  await field.press('$');
  await expect(dialog.getByRole('listbox')).toBeVisible();
  await field.press('ArrowUp');
  await expect(
    dialog.getByRole('option', { name: /write-tests/ }),
  ).toHaveAttribute('aria-selected', 'true');
  await field.pressSequentially('wt');
  const suggestions = dialog.getByRole('listbox').getByRole('option');
  await expect(suggestions.first()).toHaveAccessibleName(/write-tests/);
  await expect(suggestions.first()).toHaveAttribute('aria-selected', 'true');
  await dialog.getByRole('option', { name: /write-tests/ }).click();
  await expect(field).toBeFocused();
  const prompt = '$accessibility $write-tests ' + task;
  await dialog.getByRole('textbox', { name: 'Note', exact: true }).fill(note);
  await page.keyboard.press('Escape');
  const confirmation = page.getByRole('alertdialog', {
    name: 'Discard changes?',
  });
  const keep = confirmation.getByRole('button', { name: 'Keep editing' });
  await expect(keep).toBeFocused();
  await expect(dialog.locator('footer')).toContainText('Save Todo');
  await page.keyboard.press('Escape');
  await expect(
    dialog.getByRole('textbox', { name: 'Note', exact: true }),
  ).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(keep).toBeFocused();
  if (process.env.JAB_CAPTURE_DISCARD) {
    await page.setViewportSize({ width: 960, height: 980 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: 'docs/images/todo-discard-' + colorScheme + '.png',
        animations: 'disabled',
      });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }
  await keep.click();
  await expect(dialog.getByLabel('Prompt')).toHaveValue(prompt);
  if (process.env.JAB_CAPTURE_TODOS) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await effort.click();
    await expect(model).toHaveValue('demo-large');
    await dialog.screenshot({
      path: 'docs/images/todo-editor.png',
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
  }
  await dialog.getByRole('button', { name: 'Save Todo' }).click();
  await expect(lane.getByText('Review the share command')).toBeVisible();
  const saved = await (await request.get(fixture + 'state')).json();
  expect(saved.board.drafts).toHaveLength(1);
  const [draft] = saved.board.drafts;
  expect(draft).toMatchObject({
    instanceId: 'work',
    model: 'demo-large',
    reasoning: 'high',
    cwd,
    note,
    status: 'draft',
  });
  expect(draft).not.toHaveProperty('skills');
  expect(draft).not.toHaveProperty('prompt');
  expect(draft).not.toHaveProperty('preview');
  expect(saved.board.tasks).toHaveLength(5);

  const toggle = lane.locator('.column-toggle');
  const layoutSaved = page.waitForResponse(
    (r) =>
      r.url().endsWith('/api/column-layout') && r.request().method() === 'POST',
  );
  await toggle.click();
  await layoutSaved;
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await lane.getByRole('button', { name: 'New Todo' }).click();
  await expect(dialog.getByLabel('Codex instance')).toHaveValue('work');
  await expect(project).toHaveValue(cwd);
  await expect(model).toHaveValue('demo-large');
  await expect(effort).toHaveValue('high');
  await expect(field).toHaveValue('');
  await expect(dialog.getByLabel('Title')).toHaveValue('');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await lane.getByRole('button', { name: /Edit Todo/ }).click();
  await expect(dialog.getByLabel('Prompt')).toHaveValue(prompt);
  await expect(
    dialog.getByRole('combobox', { name: 'Codex instance' }),
  ).toHaveValue('work');
  await expect(
    dialog.getByRole('combobox', { name: 'Project', exact: true }),
  ).toHaveValue(cwd);
  await expect(model).toHaveValue('demo-large');
  await expect(effort).toHaveValue('high');
  await field.fill('$accessibility ' + task);
  await dialog.getByLabel('Title').fill('Fix sharing');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(lane.getByText('Fix sharing')).toBeVisible();
  const detail = await request.post('/api/todo/detail', {
    data: { id: draft.id },
  });
  expect(await detail.json()).toMatchObject({
    skills: [
      {
        name: 'accessibility',
        path: '/workspace/skills/accessibility/SKILL.md',
      },
    ],
  });
  await request.post(fixture + 'delay', {
    data: { path: '/api/todo', ms: 250 },
  });
  await lane.getByRole('button', { name: /Start in Codex/ }).dblclick();
  const card = page.locator(`[data-highlight-key="chat:${draft.id}"]`).first();
  await expect(card).toContainText('Fix sharing');
  await expect(card).toContainText(note);
  const { calls, board } = await (await request.get(fixture + 'state')).json();
  expect(board.drafts).toEqual([]);
  expect(board.tasks).toHaveLength(6);
  expect(board.tasks.at(-1)).toMatchObject({
    id: draft.id,
    instanceId: 'work',
    cwd,
    openUrl: expect.stringMatching(/^jab:\/\/work\/threads\//),
  });
  expect(
    calls.filter(
      (call: { data: { action?: string } }) => call.data.action === 'send',
    ),
  ).toEqual([
    expect.objectContaining({ data: { id: draft.id, action: 'send' } }),
  ]);
});

test('skill suggestions follow the prompt caret without moving the Todo dialog', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1180, height: 840 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const lane = await openTodos(page);
  await lane.getByRole('button', { name: 'New Todo' }).click();
  const dialog = page.locator('.todo-dialog');
  await dialog
    .getByLabel('Project', { exact: true })
    .selectOption('/workspace/sample-tools');
  await dialog.getByLabel('Title').fill('Review the share menu');
  const field = dialog.getByLabel('Prompt');
  const list = dialog.getByRole('listbox', { name: 'Skills' });
  const prefix = 'Check the share menu with ';
  await field.fill(prefix);
  const formBounds = await dialog.boundingBox();
  const promptBounds = (await field.boundingBox())!;
  await field.press('$');
  await expect(list).toBeVisible();
  await expect(field).toBeFocused();
  expect(await dialog.boundingBox()).toEqual(formBounds);
  expect(await field.boundingBox()).toEqual(promptBounds);
  const initial = (await list.boundingBox())!;
  expect(initial.y).toBeGreaterThan(promptBounds.y);
  expect(initial.y).toBeLessThan(promptBounds.y + promptBounds.height);
  if (process.env.JAB_CAPTURE_SKILLS) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await dialog.screenshot({
        path: 'docs/images/todo-skills-' + colorScheme + '.png',
        animations: 'disabled',
      });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }

  await field.pressSequentially('design');
  await expect(list.getByRole('option')).toHaveCount(1);
  const filtered = (await list.boundingBox())!;
  expect(filtered.x).toBeGreaterThan(initial.x);
  expect(await dialog.boundingBox()).toEqual(formBounds);
  await field.press('ArrowLeft');
  await expect
    .poll(async () => (await list.boundingBox())?.x)
    .toBeLessThan(filtered.x);
  await field.press('Tab');
  await expect(field).toHaveValue(prefix + '$design-review ');
  await expect(list).toBeHidden();
  expect(await field.boundingBox()).toEqual(promptBounds);

  // Edit an attached mention in place without retaining its old suffix.
  for (let i = 0; i < 'review '.length; i++) await field.press('ArrowLeft');
  await field.press('Backspace');
  await field.press('Tab');
  await expect(field).toHaveValue(prefix + '$design-review ');

  await field.press('Enter');
  await field.press('$');
  await expect(list).toBeVisible();
  const next = (await list.boundingBox())!;
  expect(next.x).toBeLessThan(initial.x);
  expect(next.y).toBeGreaterThan(initial.y);
  await page.setViewportSize({ width: 760, height: 590 });
  await expect(list).toBeInViewport({ ratio: 1 });
  const above = (await list.boundingBox())!;
  expect(above.y + above.height).toBeLessThan((await field.boundingBox())!.y);
  await field.press('Escape');
  await expect(list).toBeHidden();
  await expect(field).toBeFocused();
});

test('an uncertain Todo can wake its linked thread without sending again', async ({
  page,
  request,
}) => {
  const id = '00000000-0000-4000-8000-000000000003';
  const openUrl = 'jab://work/threads/00000000-0000-4000-8000-000000000004';
  const prompt = 'Check all the keyboard shortcuts.';
  const draft = {
    id,
    title: 'Update the shortcuts',
    note: 'Private reminder for this task',
    instanceId: 'work',
    cwd: '/workspace/demo-project',
    openUrl,
    status: 'uncertain',
    error: 'Check the chat before retrying.',
  };
  await request.post(fixture + 'update', {
    data: { board: { drafts: [draft] }, todoPrompt: { id, prompt } },
  });
  const lane = await openTodos(page);
  const dialog = page.locator('.todo-dialog');
  await expect(lane).toContainText(draft.error);
  await expect(
    lane.getByRole('button', { name: /Start in Codex/ }),
  ).toHaveCount(0);
  await lane.getByRole('button', { name: /Retry wake/ }).click();
  await expect(page.locator('#task-total')).toHaveText(/^6 tasks/);
  await expect(lane).toContainText('delivery wasn’t confirmed');
  await expect(lane.getByRole('button', { name: /Retry wake/ })).toHaveCount(0);
  await lane.getByRole('button', { name: /View Todo/ }).click();
  await expect(dialog.getByLabel('Prompt')).toHaveValue(prompt);
  await expect(
    dialog.getByRole('textbox', { name: 'Note', exact: true }),
  ).toHaveValue(draft.note);
  const { calls, board } = await (await request.get(fixture + 'state')).json();
  expect(board.tasks.at(-1)).toMatchObject({ id, openUrl, note: '' });
  expect(board.drafts).toMatchObject([{ id, status: 'review' }]);
  expect(
    calls.filter((call: { path: string }) => call.path === '/api/todo'),
  ).toEqual([expect.objectContaining({ data: { id, action: 'wake' } })]);
});

test('deleting a saved Todo requires confirmation and leaves pending work alone', async ({
  page,
  request,
}) => {
  const draft = {
    id: '00000000-0000-4000-8000-000000000001',
    title: 'Review the share command',
    instanceId: 'work',
    cwd: '/workspace/sample-tools',
    note: '',
    status: 'draft',
  };
  const pending = {
    ...draft,
    id: '00000000-0000-4000-8000-000000000002',
    title: 'Improve keyboard shortcuts',
    instanceId: 'demo',
    cwd: '/workspace/demo-project',
    status: 'queued',
    openUrl: 'jab://demo/threads/00000000-0000-4000-8000-000000000003',
  };
  await request.post(fixture + 'update', {
    data: { board: { drafts: [draft, pending] } },
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  const lane = await openTodos(page);
  const dialog = page.locator('.todo-dialog');
  await expect(lane).toContainText('Queued');
  if (process.env.JAB_CAPTURE_TODOS)
    await lane.screenshot({
      path: 'docs/images/todos-dark.png',
      animations: 'disabled',
    });
  const remove = lane
    .locator('.draft-card')
    .filter({ hasText: draft.title })
    .getByRole('button', { name: 'Delete Todo' });
  await remove.click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await remove.click();
  await dialog.getByRole('button', { name: 'Delete Todo' }).click();
  await expect(lane.getByText(draft.title)).toHaveCount(0);
  await expect(lane.getByText(pending.title)).toBeVisible();
  const { calls, board } = await (await request.get(fixture + 'state')).json();
  expect(board.drafts).toEqual([pending]);
  expect(
    calls.filter((call: { path: string }) => call.path === '/api/todo'),
  ).toEqual([
    expect.objectContaining({ data: { id: draft.id, action: 'delete' } }),
  ]);
});

test('an untitled Todo previews the prompt until a chat name arrives', async ({
  page,
  request,
}) => {
  const lane = await openTodos(page);
  const dialog = page.locator('.todo-dialog');
  await lane.getByRole('button', { name: 'New Todo' }).click();
  await dialog
    .getByRole('combobox', { name: 'Project', exact: true })
    .selectOption('/workspace/demo-project');
  const save = dialog.getByRole('button', { name: 'Save Todo' });
  await expect(save).toBeDisabled();
  const start = 'Add keyboard shortcuts for navigating the search results and';
  const prompt =
    start.replace(' for ', '\n   for ') + ' opening the selected item.';
  await dialog.getByLabel('Prompt').fill(prompt);
  await save.click();
  const preview = start + '…';
  await expect(lane.getByText(preview, { exact: true })).toBeVisible();
  await expect(lane).not.toContainText('opening the selected item');
  const [draft] = (await (await request.get(fixture + 'state')).json()).board
    .drafts;
  expect(draft).toMatchObject({
    title: '',
    preview,
    savedAt: expect.any(Number),
  });
  expect(draft).not.toHaveProperty('prompt');
  await lane.getByText(preview, { exact: true }).click();
  await expect(dialog.getByLabel('Title')).toHaveValue('');
  await expect(dialog.getByLabel('Prompt')).toHaveValue(prompt);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await lane.getByRole('button', { name: /Start in Codex/ }).click();
  const card = page.locator(
    `#lane-open [data-highlight-key="chat:${draft.id}"]`,
  );
  await expect(card).toContainText(preview);
  await request.post(fixture + 'update', {
    data: { task: { id: draft.id, title: 'Search shortcuts' } },
  });
  await expect(card).toContainText('Search shortcuts');
  await expect(card).not.toContainText(preview);
});

test('Browse folder keeps a local folder with just the selected Todo', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route('**/api/projects?*', (route) => route.fulfill({ json: [] }));
  const lane = await openTodos(page);
  const dialog = page.locator('.todo-dialog');
  await lane.getByRole('button', { name: 'New Todo' }).click();
  const browse = () => project.selectOption({ label: 'Browse folder…' });
  const project = dialog.getByRole('combobox', {
    name: 'Project',
    exact: true,
  });
  const cwd = '/workspace/design lab';
  await browse();
  await expect(project).toHaveValue(cwd);
  await dialog
    .getByRole('combobox', { name: 'Codex instance' })
    .selectOption('work');
  await expect(project).toHaveValue('');
  await browse();
  await dialog.getByLabel('Title').fill('Review the navigation');
  await dialog
    .getByLabel('Prompt')
    .fill('Check keyboard navigation in the settings dialog.');
  await page.route('**/api/browse-folder?*', (route) =>
    route.fulfill({ body: 'null', contentType: 'application/json' }),
  );
  await browse();
  await expect(project).toHaveValue(cwd);
  if (process.env.JAB_CAPTURE_TODOS) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await dialog.screenshot({
      path: 'docs/images/todo-folder.png',
      animations: 'disabled',
    });
  }
  await dialog.getByRole('button', { name: 'Save Todo' }).click();
  await lane.getByText('Review the navigation').click();
  await expect(project).toHaveValue(cwd);
  await expect(dialog.getByText(cwd)).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await lane.getByRole('button', { name: 'New Todo' }).click();
  await expect(project).toHaveValue('');
  await expect(project.locator('option')).toHaveText([
    'Choose a project',
    'Browse folder…',
  ]);
});

test('a custom Todo model survives a missing instance catalog', async ({
  page,
}) => {
  await page.route('**/api/briefing/models', (route) =>
    route.fulfill({ status: 503 }),
  );
  const lane = await openTodos(page);
  await lane.getByRole('button', { name: 'New Todo' }).click();
  const dialog = page.locator('.todo-dialog');
  await dialog
    .getByLabel('Project', { exact: true })
    .selectOption('/workspace/demo-project');
  await dialog.getByLabel('Prompt').fill('Review the menu');
  await dialog.getByRole('combobox', { name: 'Model' }).selectOption('@custom');
  const custom = dialog.getByRole('textbox', { name: 'Custom model ID' });
  await custom.fill('--invalid');
  await expect(dialog.locator('#todo-model-id:invalid')).toBeVisible();
  await custom.fill('demo/model-1');
  await dialog.getByRole('button', { name: 'Save Todo' }).click();
  await lane.getByRole('button', { name: /Edit Todo/ }).click();
  await expect(custom).toHaveValue('demo/model-1');
});

test('Search and New Todo show the same current projects for an instance', async ({
  page,
}) => {
  const names = ['Atlas'];
  await page.route('**/api/projects?*', async (route) => {
    const id = new URL(route.request().url()).searchParams.get('instanceId');
    await route.fulfill({
      json: (id === 'work' ? names : ['Personal']).map((name) => ({
        name,
        path: '/workspace/' + name.toLowerCase(),
        environmentId: id,
      })),
    });
  });
  const lane = await openTodos(page);
  const search = page.locator('#project-results small');
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('#project-instance').selectOption('work');
  await expect(search).toHaveText(['/workspace/atlas']);
  await page.keyboard.press('Escape');
  names.push('Beacon', 'Atlas', 'Cedar');
  await lane.getByRole('button', { name: 'New Todo' }).click();
  await page
    .locator('.todo-dialog')
    .getByRole('combobox', { name: 'Codex instance' })
    .selectOption('work');
  const projects = page.locator('#todo-project option[value^="/"]');
  await expect(projects).toHaveText(['Atlas', 'Beacon', 'Cedar']);
  const paths = await projects.evaluateAll((options) =>
    options.map((option) => option.getAttribute('value')!),
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('#project-instance').selectOption('work');
  await expect(search).toHaveText(paths);
});
