interface ErrorStateProps {
  title?: string;
  body?: string;
  requestId?: string | null;
  onRetry?: () => void;
  inline?: boolean;
}

export function ErrorState({
  title = "We couldn't load the gallery",
  body = "The server didn't respond. Your search and filters are still here.",
  requestId = null,
  onRetry,
  inline = false,
}: ErrorStateProps): JSX.Element {
  return (
    <section
      className={`error-state${inline ? ' error-state-inline' : ''}`}
      role="alert"
      aria-labelledby="error-heading"
    >
      <h2 id="error-heading">{title}</h2>
      <p>{body}</p>
      <div className="error-actions">
        {onRetry ? (
          <button type="button" className="button button-primary" onClick={onRetry}>
            Try again
          </button>
        ) : null}
        {requestId ? (
          <details className="error-request">
            <summary>Request reference</summary>
            <code>{requestId}</code>
          </details>
        ) : null}
      </div>
    </section>
  );
}
