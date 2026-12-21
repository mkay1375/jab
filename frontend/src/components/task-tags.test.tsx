import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { BoardSnapshot } from '../lib/types.ts';
import { TagContext, useTags } from '../lib/task-tags.ts';
import { CardTags, TagPicker } from './task-tags.tsx';

it('prioritizes filtered tags in overflow and leaves failed changes retryable', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const task = {
    id: 'task',
    title: 'Update the form',
    instanceId: 'demo',
    tagIds: ['Bug', 'Design', 'Docs', 'Frontend'],
  };
  const tags = task.tagIds.map((name) => ({ id: name, name, color: 'Blue' }));
  const pin = vi.fn();
  const mutate = vi
    .fn<() => Promise<BoardSnapshot>>()
    .mockRejectedValueOnce(new Error('Could not write tags.'));
  function Example() {
    return (
      <TagContext.Provider
        value={{ ...useTags(), tags, tagIds: ['Frontend'], pin, mutate }}
      >
        <div className="task-card">
          <TagPicker task={task} disabled={false} />
          <CardTags task={task} disabled={false} />
        </div>
      </TagContext.Provider>
    );
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const prototype = HTMLDialogElement.prototype;
  const original = Object.getOwnPropertyDescriptors(prototype);
  Object.assign(prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  try {
    await act(() => root.render(<Example />));
    expect(container.querySelector('.tag-link')?.textContent).toBe('Frontend');
    const more = container.querySelector<HTMLButtonElement>('.more-tags')!;
    expect(more.textContent).toBe('+1');
    await act(() => more.click());
    expect(pin).toHaveBeenCalledWith('task');
    const checkbox = container.querySelector<HTMLInputElement>(
      'input[aria-label="Docs"]',
    )!;
    await act(() => checkbox.click());
    expect(mutate).toHaveBeenCalledWith({
      action: 'assign',
      taskId: 'task',
      id: 'Docs',
      assigned: false,
    });
    expect(checkbox.checked).toBe(true);
    expect(container.querySelector('[role=alert]')?.textContent).toBe(
      'Could not write tags.',
    );
    await act(() => checkbox.click());
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role=alert]')).toBeNull();
  } finally {
    await act(() => root.unmount());
    container.remove();
    for (const key of ['close', 'showModal']) {
      if (original[key]) Object.defineProperty(prototype, key, original[key]);
      else Reflect.deleteProperty(prototype, key);
    }
    vi.unstubAllGlobals();
  }
  expect(pin).toHaveBeenLastCalledWith(null);
});
