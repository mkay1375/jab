import { expect, test, type Page } from '@playwright/test';

const fixture = 'http://127.0.0.1:4199/__fixture/';
const instances = [
  { id: 'demo', name: 'Personal', enabled: true, custom: false },
  { id: 'work', name: 'Work', enabled: true, custom: false },
];

async function openTodos(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Todos', exact: true }).click();
  return page.getByRole('dialog');
}

test.beforeEach(async ({ request }) => {
  await request.post(fixture + 'reset');
  await request.post(fixture + 'update', { data: { board: { instances } } });
});

test('a saved Todo stays private until opened and becomes one correctly routed chat', async ({
  page,
  request,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const dialog = await openTodos(page);
  const prompt =
    'Fix the "Share" command.\nCheck it with a Unicode name → café.';
  const note = 'Show the result at the next review.';
  const cwd = '/workspace/sample-tools';
  await dialog.getByRole('button', { name: 'New Todo' }).click();
  await dialog
    .getByRole('combobox', { name: 'Codex instance' })
    .selectOption('work');
  const project = dialog.getByRole('combobox', {
    name: 'Project',
    exact: true,
  });
  await project.selectOption(cwd);
  await expect(project.locator('option').last()).toHaveText('Browse folder…');
  await dialog.getByLabel('Title').fill('Review the share command');
  await dialog.getByLabel('Prompt').fill(prompt);
  await dialog.getByLabel('Private note').fill(note);
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Keep editing' }).click();
  await expect(dialog.getByLabel('Prompt')).toHaveValue(prompt);
  if (process.env.JAB_CAPTURE_TODOS) {
    await project.click();
    await expect(project).toHaveValue(cwd);
    await dialog.screenshot({
      path: 'docs/images/todo-editor.png',
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
  }
  await dialog.getByRole('button', { name: 'Save Todo' }).click();
  await expect(dialog.getByText('Review the share command')).toBeVisible();
  const saved = await (await request.get(fixture + 'state')).json();
  expect(saved.board.drafts).toHaveLength(1);
  const [draft] = saved.board.drafts;
  expect(draft).toMatchObject({
    instanceId: 'work',
    cwd,
    note,
    status: 'draft',
  });
  expect(draft).not.toHaveProperty('prompt');
  expect(saved.board.tasks).toHaveLength(5);

  await openTodos(page);
  await dialog.getByRole('button', { name: /Edit Todo/ }).click();
  await expect(dialog.getByLabel('Prompt')).toHaveValue(prompt);
  await expect(
    dialog.getByRole('combobox', { name: 'Codex instance' }),
  ).toHaveValue('work');
  await expect(
    dialog.getByRole('combobox', { name: 'Project', exact: true }),
  ).toHaveValue(cwd);
  await dialog.getByLabel('Title').fill('Fix sharing');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog.getByText('Fix sharing')).toBeVisible();
  await request.post(fixture + 'delay', {
    data: { path: '/api/todo', ms: 250 },
  });
  await dialog.getByRole('button', { name: /Start in Codex/ }).dblclick();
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
  const dialog = await openTodos(page);
  await expect(dialog).toContainText(draft.error);
  await expect(
    dialog.getByRole('button', { name: /Start in Codex/ }),
  ).toHaveCount(0);
  await dialog.getByRole('button', { name: /Retry wake/ }).click();
  await expect(page.locator('#task-total')).toHaveText(/^6 tasks/);
  await expect(dialog).toContainText('delivery wasn’t confirmed');
  await expect(dialog.getByRole('button', { name: /Retry wake/ })).toHaveCount(
    0,
  );
  await dialog.getByRole('button', { name: /View Todo/ }).click();
  await expect(dialog.getByLabel('Prompt')).toHaveValue(prompt);
  await expect(dialog.getByLabel('Private note')).toHaveValue(draft.note);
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
  const dialog = await openTodos(page);
  await expect(dialog.getByText(/^Queued/)).toBeVisible();
  if (process.env.JAB_CAPTURE_TODOS)
    await dialog.screenshot({
      path: 'docs/images/todos-dark.png',
      animations: 'disabled',
    });
  const remove = dialog
    .getByRole('listitem', { name: draft.title })
    .getByRole('button', { name: 'Delete Todo' });
  await remove.click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await remove.click();
  await dialog.getByRole('button', { name: 'Delete Todo' }).click();
  await expect(dialog.getByText(draft.title)).toHaveCount(0);
  await expect(dialog.getByText(pending.title)).toBeVisible();
  const { calls, board } = await (await request.get(fixture + 'state')).json();
  expect(board.drafts).toEqual([pending]);
  expect(
    calls.filter((call: { path: string }) => call.path === '/api/todo'),
  ).toEqual([
    expect.objectContaining({ data: { id: draft.id, action: 'delete' } }),
  ]);
});

test('Browse folder keeps a local folder with just the selected Todo', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route('**/api/projects?*', (route) => route.fulfill({ json: [] }));
  const dialog = await openTodos(page);
  await dialog.getByRole('button', { name: 'New Todo' }).click();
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
  if (process.env.JAB_CAPTURE_TODOS)
    await dialog.screenshot({
      path: 'docs/images/todo-folder.png',
      animations: 'disabled',
    });
  await dialog.getByRole('button', { name: 'Save Todo' }).click();
  await dialog.getByRole('button', { name: /Edit Todo/ }).click();
  await expect(project).toHaveValue(cwd);
  await expect(dialog.getByText(cwd)).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.getByRole('button', { name: 'New Todo' }).click();
  await expect(project).toHaveValue('');
  await expect(project.locator('option')).toHaveText([
    'Choose a project',
    'Browse folder…',
  ]);
});
