import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ColumnGrip } from './column-grip.tsx';

it('previews keyboard moves, restores on Escape, and submits only the drop', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const board = document.createElement('div');
  board.className = 'board';
  document.body.append(board);
  const root = createRoot(board);
  const move = vi.fn();
  try {
    await act(() =>
      root.render(
        ['open', 'custom-review', 'later', 'resolved'].map((id, index) => (
          <section
            key={id}
            className={'lane' + (index === 2 ? ' column-collapsed' : '')}
          >
            <ColumnGrip
              id={id}
              name={id}
              index={index}
              count={4}
              onMove={move}
              onInsert={vi.fn()}
            />
          </section>
        )),
      ),
    );
    const grip = board.querySelectorAll<HTMLButtonElement>(
      '.column-drag-handle',
    )[1];
    const key = (key: string) =>
      act(() => {
        grip.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    grip.focus();
    await key(' ');
    await key('ArrowRight');
    expect(
      document.querySelector('.column-drag-message')?.textContent,
    ).toContain('3 of 4');
    expect(board.querySelector('.column-slot')).not.toBeNull();
    await key('Escape');
    expect(board.querySelector('.column-slot')).toBeNull();
    expect(move).not.toHaveBeenCalled();
    await key('Enter');
    await key('Home');
    await key('ArrowLeft');
    await key('Enter');
    expect(move.mock.calls).toEqual([[0]]);
    expect(board.querySelector('.column-lift')).toBeNull();
    await key(' ');
    await key('End');
  } finally {
    await act(() => root.unmount());
    board.remove();
  }
  expect(move).toHaveBeenCalledTimes(1);
  expect(document.querySelector('.column-drag-message')).toBeNull();
});
