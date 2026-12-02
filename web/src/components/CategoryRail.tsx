import { Link } from 'react-router-dom';
import type { GalleryState } from '../lib/urlState';

interface CategoryRailProps {
  state: GalleryState;
  categories: string[];
  onChange: (next: GalleryState) => void;
}

export function CategoryRail({ state, categories, onChange }: CategoryRailProps): JSX.Element {
  const selectCategory = (category: string): void => {
    onChange({ ...state, category, page: 1 });
  };

  return (
    <aside className="category-rail" aria-label="Categories">
      <nav>
        <ul className="rail-list">
          <li>
            <button
              type="button"
              className={`rail-item${state.category === '' && state.status !== 'archived' ? ' is-current' : ''}`}
              aria-current={state.category === '' && state.status !== 'archived' ? 'page' : undefined}
              onClick={() => selectCategory('')}
            >
              All templates
            </button>
          </li>
          {categories.map((category) => (
            <li key={category}>
              <button
                type="button"
                className={`rail-item${state.category === category ? ' is-current' : ''}`}
                aria-current={state.category === category ? 'page' : undefined}
                onClick={() => selectCategory(category)}
              >
                {category}
              </button>
            </li>
          ))}
        </ul>
        <hr className="rail-divider" />
        <ul className="rail-list">
          <li>
            <button
              type="button"
              className={`rail-item${state.status === 'archived' ? ' is-current' : ''}`}
              aria-current={state.status === 'archived' ? 'page' : undefined}
              onClick={() => onChange({ ...state, status: 'archived', page: 1 })}
            >
              Archived
            </button>
          </li>
        </ul>
      </nav>
      <Link to="/health" className="rail-item rail-health">
        System health
      </Link>
    </aside>
  );
}
