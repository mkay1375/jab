import { expect, test } from '@playwright/test';
import { graphFixture } from './graph-fixture.ts';

const fixture = 'http://127.0.0.1:4199/__fixture';
test.beforeEach(async ({ request, page }) => {
  const snapshot = await (await request.post(fixture + '/reset')).json();
  const board = graphFixture(snapshot);
  await request.post(fixture + '/update', { data: { board } });
  await page.goto('/');
  await expect(page.locator('#task-total')).toContainText(
    board.tasks.length + ' tasks',
  );
});

test('Graph shows all matching tasks and opens a complete branch', async ({
  page,
  request,
}) => {
  await page.locator('#graph-view-button').click();
  const graph = page.locator('.task-graph');
  const projects = graph.locator('.root-card');
  await expect(projects).toHaveCount(3);
  await expect(graph.locator('.node')).toHaveCount(21);

  await graph.locator('[data-id="search"] .node-main').click();
  await expect(
    graph.getByRole('button', { name: 'Next created tasks' }),
  ).toBeEnabled();
  await graph
    .locator('.trail')
    .getByRole('button', { name: 'All projects' })
    .click();
  await graph.getByRole('button', { name: 'Fit graph' }).click();
  await projects.filter({ hasText: 'Design System' }).click();
  await expect(page.locator('#page-title')).toContainText('Design System');
  await graph
    .locator('.trail')
    .getByRole('button', { name: 'All projects' })
    .click();
  await expect(projects).toHaveCount(3);

  // The fit action must include the first and last project even when the
  // combined height needs more zoom range than a single branch.
  const { board } = await (await request.get(fixture + '/state')).json();
  const more = Array.from({ length: 26 }, (_, i) => {
    const id = 'extra-' + i;
    const cwd = '/workspace/' + id;
    return {
      ...board.tasks[0],
      id,
      threadId: id,
      project: id,
      projectFolder: cwd,
      mainProjectFolder: cwd,
      cwd,
    };
  });
  await request.post(fixture + '/update', {
    data: { board: { tasks: board.tasks.concat(more) } },
  });
  await expect(projects).toHaveCount(29);
  await graph.getByRole('button', { name: 'Overview map' }).click();
  await expect(graph.locator('.overview .map-project')).toHaveCount(29);
  await graph.getByRole('button', { name: 'Fit graph' }).click();
  await expect(projects.first()).toBeInViewport({ ratio: 0.98 });
  await expect(projects.last()).toBeInViewport({ ratio: 0.98 });
});

test('Graph reveals a nested task from Board and List and follows live creation links', async ({
  page,
  request,
}) => {
  const graph = page.locator('.task-graph');
  const drawer = page.locator('#detail-dialog');
  await expect(
    page.locator('#board').getByRole('button', { name: /Show in graph/ }),
  ).toHaveCount(0);
  await page
    .locator('#board')
    .getByRole('button', { name: 'Open details: Support a custom date range' })
    .click();
  await drawer
    .getByRole('button', { name: 'Show in graph', exact: true })
    .click();
  await expect(graph.locator('.selected')).toContainText('Add filters');
  await expect(graph.locator('.located')).toContainText('custom date range');
  await graph.locator('.located .node-main').click();
  await drawer.getByRole('button', { name: /Created by Add filters/ }).click();
  await drawer.getByText('Created tasks (2)').click();
  await drawer
    .getByRole('button', { name: /Clear all active filters/ })
    .click();
  await drawer
    .getByRole('button', { name: 'Show in graph', exact: true })
    .click();
  await expect(graph.locator('.located')).toContainText(
    'Clear all active filters',
  );
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(graph.locator('.selected')).toContainText('Build the search');
  await graph.getByRole('button', { name: 'Next created tasks' }).click();
  await expect(graph.locator('.child').last()).toContainText(
    'Measure search latency',
  );
  await page.locator('#list-view-button').click();
  await expect(
    page.locator('#list-view').getByRole('button', { name: /Show in graph/ }),
  ).toHaveCount(0);
  await page
    .locator('#list-view')
    .getByRole('button', { name: 'Open details: Measure search latency' })
    .click();
  await drawer
    .getByRole('button', { name: 'Show in graph', exact: true })
    .click();
  await expect(graph.locator('.located')).toContainText(
    'Measure search latency',
  );
  await graph.getByRole('button', { name: 'Zoom in' }).click();
  await request.post(fixture + '/update', {
    data: {
      task: {
        id: 'analytics',
        title: 'Measure response time',
        codexStatus: 'Waiting for input',
      },
    },
  });
  await expect(graph.locator('.located')).toContainText(
    'Measure response time',
  );
  await expect(graph.locator('.located')).toContainText('Waiting for input');
  await expect(graph.locator('.percentage')).toHaveText('110%');
  await request.post(fixture + '/update', {
    data: { task: { id: 'plain', createdByTaskId: 'analytics' } },
  });
  await graph.locator('.located .node-main').click();
  await expect(graph.locator('.child')).toContainText('Review the help menu');
});

test('Graph handles pointer drags, wheel zoom, overview navigation and modal shortcuts', async ({
  page,
}) => {
  await page.locator('#graph-view-button').click();
  const graph = page.locator('.task-graph');
  const percent = graph.locator('.percentage');
  const center = async () =>
    graph
      .locator('.selected')
      .evaluate((el) => el.getBoundingClientRect().x + el.clientWidth / 2);
  const x = await center();
  const point = await graph.locator('.selected .node-main').boundingBox();
  await page.mouse.move(x, point!.y + 25);
  await page.mouse.down();
  await page.mouse.move(x + 72, point!.y + 60, { steps: 5 });
  await page.mouse.up();
  expect(await center()).toBeGreaterThan(x + 50);
  await expect(page.locator('#detail-dialog')).toBeHidden();
  await page.mouse.wheel(0, -100);
  await expect(percent).not.toHaveText('100%');
  await graph.getByRole('button', { name: 'Overview map' }).click();
  const before = await center();
  await graph.locator('.overview').click({ position: { x: 18, y: 20 } });
  expect(await center()).not.toBeCloseTo(before);
  await graph.getByRole('button', { name: 'Fit graph' }).click();
  await expect(graph.locator('.node').last()).toBeInViewport();
  await page.keyboard.press('1');
  await expect(percent).toHaveText('100%');
  await graph.getByRole('button', { name: 'Full screen' }).click();
  await expect(page.locator('.board-controls')).toBeHidden();
  await page.keyboard.press('?');
  const guide = page.locator('.graph-guide');
  await guide.getByRole('button', { name: 'Pan', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(guide).toBeHidden();
  await expect(
    graph.getByRole('button', { name: 'Exit full screen' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.board-controls')).toBeVisible();
  await page.keyboard.press('/');
  await expect(page.locator('#search')).toBeFocused();
  await page.keyboard.type('custom date');
  await expect(graph.locator('.located')).toContainText('custom date range');
  await page.locator('#search').clear();
  await page.keyboard.press('Control+k');
  await page.locator('#project-query').fill('search api');
  await page.keyboard.press('Enter');
  await expect(page.locator('#page-title')).toContainText('Search API');
  await expect(graph.locator('.located')).toContainText('Rank autocomplete');
});

test.describe('Narrow Graph', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('keeps the active child on screen after switching from a search result to a touch gesture', async ({
    page,
  }) => {
    await page.locator('#graph-view-button').tap();
    const graph = page.locator('.task-graph');
    await expect(graph.locator('.project-tree')).toHaveCount(3);
    await graph.getByRole('button', { name: 'Fit graph' }).tap();
    await expect(graph.locator('.root-card').last()).toBeInViewport({
      ratio: 0.98,
    });
    await page.locator('#search').fill('custom date');
    const child = graph.locator('.located .node-main');
    await expect(child).toBeInViewport({ ratio: 0.9 });
    await child.tap();
    await expect(page.locator('#detail-dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Close task details' }).tap();
    await graph.getByRole('button', { name: 'Zoom in' }).tap();
    await expect(graph.locator('.percentage')).toHaveText('110%');
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(390);
  });
});

test('Graph pages through 1,001 tasks on a single project canvas', async ({
  page,
  request,
}) => {
  const { board } = await (await request.get(fixture + '/state')).json();
  const tasks = Array.from({ length: 1001 }, (_, i) => ({
    ...board.tasks[0],
    id: 't' + i,
    threadId: 't' + i,
    title: 'Review component ' + i,
  }));
  await page.locator('#graph-view-button').click();
  await request.post(fixture + '/update', { data: { board: { tasks } } });
  const graph = page.locator('.task-graph');
  await expect(graph.locator('.node')).toHaveCount(1000);
  await graph.getByRole('button', { name: 'Next tasks' }).click();
  await expect(graph.locator('.node')).toHaveCount(1);
  await graph.getByRole('button', { name: 'Previous tasks' }).click();
  await expect(graph.locator('.node')).toHaveCount(1000);
});
