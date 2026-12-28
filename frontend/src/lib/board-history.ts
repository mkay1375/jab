import { useState } from 'react';
import { post, request } from './api.ts';
import type { BoardSnapshot } from './types.ts';

// An expanded window can contain cached tasks before native discovery finishes.
// The normal revisioned board stream supplies the remaining tasks and final status.
export function useBoardHistory(
  board: BoardSnapshot | undefined,
  applyBoard: (snapshot: BoardSnapshot) => void,
  reload: () => Promise<void>,
  showOlderResolved: () => void,
) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');

  async function load(since = '') {
    if (pending !== null && (!since || (pending && pending <= since))) return;
    setPending(since);
    setError('');
    try {
      const result = await request<BoardSnapshot>(
        '/api/history/more',
        post(since ? { since } : undefined),
      );
      applyBoard(result);
      // Applying a snapshot invalidates in-flight board reads, including a
      // desktop event for discovery that finished before this reply arrived.
      if (result.historyStatus === 'loading') void reload();
      if (!since) showOlderResolved();
    } catch (failure) {
      // Date requests stay visibly incomplete until the board covers the range.
      if (!since) {
        setError(
          failure instanceof Error
            ? failure.message
            : 'Could not load older chats.',
        );
      }
    } finally {
      setPending((current) => (current === since ? null : current));
    }
  }

  return {
    load,
    busy: pending !== null || board?.historyStatus === 'loading',
    error,
  };
}
