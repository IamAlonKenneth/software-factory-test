import { Link, useLocation } from 'react-router-dom';

export function NotFound(): JSX.Element {
  const location = useLocation();
  return (
    <main className="content-region error-page">
      <p className="overline">404 · not_found</p>
      <h1>That page doesn&apos;t exist</h1>
      <p>
        The path may be mistyped. The attempted URL is kept below for diagnosis.
      </p>
      <p>
        <code>{location.pathname}</code>
      </p>
      <div className="error-actions">
        <Link className="button button-primary" to="/">
          Go to gallery
        </Link>
        <Link className="button button-secondary" to="/health">
          System health
        </Link>
      </div>
    </main>
  );
}
