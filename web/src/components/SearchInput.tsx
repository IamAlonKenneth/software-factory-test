import { useEffect, useRef, useState } from 'react';

interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  autoFocus?: boolean;
}

/** Tier-2 search: 250 ms debounce before filtering, per UX §3.2. */
export function SearchInput({ value, onChange, id = 'gallery-search', autoFocus }: SearchInputProps): JSX.Element {
  const [draft, setDraft] = useState(value);
  const mounted = useRef(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      if (draft !== value) onChange(draft);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [draft, value, onChange]);

  return (
    <div className="search-input">
      <span className="search-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
      </span>
      <label className="visually-hidden" htmlFor={id}>
        Search templates
      </label>
      <input
        id={id}
        type="search"
        value={draft}
        autoFocus={autoFocus}
        placeholder="Search name, subject, or description"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && draft.length > 0) {
            event.preventDefault();
            setDraft('');
            onChange('');
          }
        }}
      />
      {draft.length > 0 ? (
        <button
          type="button"
          className="search-clear"
          aria-label="Clear search field"
          onClick={() => {
            setDraft('');
            onChange('');
          }}
        >
          ×
        </button>
      ) : (
        <kbd className="search-kbd">/</kbd>
      )}
    </div>
  );
}
