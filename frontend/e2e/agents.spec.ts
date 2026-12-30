import { expect, test } from '@playwright/test';

const fixture = 'http://127.0.0.1:4199/__fixture/';
test('previews a detected agent with keyboard focus and retains source filters after reload', async ({
  page,
  request,
}) => {
  const board = await (await request.post(fixture + 'reset')).json();
  const profile = {
    harness: 'claude',
    id: '',
    custom: true,
    name: 'Team',
    enabled: true,
    home: '/workspace/profiles/claude',
    grant: 'folder',
  };
  await page.route('**/api/agents/detect', (route) =>
    route.fulfill({ json: { profiles: [profile] } }),
  );
  await page.route('**/api/agents/preview', (route) =>
    route.fulfill({
      json: {
        proof: 'preview',
        health: {
          state: 'ready',
          installation: 'installed',
          authentication: 'unknown',
          history: 'available',
        },
        capabilities: {
          list: true,
          history: true,
          follow: true,
          live: false,
          open: false,
          send: false,
        },
        sessions: [
          {
            id: 'one',
            title: 'Review navigation',
            cwd: '/workspace/demo-project',
            status: 'unknown',
            messages: [{ role: 'assistant', text: 'Checking shortcuts' }],
          },
        ],
      },
    }),
  );
  await page.goto('/');
  await page.locator('#settings').click();
  await page.locator('#tab-instances').click();
  await page.getByRole('button', { name: 'Add agent' }).click();
  const setup = page.locator('#agent-setup');
  await expect(setup.getByRole('heading', { name: 'Add agent' })).toBeFocused();
  await setup.getByRole('button', { name: /Claude Code/ }).click();
  await setup.getByText('Review navigation').click();
  await expect(setup.getByText('Checking shortcuts')).toBeVisible();
  await setup.getByRole('button', { name: 'Add profile' }).click();
  await expect(page.locator('#add-agent')).toBeFocused();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#settings-dialog')).toBeHidden();
  const state = await (await request.get(fixture + 'state')).json();
  const added = state.board.instances[1];
  expect(added).toMatchObject({
    name: 'Team',
    proof: 'preview',
    grant: 'folder',
    harness: 'claude',
  });
  const task = {
    ...board.tasks[0],
    id: 'external',
    instanceId: added.id,
    title: 'Review navigation',
    nativeId: 'one',
    openUrl: null,
    sourceStatus: 'unknown',
    harness: 'claude',
    environmentId: 'local',
  };
  await request.post(fixture + 'update', {
    data: { board: { tasks: [...board.tasks, task] } },
  });
  await page.locator('#status-trigger').click();
  await page.locator('#environment-filter').selectOption('local');
  await page.locator('#harness-filter').selectOption('claude');
  await page.locator('#instance-filter').selectOption(added.id);
  await expect
    .poll(
      async () =>
        (await (await request.get(fixture + 'state')).json()).preferences[
          'jab-profile-filter'
        ],
    )
    .toBe(added.id);
  await page.reload();
  const card = page.locator('.task-card:visible');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Claude Code · Team');
  await expect(
    card.locator('.open-codex-link,[data-task-focus-role=terminal]'),
  ).toHaveCount(0);
  await card.getByText('Review navigation').click();
  await expect(page.getByText('Session ID', { exact: true })).toBeVisible();
  await expect(
    page.locator('#detail-open-codex,#detail-open-terminal'),
  ).toHaveCount(0);
});

test('refreshes an assistant-only revision and revokes both open transcripts on removal', async ({
  page,
  request,
  context,
}) => {
  const board = await (await request.post(fixture + 'reset')).json();
  const profile = {
    id: 'monitor',
    name: 'Editor',
    harness: 'cursor',
    enabled: true,
    custom: true,
  };
  const task = {
    id: 'external',
    instanceId: profile.id,
    harness: 'cursor',
    title: 'Review forms',
    sourceStatus: 'unknown',
    transcriptRevision: 1,
    pull: {
      number: 8,
      url: 'https://github.com/example/demo/pull/8',
      repository: 'example/demo',
    },
  };
  const update = async (instances: unknown[], sourceStatus = 'unknown') =>
    request.post(fixture + 'update', {
      data: {
        board: {
          instances,
          tasks: [
            {
              ...task,
              sourceStatus,
              openUrl: sourceStatus === 'stale' ? null : 'jab-agent:external',
            },
          ],
        },
      },
    });
  await update([...board.instances, profile]);
  let reply = 'First answer';
  let reads = 0;
  await context.route('**/api/chats/external', (route) => {
    reads++;
    return route.fulfill({
      json: {
        title: task.title,
        messages: [{ role: 'Assistant', text: reply }],
      },
    });
  });
  await page.goto('/');
  await page.locator('#status-trigger').click();
  await page.locator('#instance-filter').selectOption(profile.id);
  await page.locator('#done-status').click();
  const launch = page.waitForRequest('**/api/open-codex');
  await page
    .getByRole('link', { name: 'Open in Cursor: Review forms' })
    .first()
    .click();
  expect((await launch).postDataJSON()).toEqual({ url: 'jab-agent:external' });
  await page.locator('.open-details-button').click();
  await expect(page.locator('#detail-open-codex')).toHaveText('Open in Cursor');
  await expect(page.locator('#detail-link-pr')).toHaveCount(0);
  await expect(
    page.locator('#detail-dialog a[href="' + task.pull.url + '"]'),
  ).toBeVisible();
  await page.locator('#chat-tab').click();
  const popup = page.waitForEvent('popup');
  await page.getByText('Open full transcript').click();
  const transcript = await popup;
  await expect(transcript.locator('#open-codex')).toHaveText(
    'Open in Cursor ↗',
  );
  const views = [
    page.locator('#detail-content'),
    transcript.locator('.chat-page'),
  ];
  for (const view of views) await expect(view).toContainText(reply);
  reply = 'Revised answer';
  task.transcriptRevision++;
  await update([...board.instances, profile]);
  for (const view of views) await expect(view).toContainText(reply);
  await update([...board.instances, { ...profile, enabled: false }], 'stale');
  for (const view of views) {
    await expect(view).toContainText('Sync paused');
    await expect(view).toContainText(reply);
  }
  await expect(transcript.locator('#open-codex')).toBeHidden();
  await expect(page.locator('#detail-open-codex')).toHaveCount(0);
  const beforeRemoval = reads;
  await update(board.instances, 'stale');
  for (const view of views) {
    await expect(view).toContainText('Profile removed');
    await expect(view).not.toContainText(reply);
  }
  await expect(page.locator('#detail-refresh')).toHaveCount(0);
  await expect(page.locator('#instance-filter')).toHaveValue(profile.id);
  expect(reads).toBe(beforeRemoval);
});
