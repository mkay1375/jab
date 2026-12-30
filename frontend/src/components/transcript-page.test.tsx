import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TranscriptPage } from './transcript-page.tsx';

const board = vi.hoisted(() => ({
  instances: [{ id: 'team', harness: 'claude', enabled: true }],
  tasks: [{ id: 'one', instanceId: 'team', harness: 'claude' }],
}));
vi.mock('../lib/board-query.ts', () => ({ useBoard: () => ({ board }) }));

it('keeps the transcript and retry after pagination fails, until profile removal', async () => {
  const client = new QueryClient();
  const container = document.createElement('div');
  const root = createRoot(container);
  const oldUrl = location.href;
  history.replaceState(null, '', '/chats/one');
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  const page = (text: string, nextCursor?: string) =>
    Response.json({
      title: 'Example',
      messages: [{ role: 'Assistant', text }],
      nextCursor,
    });
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(page('Latest', 'before'))
      .mockResolvedValueOnce(
        Response.json({ error: 'Try again' }, { status: 503 }),
      )
      .mockResolvedValueOnce(page('Earlier')),
  );
  const render = () =>
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <TranscriptPage />
        </QueryClientProvider>,
      ),
    );
  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  try {
    await render();
    await settle();
    const older = container.querySelector<HTMLButtonElement>('#older')!;
    const messages = container.querySelector('#chat-messages')!;
    expect(messages.textContent).toContain('Latest');
    await act(() => older.click());
    await settle();
    expect(container.querySelector('#chat-state')?.textContent).toBe(
      'Try again',
    );
    expect(messages.textContent).toContain('Latest');
    expect(older.hidden || older.disabled).toBe(false);
    await act(() => older.click());
    await settle();
    expect(messages.textContent).toMatch(/Earlier.*Latest/);
    board.instances = [];
    await render();
    expect(messages.textContent).toBe('');
    expect(older.hidden).toBe(true);
    expect(container.textContent).toContain('Profile removed');
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    await act(() => root.unmount());
    client.clear();
    history.replaceState(null, '', oldUrl);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
