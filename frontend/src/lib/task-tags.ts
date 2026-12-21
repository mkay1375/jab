import { createContext, useContext, useState, useMemo, useEffect } from 'react';
import { request, post } from './api.ts';
import type { BoardSnapshot, TaskEntry, TaskTag, TagChange } from './types.ts';
export { hasTag } from '../../../public/board-model.js';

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
  mutate: (change: TagChange) => Promise<void>;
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
    applyBoard(await request<BoardSnapshot>('/api/tag', post(change)));
  }
  return {
    tags,
    tagIds,
    match,
    pinned,
    pin,
    chooseTag,
    clearTags,
    setMatch,
    mutate,
  };
}
