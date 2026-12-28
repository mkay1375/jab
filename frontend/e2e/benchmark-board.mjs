// Run after npm run build. Optionally supply another build's dist directory.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium, webkit } from '@playwright/test';
import { preview } from 'vite';
import { createSnapshot, startFixtureServer } from './server.mjs';

const fixture = await startFixtureServer(0);
const api = 'http://127.0.0.1:' + fixture.address().port;
process.env.JAB_API_TARGET = api;
let server;
try {
  server = await preview({
    configFile: 'frontend/vite.config.ts',
    preview: { host: '127.0.0.1', port: 0 },
    build: { outDir: resolve(process.argv[2] || 'frontend/dist') },
  });
  const template = createSnapshot().tasks[1];
  const tasks = Array.from({ length: 1000 }, (_, index) => {
    const id = 'card-' + index;
    return {
      ...template,
      id,
      threadId: id,
      title: 'Review **navigation** changes ' + index,
      note: index % 3 ? '' : 'Check shortcuts in `settings`.',
    };
  });
  for (const engine of [webkit, chromium]) {
    const browser = await engine.launch();
    try {
      await update({ board: { tasks, lastSync: Date.now() } });
      await measure(browser);
    } finally {
      await browser.close();
    }
  }
} finally {
  await server?.close();
  fixture.close();
}

async function update(data) {
  const response = await fetch(api + '/__fixture/update', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
}

async function measure(browser) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const cdp =
    browser.browserType() === chromium
      ? await page.context().newCDPSession(page)
      : null;
  await cdp?.send('Performance.enable');
  async function taskTime() {
    if (!cdp) return 0;
    const data = await cdp.send('Performance.getMetrics');
    return (
      data.metrics.find((metric) => metric.name === 'TaskDuration').value * 1000
    );
  }
  await page.addInitScript(() => {
    window.framesMs = [];
    let last = performance.now();
    function frame() {
      const now = performance.now();
      window.framesMs.push(now - last);
      last = now;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    window.eventsSeen = 0;
    window.EventSource = class extends EventSource {
      constructor(...args) {
        super(...args);
        this.addEventListener('board', () => window.eventsSeen++);
      }
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  const cards = page.locator('#open [data-drag-task]');
  await cards.first().waitFor();
  await page.waitForFunction(
    () =>
      window.eventsSeen > 0 &&
      document.querySelector('#open-count')?.textContent === '1000',
  );
  // Sample several frames beyond delivery to include deferred React commits.
  const settle = () =>
    page.evaluate(async () => {
      for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame);
    });
  await settle();
  const key = await cards.first().getAttribute('data-drag-task');
  assert.ok(key);
  const id = key.slice(key.indexOf(':') + 1);
  const results = {
    engine: browser.browserType().name(),
    mounted: await cards.count(),
  };
  for (const scenario of ['sync', 'rename']) {
    const gaps = [],
      times = [];
    for (let i = 0; i < 5; i++) {
      const before = await page.evaluate(() => {
        window.framesMs = [];
        return window.eventsSeen;
      });
      const start = await taskTime();
      const title = 'Updated navigation ' + i;
      await update(
        scenario === 'sync'
          ? { board: { lastSync: Date.now() } }
          : { task: { id, title } },
      );
      await page.waitForFunction((count) => window.eventsSeen > count, before);
      if (scenario === 'rename')
        await page.waitForFunction(
          ({ key, title }) =>
            document
              .querySelector('[data-drag-task="' + key + '"] .task-title-open')
              ?.textContent.includes(title),
          { key, title },
        );
      await settle();
      times.push((await taskTime()) - start);
      gaps.push(await page.evaluate(() => Math.max(...window.framesMs)));
    }
    results[scenario + 'MedianMaxFrameGapMs'] = median(gaps);
    if (cdp) results[scenario + 'MedianTaskMs'] = median(times);
  }
  assert.deepEqual(errors, []);
  console.log(results);
}

function median(samples) {
  return Math.round(
    samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)],
  );
}
