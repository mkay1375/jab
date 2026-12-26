import { useEffect, useMemo, useState } from 'react';
import { post, request } from '../lib/api.ts';
import { Button } from './ui/button.tsx';

export type Skill = { name: string; path: string };
type Option = Skill & { description: string };

export function TodoSkills({
  id,
  instanceId,
  cwd,
  browsed,
  disabled,
  view,
  selected,
  onChange,
}: {
  id: string;
  instanceId: string;
  cwd: string;
  browsed: boolean;
  disabled: boolean;
  view: boolean;
  selected: Skill[];
  onChange: (skills: Skill[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<Option[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open || disabled) return;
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
  }, [open, disabled, id, instanceId, cwd, browsed, retry]);

  const duplicates = useMemo(() => {
    const names = new Set<string>();
    const repeated = new Set<string>();
    for (const { name } of options ?? []) {
      if (names.has(name)) repeated.add(name);
      names.add(name);
    }
    return repeated;
  }, [options]);

  const filter = query.trim().toLowerCase();
  const matches = options?.filter((s) =>
    (s.name + ' ' + s.description).toLowerCase().includes(filter),
  );
  const remove = (path: string) =>
    onChange(selected.filter((s) => s.path !== path));
  return (
    <section className="todo-skills" aria-label="Skills">
      <div className="skill-bar">
        {!view && (
          <Button
            disabled={disabled}
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
              setQuery('');
            }}
          >
            {open ? 'Done choosing' : 'Choose skills'}
          </Button>
        )}
        {selected.map((s) =>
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
              onClick={() => remove(s.path)}
            >
              ${s.name} ×
            </Button>
          ),
        )}
      </div>
      {open && !disabled && (
        <div className="skill-panel">
          {error ? (
            <div role="alert">
              {error} <Button onClick={() => setRetry(retry + 1)}>Retry</Button>
            </div>
          ) : !options ? (
            <span role="status">Loading skills…</span>
          ) : !options.length ? (
            <span role="status">No enabled skills for this project.</span>
          ) : (
            <>
              <input
                type="search"
                aria-label="Search skills"
                placeholder="Search skills…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.preventDefault();
                }}
              />
              <div className="skill-list">
                {!matches?.length && (
                  <span role="status">No matching skills.</span>
                )}
                {matches?.map(({ name, path, description }) => {
                  const previous = selected.find((s) => s.path === path);
                  const checked = previous?.name === name;
                  return (
                    <label key={path} title={path}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!previous && selected.length >= 50}
                        onChange={() =>
                          checked
                            ? remove(path)
                            : onChange([
                                ...selected.filter((s) => s.path !== path),
                                { name, path },
                              ])
                        }
                      />
                      <span>
                        <strong>{name}</strong>
                        <small>{description}</small>
                        {duplicates.has(name) && <small>{path}</small>}
                      </span>
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
