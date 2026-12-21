import type { ThemePreference } from '../lib/types.ts';
import { Icon } from './icon.tsx';

function BoardPreview({ dark = false }: { dark?: boolean }) {
  return (
    <svg
      className={dark ? 'night' : 'day'}
      viewBox="0 0 190 92"
      preserveAspectRatio="none"
    >
      <rect
        x="17"
        y="13"
        width="156"
        height="102"
        rx="6"
        fill="#192653"
        opacity=".14"
      />
      <rect
        x="18"
        y="12"
        width="154"
        height="100"
        rx="5"
        fill="var(--canvas)"
        stroke="var(--rim)"
        strokeWidth=".8"
      />
      <path
        d="M18 18Q18 12 24 12H166Q172 12 172 18V25H18Z"
        fill="var(--paper)"
      />
      <path d="M18 25H172M35 25V92" stroke="var(--edge)" />
      <path fill="var(--paper)" d="M18 25.5H34.5V92H18Z" />
      <g fill="var(--dash)">
        <circle cx="25" cy="18.5" r="1.7" />
        <circle cx="31" cy="18.5" r="1.7" />
        <circle cx="37" cy="18.5" r="1.7" />
      </g>
      <rect x="22" y="31" width="9" height="9" rx="2.4" fill="var(--logo)" />
      <path
        d="M24.5 33.5V38M26.5 33.5V37M28.5 33.5V35.5"
        stroke="var(--paper)"
        strokeLinecap="round"
      />
      <g fill="var(--dash)">
        <rect x="23" y="46" width="7" height="6" rx="1.5" />
        <rect x="23" y="58" width="7" height="6" rx="1.5" />
        <rect x="23" y="70" width="7" height="6" rx="1.5" />
      </g>
      <rect x="42" y="32" width="40" height="5" rx="2.5" fill="var(--title)" />
      <rect x="147" y="31" width="18" height="7" rx="2.5" fill="var(--logo)" />
      <circle cx="44.5" cy="46" r="2.5" fill="#5a9df1" />
      <circle cx="87.5" cy="46" r="2.5" fill="#a281db" />
      <circle cx="130.5" cy="46" r="2.5" fill="#46b691" />
      <path
        d="M51 46H65M94 46H110M137 46H154"
        stroke="var(--label)"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <g fill="var(--paper)" stroke="var(--edge)" strokeWidth=".8">
        <rect x="42" y="53" width="37" height="21" rx="3" />
        <rect x="42" y="78" width="37" height="20" rx="3" />
        <rect x="85" y="53" width="37" height="28" rx="3" />
        <rect x="85" y="85" width="37" height="18" rx="3" />
        <rect x="128" y="53" width="37" height="18" rx="3" />
        <rect x="128" y="75" width="37" height="21" rx="3" />
      </g>
      <path
        d="M48 60H67M48 66H60M48 85H70M91 60H112M91 66H106M134 60H154M134 82H149M134 88H144"
        fill="none"
        stroke="var(--dash)"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        d="M91 74H100"
        stroke="#ad8bec"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ThemeOptions({
  value,
  onChange,
  disabled,
}: {
  value: ThemePreference;
  onChange: (theme: ThemePreference) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="appearance">
      <legend>Appearance</legend>
      <div className="themes">
        {(['system', 'light', 'dark'] as const).map((theme) => (
          <label className="theme" key={theme}>
            <input
              className="hidden-radio"
              name="theme"
              type="radio"
              id={'theme-' + theme}
              value={theme}
              checked={value === theme}
              onChange={() => onChange(theme)}
              disabled={disabled}
            />
            <span className="preview" aria-hidden="true">
              {theme !== 'dark' && <BoardPreview />}
              {theme !== 'light' && <BoardPreview dark />}
              <span className="selected-check">
                <Icon name="check" />
              </span>
            </span>
            {theme === 'system'
              ? 'System'
              : theme === 'light'
                ? 'Light'
                : 'Dark'}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
