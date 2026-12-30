import { chatTarget } from '../../../public/card-click.js';
import { useBoard } from '../lib/board-query.ts';
import { transcriptAccess, harnessNames, isCodex } from '../lib/agents.ts';
import { preferenceStorage } from '../../../public/preferences.js';
import { usePreferenceError } from '../lib/preference-errors.ts';
import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { projectName } from '../../../public/board-model.js';
import { request } from '../lib/api.ts';
import type { ChatData } from '../lib/types.ts';
import { CodexLink, TaskMarkdown } from './task-shared.tsx';

export function TranscriptPage() {
  const id = decodeURIComponent(location.pathname.split('/').at(-1) || '');
  const list = useRef<HTMLOListElement>(null);
  const [notice, setNotice] = useState('');
  const preferenceError = usePreferenceError();
  const { board, error } = useBoard();
  const task = board?.tasks.find((t) => t.id === id);
  const { blocked, notice: sourceNotice } = transcriptAccess(
    task,
    board?.instances,
  );
  const query = useInfiniteQuery({
    queryKey: [
      'transcript',
      id,
      task?.transcriptRevision,
      blocked,
      // Outside the loaded window only the backend knows the owner. Drop
      // cached pages and recheck access when profile membership changes.
      task ? undefined : board?.instances.map((profile) => profile.id),
    ],
    enabled: !!board && !blocked,
    gcTime: 0,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      request<ChatData>(
        '/api/chats/' +
          encodeURIComponent(id) +
          (pageParam ? '?' + new URLSearchParams({ before: pageParam }) : ''),
        { signal },
      ),
    getNextPageParam: (last: ChatData) => last.nextCursor || undefined,
    retry: false,
  });
  const data =
    blocked || (query.isError && !query.isFetchNextPageError)
      ? undefined
      : query.data;
  const chat = data?.pages[0];
  const pages =
    data?.pages
      .map((page, index) => ({
        data: page,
        key: data.pageParams[index] || 'latest',
      }))
      .reverse() || [];
  const count = pages.reduce(
    (total, page) => total + page.data.messages.length,
    0,
  );
  useEffect(() => {
    document.body.classList.remove('board-page');
    let theme = 'system';
    try {
      const saved = preferenceStorage.getItem('jab-theme');
      if (saved === 'light' || saved === 'dark') theme = saved;
    } catch {
      /* Browser storage is optional. */
    }
    document.documentElement.dataset.theme = theme;
    return () => document.body.classList.add('board-page');
  }, []);
  useEffect(() => {
    document.title = chat ? chat.title + ' · JAB' : 'Chat · JAB';
  }, [chat?.title]);
  const state =
    blocked ||
    error?.message ||
    notice ||
    preferenceError ||
    query.error?.message ||
    (query.isPending
      ? 'Loading messages…'
      : !count
        ? 'No saved messages were found.'
        : sourceNotice || '');
  return (
    <>
      <header className="masthead">
        <div className="shell masthead-inner">
          <a className="wordmark" aria-label="JAB" href="/">
            <span className="mark" aria-hidden="true" />
            jab.
          </a>
        </div>
      </header>
      <main className="shell chat-page">
        <h1 id="chat-title" dir="auto">
          {chat?.title || 'Chat'}
        </h1>
        <p id="chat-context">
          {['Read-only chat', projectName(chat?.project), chat?.instance]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <CodexLink
          id="open-codex"
          url={
            task && !isCodex(task)
              ? chatTarget(task)
              : chatTarget({ ...chat, id })
          }
          notify={setNotice}
        >
          Open in {harnessNames[task?.harness ?? chat?.harness ?? 'codex']} ↗
        </CodexLink>
        <p id="chat-state" role="status">
          {state}
        </p>
        <button
          id="older"
          type="button"
          hidden={!data || !query.hasNextPage}
          disabled={query.isFetching}
          aria-busy={query.isFetching || undefined}
          onClick={async () => {
            const anchor = list.current?.firstElementChild;
            await query.fetchNextPage();
            requestAnimationFrame(() => {
              if (anchor?.isConnected)
                anchor.scrollIntoView({ block: 'start' });
            });
          }}
        >
          Load earlier messages
        </button>
        <ol ref={list} id="chat-messages" className="chat-messages">
          {pages.map((page) =>
            page.data.messages.map((message, index) => (
              <li
                className="chat-message"
                data-role={message.role}
                key={page.key + ':' + index}
              >
                <h2>{message.role}</h2>
                <div className="markdown">
                  <TaskMarkdown text={message.text} />
                </div>
              </li>
            )),
          )}
        </ol>
      </main>
    </>
  );
}
