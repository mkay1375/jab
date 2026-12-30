import { expect, test, type Locator, type Page } from '@playwright/test';
import type { BoardSnapshot, ChatData } from '../src/lib/types.ts';
import example from './contracts/note.json' with { type: 'json' };

async function installDesktopBridge(
  page: Page,
  fixture: { snapshot: BoardSnapshot; chat?: ChatData },
) {
  const calls: { name: string; input: unknown }[] = [];
  await page.exposeFunction('recordCommand', (name: string, input: unknown) =>
    calls.push({ name, input }),
  );
  await page.addInitScript(({ snapshot, chat }) => {
    const callbacks = new Map<number, (arg: unknown) => void>();
    const events = new Map<number, string>();
    let nextId = 0;
    function emit(event: string, payload?: unknown) {
      for (const [id, name] of events) {
        if (name === event) callbacks.get(id)?.({ event, id, payload });
      }
    }
    const updates = {
      version: '0.18.0',
      configured: true,
      check: true,
      install: false,
      phase: 'idle',
      updateVersion: null as string | null,
      lastChecked: null as number | null,
      progress: null,
      error: null,
    };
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
          callbacks.set(++nextId, callback);
          return nextId;
        },
        async invoke(
          name: string,
          args: {
            event: string;
            eventId: number;
            handler: number;
            check: boolean;
            install: boolean;
            url?: string;
            value?: boolean;
            input: { body: { note: string } };
          },
        ) {
          await (
            window as unknown as {
              recordCommand: (n: string, i: unknown) => Promise<void>;
            }
          ).recordCommand(
            name,
            name === 'save_update_preferences'
              ? args
              : (args?.input ?? args?.value ?? args?.url),
          );

          switch (name) {
            case 'plugin:event|listen':
              events.set(args.handler, args.event);
              return args.handler;
            case 'plugin:event|unlisten':
              events.delete(args.eventId);
              callbacks.delete(args.eventId);
              return;
            case 'update_status':
              return structuredClone(updates);
            case 'save_update_preferences':
              updates.check = args.check;
              updates.install = args.install;
              emit('updates-changed');
              return;
            case 'check_for_updates':
              updates.phase = 'available';
              updates.updateVersion = '0.18.1';
              updates.lastChecked = Date.now();
              emit('updates-changed');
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
            case 'agents_detect':
              return { profiles: [] };
            case 'wsl_distros':
              return ['Debian', 'Ubuntu'];
            case 'notifications':
              if (args?.value && deny) {
                deny = false;
                throw 'Allow notifications in System Settings.';
              }
              notifications = args?.value ?? notifications;
              return notifications;
            case 'conversation':
              return chat;
            case 'external_link':
            case 'open_codex':
              return;
            case 'board':
              return board();
            case 'note': {
              snapshot.tasks[0].note = args.input.body.note;
              revision += 2;
              emit('board-changed', revision);
              return board();
            }
            default:
              throw new Error('Unexpected IPC command ' + name);
          }
        },
      },
    });
  }, fixture);
  return calls;
}

test('desktop opens the full transcript and returns to the board in the same window', async ({
  page,
  request,
}) => {
  const snapshot = await (
    await request.post('http://127.0.0.1:4199/__fixture/reset')
  ).json();
  const chat = await (await request.get('/api/chats/demo-running')).json();
  chat.openUrl = 'jab://personal/threads/00000000-0000-0000-0000-000000000001';
  const calls = await installDesktopBridge(page, { snapshot, chat });
  await page.goto('/');
  await page
    .locator('[data-highlight-key="chat:demo-running"]')
    .getByRole('button', { name: /^Open details/ })
    .click();
  await page.locator('#chat-tab').click();
  await page.getByRole('link', { name: 'Open full transcript' }).click();
  await expect(page).toHaveURL(/\/chats\/demo-running$/);
  await expect(page.locator('#chat-title')).toHaveText(chat.title);
  await page.getByRole('link', { name: 'Reference' }).click();
  // A modified click bypasses the React handler and exercises the desktop fallback.
  await page
    .getByRole('link', { name: /Open in Codex/ })
    .click({ modifiers: ['Shift'] });
  await expect
    .poll(() => calls.find((c) => c.name === 'open_codex')?.input)
    .toMatchObject({ body: { url: chat.openUrl } });
  await page.getByRole('link', { name: 'JAB', exact: true }).click();
  await expect(page.locator('#task-total')).toHaveText(/^5 tasks/);
  expect(
    calls.filter((c) => c.name === 'external_link').map((c) => c.input),
  ).toEqual(['https://example.com/']);
});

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
  const calls = await installDesktopBridge(page, { snapshot });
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

// A component test can't exercise focus when the sidebar replaces a narrow
// native dialog pane, or detect hidden controls in the webview.
test('desktop updater survives switching settings sections in a narrow window', async ({
  page,
  request,
}) => {
  const snapshot = await (
    await request.post('http://127.0.0.1:4199/__fixture/reset')
  ).json();
  const calls = await installDesktopBridge(page, { snapshot });
  await page.goto('/');
  const dialog = page.locator('#settings-dialog');
  await page.locator('#settings').click();
  await page.setViewportSize({ width: 680, height: 480 });
  const sections = dialog.locator('#sections-open');
  const automatic = dialog.locator('#auto-check');
  const install = dialog.locator('#auto-install');
  await sections.click();
  await expect(dialog.locator('#tab-general')).toBeFocused();
  await dialog.locator('#tab-updates').click();
  await expect(automatic).toBeChecked();
  await expect(install).not.toBeChecked();
  await install.check();
  await automatic.uncheck();
  await expect(install).toBeDisabled();
  await expect(install).not.toBeChecked();
  await sections.click();
  await dialog.getByRole('button', { name: 'Agents', exact: true }).click();
  const addAgent = dialog.getByRole('button', { name: 'Add agent' });
  await addAgent.click();
  await expect(
    dialog.getByRole('heading', { name: 'Add agent' }),
  ).toBeFocused();
  await expect(
    dialog.getByLabel('Agent environment').locator('option'),
  ).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(addAgent).toBeFocused();
  await sections.click();
  await expect(dialog.locator('#tab-instances')).toBeFocused();
  await dialog.locator('#tab-general').click();
  await page.setViewportSize({ width: 1120, height: 800 });
  await dialog.locator('#tab-updates').click();
  await expect(automatic).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Save settings' }).click();
  await expect(dialog).toBeHidden();
  expect(
    calls.filter(({ name }) => name === 'save_update_preferences'),
  ).toEqual([
    {
      name: 'save_update_preferences',
      input: { check: false, install: false },
    },
  ]);
  expect(
    calls.some(({ name }) => name === 'instances' || name === 'settings'),
  ).toBe(false);

  await page.locator('#settings').click();
  await dialog.locator('#tab-updates').click();
  await expect(install).toBeDisabled();
  await dialog.getByRole('button', { name: 'Check for updates' }).click();
  await expect(
    dialog.getByRole('button', { name: 'Download and install' }),
  ).toBeVisible();
  expect(calls.some(({ name }) => name === 'install_update')).toBe(false);
  await dialog.getByRole('link', { name: /Release notes/ }).click();
  await expect
    .poll(() => calls.find(({ name }) => name === 'external_link')?.input)
    .toBe('https://github.com/mkay1375/jab/releases/tag/v0.18.1');
});
