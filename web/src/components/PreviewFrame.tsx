import { useState } from 'react';

interface PreviewFrameProps {
  html: string;
  name: string;
  version: number;
}

/**
 * Sandboxed email preview (Architecture §8.2): `sandbox=""` deliberately omits
 * allow-scripts AND allow-same-origin, so the document cannot script the app or
 * read its origin. Only the sanitized preview_html is ever rendered here.
 */
export function PreviewFrame({ html, name, version }: PreviewFrameProps): JSX.Element {
  const [loaded, setLoaded] = useState(false);
  const title = `Preview of ${name}, version ${version}`;

  const openInNewTab = (): void => {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  };

  return (
    <section className="preview-panel" aria-label="Preview">
      <div className="preview-toolbar">
        <span className="preview-toolbar-label">Desktop · 600 px</span>
        <button type="button" className="button button-secondary" onClick={openInNewTab} disabled={!html}>
          Open in new tab
        </button>
      </div>
      <div className="preview-frame-wrap" aria-busy={!loaded}>
        {!loaded ? (
          <div className="preview-loading" aria-hidden="true">
            <span className="preview-spinner" />
            <span>Rendering preview…</span>
          </div>
        ) : null}
        <iframe
          className="preview-frame"
          title={title}
          aria-describedby="preview-description"
          sandbox=""
          referrerPolicy="no-referrer"
          tabIndex={0}
          srcDoc={html}
          onLoad={() => setLoaded(true)}
        />
      </div>
      <p id="preview-description" className="visually-hidden">
        Sandboxed email preview. Scripts are disabled. Use the Source tab for the raw HTML.
      </p>
    </section>
  );
}
