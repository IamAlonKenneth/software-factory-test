import type { GalleryState, SortOption, StatusOption } from '../lib/urlState';
import { activeFilterCount, DEFAULT_STATUS } from '../lib/urlState';

interface FilterBarProps {
  state: GalleryState;
  onChange: (next: GalleryState) => void;
  categories: string[];
  tags: string[];
  agents: string[];
}

const STATUS_OPTIONS: Array<{ value: StatusOption; label: string }> = [
  { value: 'open', label: 'All active + draft' },
  { value: 'active', label: 'Active' },
  { value: 'draft', label: 'Draft' },
  { value: 'archived', label: 'Archived' },
];

const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: 'updated_at', label: 'Recently updated' },
  { value: 'created_at', label: 'Recently created' },
  { value: 'name', label: 'Name A–Z' },
];

export function FilterBar({ state, onChange, categories, tags, agents }: FilterBarProps): JSX.Element {
  const filters = activeFilterCount(state);
  const update = (patch: Partial<GalleryState>): void => {
    onChange({ ...state, ...patch, page: 1 });
  };

  const toggleTag = (tag: string): void => {
    const next = state.tags.includes(tag)
      ? state.tags.filter((value) => value !== tag)
      : [...state.tags, tag];
    update({ tags: next.sort((a, b) => a.localeCompare(b)) });
  };

  const toggleAgent = (agent: string): void => {
    const next = state.sourceAgents.includes(agent)
      ? state.sourceAgents.filter((value) => value !== agent)
      : [...state.sourceAgents, agent];
    update({ sourceAgents: next.sort((a, b) => a.localeCompare(b)) });
  };

  const clearFilters = (): void => {
    onChange({ ...state, category: '', tags: [], sourceAgents: [], status: DEFAULT_STATUS, page: 1 });
  };

  return (
    <section className="filter-bar" aria-label="Filters">
      <div className="filter-row">
        <label className="select-control">
          <span>Category</span>
          <select
            value={state.category}
            onChange={(event) => update({ category: event.target.value })}
          >
            <option value="">All categories</option>
            {categories.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </label>

        <div className="segmented" role="group" aria-label="Status">
          {STATUS_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`segment${state.status === option.value ? ' is-active' : ''}`}
              aria-pressed={state.status === option.value}
              onClick={() => update({ status: option.value })}
            >
              {option.label}
            </button>
          ))}
        </div>

        <details className="filter-popover">
          <summary className="button button-secondary">
            Tags{state.tags.length > 0 ? ` (${state.tags.length})` : ''}
          </summary>
          <div className="popover-panel">
            {tags.length === 0 ? (
              <p className="popover-empty">No tags on this page</p>
            ) : (
              tags.map((tag) => (
                <label key={tag} className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={state.tags.includes(tag)}
                    onChange={() => toggleTag(tag)}
                  />
                  <span>{tag}</span>
                </label>
              ))
            )}
          </div>
        </details>

        {agents.length > 1 ? (
          <details className="filter-popover">
            <summary className="button button-secondary">
              Source agent{state.sourceAgents.length > 0 ? ` (${state.sourceAgents.length})` : ''}
            </summary>
            <div className="popover-panel">
              {agents.map((agent) => (
                <label key={agent} className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={state.sourceAgents.includes(agent)}
                    onChange={() => toggleAgent(agent)}
                  />
                  <span>{agent}</span>
                </label>
              ))}
            </div>
          </details>
        ) : null}

        <label className="select-control">
          <span>Sort</span>
          <select
            value={state.sort}
            onChange={(event) => update({ sort: event.target.value as SortOption })}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        {filters > 0 ? (
          <button type="button" className="button button-ghost clear-filters" onClick={clearFilters}>
            Clear filters
          </button>
        ) : null}
      </div>

      {filters > 0 ? (
        <ul className="active-chips" aria-label="Active filters">
          {state.category ? (
            <li>
              <button type="button" className="chip" onClick={() => update({ category: '' })}>
                category: {state.category} <span aria-hidden="true">×</span>
                <span className="visually-hidden">Remove category filter</span>
              </button>
            </li>
          ) : null}
          {state.tags.map((tag) => (
            <li key={`tag-${tag}`}>
              <button type="button" className="chip" onClick={() => toggleTag(tag)}>
                tag: {tag} <span aria-hidden="true">×</span>
                <span className="visually-hidden">Remove tag filter</span>
              </button>
            </li>
          ))}
          {state.sourceAgents.map((agent) => (
            <li key={`agent-${agent}`}>
              <button type="button" className="chip" onClick={() => toggleAgent(agent)}>
                agent: {agent} <span aria-hidden="true">×</span>
                <span className="visually-hidden">Remove agent filter</span>
              </button>
            </li>
          ))}
          {state.status !== DEFAULT_STATUS ? (
            <li>
              <button
                type="button"
                className="chip"
                onClick={() => update({ status: DEFAULT_STATUS })}
              >
                status: {state.status} <span aria-hidden="true">×</span>
                <span className="visually-hidden">Reset status filter</span>
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </section>
  );
}
