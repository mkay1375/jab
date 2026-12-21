import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProjectFinder } from './project-finder.tsx';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let root: Root;
let container: HTMLDivElement;
const instances = [{ id: 'demo', name: 'Codex', enabled: true, custom: false }];
const catalog = (name: string) =>
  new Response(
    JSON.stringify([
      {
        name,
        path: `/workspace/${name}`,
        projectOpenUrl: `codex://project/${name}`,
      },
    ]),
    { status: 200 },
  );
const render = (open = true) =>
  act(() =>
    root.render(
      <ProjectFinder instances={instances} open={open} onClose={() => {}} />,
    ),
  );
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function () {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('ignores a stale catalog response and keeps cached projects after a refresh failure', async () => {
  const first = deferred<Response>();
  const second = deferred<Response>();
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      ++reads === 1
        ? first.promise
        : reads === 2
          ? second.promise
          : Promise.resolve(
              new Response('{"error":"Unavailable"}', { status: 503 }),
            ),
    ),
  );
  await render();
  expect(document.activeElement?.id).toBe('project-query');
  await act(() =>
    container.querySelector<HTMLButtonElement>('#refresh-projects')!.click(),
  );
  await act(() => second.resolve(catalog('new-project')));
  await act(() => first.resolve(catalog('stale-project')));
  expect(container.querySelector('#project-results')!.textContent).toContain(
    'new-project',
  );
  expect(
    container.querySelector('#project-results')!.textContent,
  ).not.toContain('stale-project');
  await act(() =>
    container.querySelector<HTMLButtonElement>('#refresh-projects')!.click(),
  );
  expect(container.querySelector('#project-results')!.textContent).toContain(
    'new-project',
  );
  expect(container.querySelector('#project-status')!.textContent).toContain(
    'Could not refresh Codex.',
  );
});

it('ignores results delivered after close and preserves modified-link launcher semantics', async () => {
  const pending = deferred<Response>();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => pending.promise),
  );
  await render();
  await render(false);
  await act(() => pending.resolve(catalog('closed-project')));
  expect(
    container.querySelector('#project-results')!.textContent,
  ).not.toContain('closed-project');
  const fetch = vi.fn(async () => catalog('demo-project'));
  vi.stubGlobal('fetch', fetch);
  await render();
  const link = container.querySelector<HTMLAnchorElement>('.saved-project')!;
  expect(link.getAttribute('href')).toBe(
    '/open-codex#chat=codex%3A%2F%2Fproject%2Fdemo-project',
  );
  const modified = new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    ctrlKey: true,
  });
  await act(() => link.dispatchEvent(modified));
  expect(modified.defaultPrevented).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(() => link.click());
  expect(fetch).toHaveBeenLastCalledWith(
    '/api/open-codex',
    expect.objectContaining({
      method: 'POST',
      body: '{"url":"codex://project/demo-project"}',
    }),
  );
});

it('ranks folders across instances and keeps shared paths separate', async () => {
  const other = { ...instances[0], id: 'other', name: 'Other' };
  const shared = {
    name: 'Shared',
    path: '/workspace/shared',
    environmentId: 'local',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      Response.json(
        url.includes('other')
          ? [{ ...shared, lastUsed: 20 }]
          : [
              { ...shared, name: 'Alpha', path: '/workspace/alpha' },
              { ...shared, lastUsed: 10 },
              shared,
            ],
      ),
    ),
  );
  await act(() =>
    root.render(
      <ProjectFinder
        instances={[...instances, other]}
        open
        onClose={() => {}}
      />,
    ),
  );
  const rows = [
    ...container.querySelectorAll('#project-results [role="option"]'),
  ];
  expect(rows.map((row) => row.querySelector('strong')!.textContent)).toEqual([
    'Shared',
    'Shared',
    'Alpha',
  ]);
  expect(rows[0].textContent).toContain('Other');
  expect(rows[1].textContent).toContain('Codex');
});
