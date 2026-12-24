import { createContext, useContext, useState, useMemo, useEffect } from 'react';
import { request, post } from './api.ts';
import type { BoardSnapshot, TaskEntry, TaskTag, TagChange } from './types.ts';

type Match = 'any' | 'all';
interface TagControls {
  tags: TaskTag[];
  tagEntries: TaskEntry[];
  tagIds: string[];
  match: Match;
  pinned: string | null;
  pin: (id: string | null) => void;
  chooseTag: (id: string) => void;
  setMatch: (mode: Match) => void;
  clearTags: () => void;
  openManager: () => void;
  mutate: (change: TagChange) => Promise<BoardSnapshot>;
}

export const TagContext = createContext<TagControls>({
  tags: [],
  tagEntries: [],
  tagIds: [],
  match: 'any',
  pinned: null,
  pin: () => {},
  chooseTag: () => {},
  setMatch: () => {},
  clearTags: () => {},
  openManager: () => {},
  mutate: async () => {
    throw new Error('Tag editing is unavailable.');
  },
});
export const useTags = () => useContext(TagContext);
const empty: TaskTag[] = [];

export function useTagControls(
  board: BoardSnapshot | undefined,
  applyBoard: (snapshot: BoardSnapshot) => void,
) {
  const tags = board?.tags ?? empty;
  const [selected, select] = useState<string[]>([]);
  const [match, setMatch] = useState<Match>('any');
  const [pinned, pin] = useState<string | null>(null);
  const tagIds = useMemo(
    () =>
      selected.filter((id) => id === 'none' || tags.some((t) => t.id === id)),
    [selected, tags],
  );
  useEffect(() => {
    if (board && tagIds.length !== selected.length) select(tagIds);
  }, [board, tagIds, selected]);
  return useMemo(() => {
    function clearTags() {
      select([]);
      setMatch('any');
    }
    function chooseTag(id: string) {
      if (id === 'none') {
        setMatch('any');
        select(tagIds.includes(id) ? [] : ['none']);
      } else if (tagIds.includes(id)) {
        const remaining = tagIds.filter((value) => value !== id);
        if (!remaining.length) clearTags();
        else select(remaining);
      } else select([...tagIds.filter((value) => value !== 'none'), id]);
    }
    async function mutate(change: TagChange) {
      const snapshot = await request<BoardSnapshot>('/api/tag', post(change));
      // A board event can remove the source before the mutation response arrives.
      // Preserve the filter that was active when the user confirmed the merge.
      if (change.action === 'merge' && tagIds.includes(change.id)) {
        select([
          ...new Set(
            tagIds.map((id) => (id === change.id ? change.target : id)),
          ),
        ]);
      }
      applyBoard(snapshot);
      return snapshot;
    }
    return {
      tags,
      tagIds,
      match,
      pinned,
      pin,
      chooseTag,
      focusTag: (id: string) => {
        select([id]);
        setMatch('any');
      },
      clearTags,
      setMatch,
      mutate,
    };
  }, [tags, tagIds, match, pinned, applyBoard]);
}
