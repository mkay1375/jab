import { expect, test, type Locator } from '@playwright/test';
import example from './contracts/note.json' with { type: 'json' };

test('desktop subscribes before reading, sends native edits and reloads on revision gaps', async ({
  page,
  request,
}) => {
  const snapshot = await (
    await request.post('http://127.0.0.1:4199/__fixture/reset')
  ).json();
  // A stale snapshot may still have legacy drafts. They must stay private.
  snapshot.todos = [
    { id: 'legacy', title: 'Private draft', status: 'uncertain' },
  ];
  snapshot.instances[0].todoEligible = true;
  snapshot.drafts = [
    {
      id: '00000000-0000-4000-8000-000000000001',
      title: 'Update the shortcuts',
      instanceId: 'demo',
      cwd: 'C:\\workspace\\demo-project',
      note: '',
      status: 'draft',
    },
  ];
  const calls: { name: string; input: unknown }[] = [];
  await page.exposeFunction('recordCommand', (name: string, input: unknown) =>
    calls.push({ name, input }),
  );
  await page.addInitScript((snapshot) => {
    let listener: ((arg: unknown) => void) | undefined;
    let revision = 1;
    let notifications = false;
    let deny = true;
    // IPC serializes each response. A native edit cannot mutate a cached task.
    const board = () => structuredClone({ ...snapshot, revision });
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        transformCallback(callback: (arg: unknown) => void) {
          listener = callback;
          return 1;
        },
        async invoke(
          name: string,
          args: { value?: boolean; input: { body: { note: string } } },
        ) {
          await (
            window as unknown as {
              recordCommand: (n: string, i: unknown) => Promise<void>;
            }
          ).recordCommand(name, args?.input ?? args?.value);

          switch (name) {
            case 'plugin:event|listen':
              return 1;
            case 'plugin:event|unlisten':
              return;
            case 'projects':
              return [];
            case 'save_preferences':
              return {};
            case 'column_layout':
              return { columnLayout: snapshot.columnLayout };
            case 'settings':
            case 'instances':
              return board();
            case 'capabilities':
              return {
                os: 'windows',
                terminal: 'PowerShell',
                wslTerminal: true,
                desktop: false,
                wsl: true,
                socket: false,
                notifications: true,
                tray: true,
                login: true,
              };
            case 'wsl_distros':
              return ['Debian', 'Ubuntu'];
            case 'notifications':
              if (args?.value && deny) {
                deny = false;
                throw 'Allow notifications in System Settings.';
              }
              notifications = args?.value ?? notifications;
              return notifications;
            case 'board':
              return board();
            case 'note': {
              snapshot.tasks[0].note = args.input.body.note;
              revision += 2;
              listener?.({ payload: revision });
              return board();
            }
            default:
              throw new Error('Unexpected IPC command ' + name);
          }
        },
      },
    });
  }, snapshot);
  await page.goto('/');
  await expect(page.locator('#task-total')).toHaveText(/^5 tasks/);
  await expect(
    page.getByRole('button', { name: /^(Add task|Outbox|Send to Codex)/ }),
  ).toHaveCount(0);
  await expect(page.getByText('Private draft')).toHaveCount(0);
  const todos = page.locator('#lane-todo');
  await expect(todos).toContainText('Update the shortcuts');
  await expect(todos).not.toContainText('Private draft');
  await expect(
    todos.getByText(/Install or update Codex Desktop from the Microsoft Store/),
  ).toBeVisible();
  await expect(
    todos.getByRole('button', { name: 'Start in Codex' }),
  ).toBeDisabled();
  expect(
    calls.findIndex((c) => c.name === 'plugin:event|listen'),
  ).toBeGreaterThanOrEqual(0);
  expect(calls.findIndex((c) => c.name === 'board')).toBeGreaterThan(
    calls.findIndex((c) => c.name === 'plugin:event|listen'),
  );
  const card = page.locator(
    '.task-card[data-highlight-key="chat:demo-running"]',
  );
  await card
    .getByRole('button', { name: /^Edit note/ })
    .first()
    .click();
  await card
    .getByRole('textbox', { name: 'Task note', exact: true })
    .fill(example.body.note);
  await card.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect(card.locator('.task-note')).toContainText(example.body.note);
  expect(calls.find((c) => c.name === 'note')?.input).toEqual(example);
  await expect
    .poll(() => calls.filter((c) => c.name === 'board').length)
    .toBeGreaterThan(1);

  const settings = page.getByRole('button', { name: 'Board settings' });
  const dialog = page.locator('#settings-dialog');
  const alerts = page.locator('#notifications-enabled');
  const save = page.getByRole('button', { name: 'Save settings' });
  async function closeAndReopen(button: Locator) {
    // The browser queues the close event after hiding the dialog. Let the
    // previous session finish before starting the next notification read.
    const closed = await dialog.evaluateHandle((element) => {
      const state = { closed: false };
      element.addEventListener('close', () => (state.closed = true), {
        once: true,
      });
      return state;
    });
    await button.click();
    await page.waitForFunction((state) => state.closed, closed);
    await closed.dispose();
    await settings.click();
    await expect(alerts).toBeEnabled();
  }
  await settings.click();
  await expect(alerts).toBeEnabled();
  await expect(alerts).not.toBeChecked();
  await alerts.check();
  await closeAndReopen(page.locator('#cancel-settings'));
  await expect(alerts).not.toBeChecked();
  await alerts.check();
  await save.click();
  await expect(page.locator('#settings-error')).toContainText(
    'System Settings',
  );
  await closeAndReopen(save);
  await expect(alerts).toBeChecked();
  await alerts.uncheck();
  await closeAndReopen(save);
  await expect(alerts).not.toBeChecked();
  await page.setViewportSize({ width: 1280, height: 1150 });
  await page.locator('#tab-instances').click();
  expect(calls.some((c) => c.name === 'wsl_distros')).toBe(false);
  await page.getByRole('button', { name: 'List WSL distributions' }).click();
  await page.getByRole('button', { name: 'Add Debian' }).click();
  await expect(page.getByText('WSL · Debian')).toBeVisible();
  await page.getByPlaceholder('~/.codex').fill('/home/demo/Codex profile');
  if (process.env.JAB_CAPTURE_SETTINGS)
    await page.locator('#settings-dialog').screenshot({
      path: process.env.JAB_CAPTURE_SETTINGS,
      animations: 'disabled',
    });
  await save.click();
  await expect(dialog).not.toBeVisible();
  expect(
    calls.filter((c) => c.name === 'instances').at(-1)?.input,
  ).toMatchObject({
    body: expect.arrayContaining([
      expect.objectContaining({
        distro: 'Debian',
        home: '/home/demo/Codex profile',
      }),
    ]),
  });
  expect(
    calls
      .filter((c) => c.name === 'notifications' && typeof c.input === 'boolean')
      .map((c) => c.input),
  ).toEqual([true, true, false]);
});
