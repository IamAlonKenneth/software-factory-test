import type { TemplateVariable } from '../lib/api';
import { copyText } from '../lib/format';
import { useToast } from './Toast';

function exampleText(example: unknown): string {
  if (example === undefined || example === null || example === '') return '—';
  if (typeof example === 'string') return example;
  return JSON.stringify(example);
}

export function VariablesTable({ variables }: { variables: TemplateVariable[] }): JSX.Element {
  const toast = useToast();

  if (variables.length === 0) {
    return (
      <section className="panel-empty" aria-label="Variables">
        <h2>No variables declared</h2>
        <p>
          This version doesn&apos;t declare merge variables. Any personalization tokens in the HTML
          are hard-coded.
        </p>
      </section>
    );
  }

  const copyToken = async (name: string): Promise<void> => {
    const ok = await copyText(`{{${name}}}`);
    toast.push(ok ? `Copied {{${name}}}` : 'Couldn’t access the clipboard.', ok ? 'success' : 'error');
  };

  return (
    <section className="variables-panel" aria-labelledby="variables-heading">
      <h2 id="variables-heading" className="panel-heading">
        {variables.length} {variables.length === 1 ? 'variable' : 'variables'}
      </h2>
      <div className="variables-scroll">
        <table className="variables-table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Required</th>
              <th scope="col">Example</th>
              <th scope="col">
                <span className="visually-hidden">Copy token</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {variables.map((variable) => (
              <tr key={variable.name}>
                <td>
                  <code>{variable.name}</code>
                </td>
                <td>
                  {variable.required ? (
                    <span className="badge badge-required">required</span>
                  ) : (
                    <span className="muted">optional</span>
                  )}
                </td>
                <td>
                  {exampleText(variable.example) === '—' ? (
                    <span className="missing-example" title="No example value provided">
                      — <span aria-hidden="true">⚠</span>
                    </span>
                  ) : (
                    <code>{exampleText(variable.example)}</code>
                  )}
                </td>
                <td>
                  <button
                    type="button"
                    className="button button-ghost button-small"
                    onClick={() => void copyToken(variable.name)}
                    aria-label={`Copy token for ${variable.name}`}
                  >
                    Copy
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
