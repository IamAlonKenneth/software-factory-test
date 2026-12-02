import { pageCount } from '../lib/urlState';

interface ResultCountProps {
  total: number;
  page: number;
  size: number;
  pending?: boolean;
}

export function ResultCount({ total, page, size, pending = false }: ResultCountProps): JSX.Element {
  const pages = pageCount(total, size);
  const noun = total === 1 ? 'template' : 'templates';
  const text = `${total} ${noun} · page ${Math.min(page, pages)} of ${pages}`;
  return (
    <p className={`result-count${pending ? ' is-pending' : ''}`} role="status" aria-live="polite">
      {text}
      {pending ? <span className="result-count-spinner" aria-hidden="true" /> : null}
    </p>
  );
}
