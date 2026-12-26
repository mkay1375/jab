import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Accessibility,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Bug,
  CornerDownLeft,
  FlaskConical,
  GitPullRequest,
  MousePointer2,
  PanelsTopLeft,
  PenLine,
  Puzzle,
  SearchX,
} from 'lucide-react';
import { trackSkillPosition } from './skill-position.ts';
import { post, request } from '../lib/api.ts';
import { searchSkills } from '../lib/skill-search.ts';
import { Button } from './ui/button.tsx';

export type Skill = { name: string; path: string };
type Option = Skill & { description: string };

function skillIcon(name: string) {
  if (name.includes('accessibility')) return Accessibility;
  if (name.includes('design')) return PanelsTopLeft;
  if (name.includes('test')) return FlaskConical;
  if (name.includes('copy-edit')) return PenLine;
  if (name.includes('review')) return GitPullRequest;
  if (name.includes('demo-ui')) return MousePointer2;
  if (name.includes('debug')) return Bug;
  if (name.includes('docs')) return BookOpen;
  return Puzzle;
}

function mentions(text: string, name: string) {
  const escaped = name.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
  return new RegExp(
    '(?:^|[\\s([{])\\$' + escaped + '(?![\\p{L}\\p{N}_-])',
    'u',
  ).test(text);
}

function completion(field: HTMLTextAreaElement, selected: Skill[]) {
  const { value, selectionStart: caret, selectionEnd } = field;
  if (caret !== selectionEnd) return;
  const match = /(?:^|[\s([{])\$([\p{L}\p{N}_-]*)$/u.exec(
    value.slice(0, caret),
  );
  if (!match) return;
  const query = match[1];
  const start = caret - query.length - 1;
  // Replace an attached mention as a whole when editing it in the middle.
  // A new $ can also be typed directly before existing prompt text.
  const word = value.slice(start + 1).match(/^[\p{L}\p{N}_-]*/u)![0];
  const end = selected.some((s) => s.name === word)
    ? start + 1 + word.length
    : caret;
  const space =
    end === value.length || /[\p{L}\p{N}_-]/u.test(value.slice(end, end + 1));
  return { start, end, query, space };
}

export function TodoSkills({
  id,
  instanceId,
  cwd,
  browsed,
  disabled,
  view,
  prompt,
  selected,
  onChange,
}: {
  id: string;
  instanceId: string;
  cwd: string;
  browsed: boolean;
  disabled: boolean;
  view: boolean;
  prompt: string;
  selected: Skill[];
  onChange: (prompt: string, skills: Skill[]) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  const listId = useId();
  const [token, setToken] = useState<ReturnType<typeof completion>>();
  const [index, setIndex] = useState(0);
  const open = !!token && !disabled && !view;
  const panel = useRef<HTMLDivElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const tracker = useRef<ReturnType<typeof trackSkillPosition> | null>(null);
  const lastCaret = useRef<number | null>(null);
  const composing = useRef(false);

  function update(el: HTMLTextAreaElement, input = false) {
    if (composing.current) return;
    const pos =
      el.selectionStart === el.selectionEnd ? el.selectionStart : null;
    if (!input && lastCaret.current === pos) return;
    lastCaret.current = pos;
    const next = completion(el, selected);
    // Keep the rest of the query when moving or editing inside it. Track
    // the unchanged suffix so a new $ before existing prose leaves it intact.
    if (next && token && token.start === next.start) {
      const end = token.end + el.value.length - prompt.length;
      if (
        end > next.end &&
        el.value.slice(end) === prompt.slice(token.end) &&
        /^[\p{L}\p{N}_-]+$/u.test(el.value.slice(next.end, end))
      ) {
        next.end = end;
        next.space = token.space;
      }
    }
    setToken(next);
    setIndex(0);
  }
  useLayoutEffect(() => {
    const el = field.current!;
    const changed = () => {
      if (document.activeElement === el) update(el);
    };
    el.addEventListener('selectionchange', changed);
    return () => el.removeEventListener('selectionchange', changed);
  });
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = trackSkillPosition(
      field.current!,
      mirror.current!,
      panel.current!,
    );
    tracker.current = anchor;
    return () => {
      anchor.dispose();
      tracker.current = null;
    };
  }, [open]);
  useLayoutEffect(() => tracker.current?.follow(), [token, prompt]);

  useLayoutEffect(() => {
    if (caret.current === null) return;
    lastCaret.current = caret.current;
    field.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });
  const [options, setOptions] = useState<Option[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open) {
      setOptions(undefined);
      setError('');
      return;
    }
    let active = true;
    setError('');
    setOptions(undefined);
    void request<Option[]>(
      '/api/todo/skills',
      post({ id, instanceId, cwd, browsed }),
    ).then(
      (rows) => {
        if (active) setOptions(rows);
      },
      (reason) => {
        if (active)
          setError(
            reason instanceof Error ? reason.message : 'Could not load skills.',
          );
      },
    );
    return () => {
      active = false;
    };
  }, [open, id, instanceId, cwd, browsed, retry]);

  const duplicates = useMemo(() => {
    const names = new Set<string>();
    const repeated = new Set<string>();
    for (const { name } of options ?? []) {
      if (names.has(name)) repeated.add(name);
      names.add(name);
    }
    return repeated;
  }, [options]);

  const query = token?.query ?? '';
  const matches = useMemo(
    () => searchSkills(options ?? [], query),
    [options, query],
  );
  const active = matches[index];
  useLayoutEffect(() => {
    if (!open || !active) return;
    // Scroll only the suggestions, never the outer Todo dialog.
    const option = panel.current!.querySelector<HTMLElement>(
      '[aria-selected="true"]',
    )!;
    const list = option.parentElement!;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }, [open, active, index, query]);

  // Older drafts can have attachments with no inline mention.
  const legacy = selected.filter((s) => !mentions(prompt, s.name));
  function edit(text: string, skill?: Skill) {
    const skills = selected.filter(
      (s) =>
        s.path !== skill?.path &&
        s.name !== skill?.name &&
        (legacy.includes(s) || mentions(text, s.name)),
    );
    if (skill) skills.push(skill);
    onChange(text, skills);
  }
  function choose({ name, path }: Skill) {
    if (!token) return;
    const suffix = prompt.slice(token.end);
    const prefix =
      prompt.slice(0, token.start) + '$' + name + (token.space ? ' ' : '');
    const text = prefix + suffix;
    caret.current = prefix.length + (suffix.startsWith(' ') ? 1 : 0);
    setToken(undefined);
    edit(text, { name, path });
  }
  function available(skill: Skill) {
    return (
      token &&
      prompt.length -
        (token.end - token.start) +
        skill.name.length +
        1 +
        Number(token.space) <=
        32000 &&
      (selected.length < 50 ||
        selected.some((s) => s.path === skill.path || s.name === skill.name))
    );
  }
  return (
    <div className="form-field">
      <div className="skill-heading">
        <label htmlFor={listId + '-prompt'}>Prompt</label>
        {!disabled && !view && (
          <span id={listId + '-hint'}>
            Type <kbd>$</kbd> to add a skill
          </span>
        )}
      </div>
      <div className="skill-input">
        {open && (
          <div className="skill-mirror" ref={mirror} aria-hidden="true">
            {prompt.slice(0, token.start)}
            <mark>{'$' + token.query}</mark>
            {prompt.slice(token.start + 1 + token.query.length)}
            {'\u200b'}
          </div>
        )}
        <textarea
          id={listId + '-prompt'}
          ref={field}
          readOnly={view}
          rows={5}
          maxLength={32000}
          value={prompt}
          dir="auto"
          placeholder="Describe the task for Codex…"
          aria-describedby={!disabled && !view ? listId + '-hint' : undefined}
          aria-autocomplete="list"
          aria-controls={open && matches.length ? listId : undefined}
          aria-activedescendant={open && active ? listId + index : undefined}
          onBlur={() => {
            lastCaret.current = null;
            setToken(undefined);
          }}
          onClick={(event) => update(event.currentTarget, !open)}
          onKeyUp={(event) => {
            if (
              event.key.startsWith('Arrow') ||
              event.key === 'Home' ||
              event.key === 'End'
            )
              update(event.currentTarget);
          }}
          onCompositionStart={() => {
            composing.current = true;
            setToken(undefined);
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            update(event.currentTarget, true);
          }}
          onChange={(event) => {
            update(event.currentTarget, true);
            edit(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (!open || event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setToken(undefined);
            } else if (panel.current?.hidden) {
              return;
            } else if (error && event.key === 'Enter') {
              event.preventDefault();
              setRetry(retry + 1);
            } else if (
              active &&
              (event.key === 'ArrowDown' || event.key === 'ArrowUp')
            ) {
              event.preventDefault();
              setIndex(
                (index +
                  (event.key === 'ArrowDown' ? 1 : -1) +
                  matches.length) %
                  matches.length,
              );
            } else if (
              active &&
              available(active) &&
              (event.key === 'Enter' ||
                (event.key === 'Tab' && !event.shiftKey))
            ) {
              event.preventDefault();
              choose(active);
            }
          }}
        />
      </div>
      {open && (
        <div
          ref={panel}
          popover="manual"
          className="skill-panel"
          onMouseDown={(event) => event.preventDefault()}
        >
          <div className="skill-popover">
            <div className="skill-content">
              {error ? (
                <div role="alert">
                  {error}{' '}
                  <Button onClick={() => setRetry(retry + 1)}>Retry</Button>
                </div>
              ) : !options ? (
                <span role="status">Loading skills…</span>
              ) : !options.length ? (
                <span role="status">No enabled skills for this project.</span>
              ) : !matches.length ? (
                <span role="status">
                  <SearchX size={17} aria-hidden="true" />
                  No matching skills.
                </span>
              ) : (
                <div
                  className="skill-list"
                  role="listbox"
                  aria-label="Skills"
                  style={{
                    height: duplicates.size
                      ? undefined
                      : Math.min(3, matches.length) * 52,
                  }}
                  id={listId}
                >
                  {matches.map((skill, i) => {
                    const Glyph = skillIcon(skill.name);
                    return (
                      <div
                        role="option"
                        key={skill.path}
                        id={listId + i}
                        aria-selected={index === i}
                        aria-disabled={!available(skill)}
                        title={[skill.description, skill.path]
                          .filter(Boolean)
                          .join('\n')}
                        onPointerMove={(event) => {
                          if (
                            event.pointerType === 'mouse' &&
                            (event.movementX || event.movementY)
                          )
                            setIndex(i);
                        }}
                        onClick={() => available(skill) && choose(skill)}
                      >
                        <Glyph
                          size={18}
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <div>
                          <strong>${skill.name}</strong>
                          <small>{skill.description}</small>
                          {duplicates.has(skill.name) && (
                            <small className="skill-path">{skill.path}</small>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <SkillKeys index={index} count={matches.length} />
          </div>
        </div>
      )}
      {legacy.length > 0 && (
        <div className="skill-bar">
          {legacy.map((s) =>
            view ? (
              <span key={s.path} title={s.path}>
                ${s.name}
              </span>
            ) : (
              <Button
                key={s.path}
                title={s.path}
                aria-label={'Remove ' + s.name}
                className="skill-chip"
                onClick={() =>
                  onChange(
                    prompt,
                    selected.filter((item) => item.path !== s.path),
                  )
                }
              >
                ${s.name} ×
              </Button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

function SkillKeys({ index, count }: { index: number; count: number }) {
  return (
    <div className="skill-keys" aria-hidden="true">
      {count > 0 && (
        <>
          <span>
            <kbd>
              <ArrowUp />
            </kbd>
            <kbd>
              <ArrowDown />
            </kbd>{' '}
            {index + 1} of {count}
          </span>
          <span>
            <kbd>
              <CornerDownLeft />
            </kbd>{' '}
            Insert
          </span>
        </>
      )}
      <span>
        <kbd>esc</kbd> Close
      </span>
    </div>
  );
}
