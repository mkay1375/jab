import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { post, request } from '../lib/api.ts';
import { searchSkills } from '../lib/skill-search.ts';
import { Button } from './ui/button.tsx';

export type Skill = { name: string; path: string };
type Option = Skill & { description: string };

function mentions(text: string, name: string) {
  const escaped = name.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
  return new RegExp(
    '(?:^|[\\s([{])\\$' + escaped + '(?![\\p{L}\\p{N}_-])',
    'u',
  ).test(text);
}

function completion(field: HTMLTextAreaElement) {
  const { value, selectionStart: caret, selectionEnd } = field;
  if (caret !== selectionEnd) return;
  const match = /(?:^|[\s([{])\$([\p{L}\p{N}_-]*)$/u.exec(
    value.slice(0, caret),
  );
  if (!match) return;
  const query = match[1];
  const space =
    caret === value.length ||
    /[\p{L}\p{N}_-]/u.test(value.slice(caret, caret + 1));
  return { start: caret - query.length - 1, end: caret, query, space };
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
  function update(field: HTMLTextAreaElement) {
    setToken(completion(field));
    setIndex(0);
  }
  useLayoutEffect(() => {
    if (caret.current === null) return;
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
  useEffect(() => {
    if (open && active)
      document
        .getElementById(listId + index)
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, index, listId]);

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
      <label htmlFor={listId + '-prompt'}>Prompt</label>
      <textarea
        id={listId + '-prompt'}
        ref={field}
        readOnly={view}
        rows={5}
        maxLength={32000}
        value={prompt}
        dir="auto"
        placeholder={
          disabled
            ? 'Describe the task for Codex…'
            : 'Describe the task for Codex… Type $ to add a skill.'
        }
        aria-autocomplete="list"
        aria-controls={open && matches.length ? listId : undefined}
        aria-activedescendant={open && active ? listId + index : undefined}
        onBlur={() => setToken(undefined)}
        onSelect={(event) => update(event.currentTarget)}
        onChange={(event) => {
          update(event.currentTarget);
          edit(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (!open || event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setToken(undefined);
          } else if (error && event.key === 'Enter') {
            event.preventDefault();
            setRetry(retry + 1);
          } else if (
            active &&
            (event.key === 'ArrowDown' || event.key === 'ArrowUp')
          ) {
            event.preventDefault();
            setIndex(
              (index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) %
                matches.length,
            );
          } else if (
            active &&
            available(active) &&
            (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey))
          ) {
            event.preventDefault();
            choose(active);
          }
        }}
      />
      {open && (
        <div
          className="skill-panel"
          onMouseDown={(event) => event.preventDefault()}
        >
          {error ? (
            <div role="alert">
              {error} <Button onClick={() => setRetry(retry + 1)}>Retry</Button>
            </div>
          ) : !options ? (
            <span role="status">Loading skills…</span>
          ) : !options.length ? (
            <span role="status">No enabled skills for this project.</span>
          ) : !matches.length ? (
            <span role="status">No matching skills.</span>
          ) : (
            <div
              className="skill-list"
              role="listbox"
              aria-label="Skills"
              id={listId}
            >
              {matches.map((skill, i) => (
                <div
                  role="option"
                  key={skill.path}
                  id={listId + i}
                  aria-selected={index === i}
                  aria-disabled={!available(skill)}
                  title={skill.path}
                  onClick={() => available(skill) && choose(skill)}
                >
                  <strong>${skill.name}</strong>
                  <small>{skill.description}</small>
                  {duplicates.has(skill.name) && <small>{skill.path}</small>}
                </div>
              ))}
            </div>
          )}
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
