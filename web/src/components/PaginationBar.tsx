import { pageCount } from '../lib/urlState';

interface PaginationBarProps {
  page: number;
  size: number;
  total: number;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
}

function pageWindow(current: number, last: number): Array<number | 'gap'> {
  if (last <= 7) return Array.from({ length: last }, (_, index) => index + 1);
  const pages = new Set<number>([1, last, current]);
  for (let offset = -2; offset <= 2; offset += 1) {
    const candidate = current + offset;
    if (candidate > 1 && candidate < last) pages.add(candidate);
  }
  const sorted = Array.from(pages).sort((a, b) => a - b);
  const result: Array<number | 'gap'> = [];
  let previous = 0;
  for (const value of sorted) {
    if (previous !== 0 && value - previous > 1) result.push('gap');
    result.push(value);
    previous = value;
  }
  return result;
}

export function PaginationBar({
  page,
  size,
  total,
  onPage,
  onSize,
}: PaginationBarProps): JSX.Element {
  const last = pageCount(total, size);
  const current = Math.min(Math.max(1, page), last);
  const items = pageWindow(current, last);

  return (
    <nav className="pagination" aria-label="Pagination">
      <button
        type="button"
        className="button button-ghost"
        onClick={() => onPage(current - 1)}
        disabled={current <= 1}
      >
        ‹ Prev
      </button>
      <div className="pagination-pages">
        {items.map((item, index) =>
          item === 'gap' ? (
            <span key={`gap-${index}`} className="pagination-gap" aria-hidden="true">
              …
            </span>
          ) : (
            <button
              key={item}
              type="button"
              className={`button button-ghost pagination-page${
                item === current ? ' is-active' : ''
              }`}
              aria-label={`Page ${item}`}
              aria-current={item === current ? 'page' : undefined}
              onClick={() => onPage(item)}
            >
              {item}
            </button>
          ),
        )}
      </div>
      <button
        type="button"
        className="button button-ghost"
        onClick={() => onPage(current + 1)}
        disabled={current >= last}
      >
        Next ›
      </button>
      <span className="pagination-summary">
        Page {current} of {last}
      </span>
      <label className="page-size">
        <span>Per page</span>
        <select
          value={size}
          onChange={(event) => onSize(Number.parseInt(event.target.value, 10))}
          aria-label="Templates per page"
        >
          <option value={24}>24</option>
          <option value={48}>48</option>
          <option value={96}>96</option>
        </select>
      </label>
    </nav>
  );
}
