import { useEffect, useMemo, useRef, useState } from 'react';
import { copyText, downloadBlob, formatBytes, lineCount } from '../lib/format';
import { useToast } from './Toast';

const MAX_LINES = 3000;
const WRAP_KEY = 'tg.wrap';

interface SourceViewerProps {
  html: string;
  plainText: string | null;
  slug: string;
  version: number;
}

export function SourceViewer({ html, plainText, slug, version }: SourceViewerProps): JSX.Element {
  const toast = useToast();
  const preRef = useRef<HTMLPreElement>(null);
  const [showAll, setShowAll] = useState(false);
  const [wrap, setWrap] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage?.getItem(WRAP_KEY) === '1';
  });
  const [mode, setMode] = useState<'html' | 'text'>('html');

  useEffect(() => {
    setShowAll(false);
  }, [html]);

  useEffect(() => {
    window.localStorage?.setItem(WRAP_KEY, wrap ? '1' : '0');
  }, [wrap]);

  const text = mode === 'html' ? html : (plainText ?? '');
  const lines = useMemo(() => text.split('\n'), [text]);
  const totalLines = lineCount(text);
  const visible = showAll ? text : lines.slice(0, MAX_LINES).join('\n');
  const truncated = !showAll && totalLines > MAX_LINES;
  const bytes = new Blob([text]).size;

  const copy = async (): Promise<void> => {
    const ok = await copyText(text);
    if (ok) {
      toast.push(`HTML copied — v${version}, ${formatBytes(bytes)}`, 'success');
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      if (preRef.current) {
        range.selectNodeContents(preRef.current);
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      toast.push("Couldn't access the clipboard. The source is selected — press ⌘C to copy.", 'error');
    }
  };

  const download = (): void => {
    downloadBlob(text, `${slug}-v${version}.html`, 'text/html;charset=utf-8');
    toast.push(`Downloaded ${slug}-v${version}.html (${formatBytes(bytes)})`, 'success');
  };

  return (
    <section className="source-panel" aria-label="Source">
      <div className="source-toolbar">
        <div className="segmented" role="group" aria-label="Source mode">
          <button
            type="button"
            className={`segment${mode === 'html' ? ' is-active' : ''}`}
            aria-pressed={mode === 'html'}
            onClick={() => setMode('html')}
          >
            HTML
          </button>
          <button
            type="button"
            className={`segment${mode === 'text' ? ' is-active' : ''}`}
            aria-pressed={mode === 'text'}
            onClick={() => setMode('text')}
            disabled={!plainText}
            title={plainText ? undefined : 'This version has no plain-text body'}
          >
            Plain text
          </button>
        </div>
        <span className="source-meta">
          {formatBytes(bytes)} · {totalLines} lines
        </span>
        <label className="checkbox-row wrap-toggle">
          <input type="checkbox" checked={wrap} onChange={(event) => setWrap(event.target.checked)} />
          <span>Wrap lines</span>
        </label>
        <button type="button" className="button button-secondary" onClick={copy}>
          Copy HTML
        </button>
        <button type="button" className="button button-secondary" onClick={download}>
          Download
        </button>
      </div>

      {text === '' ? (
        <p className="source-empty">This version has no stored HTML.</p>
      ) : (
        <>
          <pre
            ref={preRef}
            className={`code-block${wrap ? ' is-wrapped' : ''}`}
            tabIndex={0}
            role="region"
            aria-label="Template HTML source"
          >
            <code>{visible}</code>
          </pre>
          {truncated ? (
            <div className="source-truncated">
              <p>
                Showing the first {MAX_LINES.toLocaleString()} of {totalLines.toLocaleString()} lines.
              </p>
              <button type="button" className="button button-secondary" onClick={() => setShowAll(true)}>
                Show all {totalLines.toLocaleString()} lines
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
