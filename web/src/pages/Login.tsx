import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiClientError, login } from '../lib/api';
import { useAdmin } from '../lib/adminContext';

function safeReturnTo(value: string | null): string {
  if (!value) return '/';
  if (!value.startsWith('/') || value.startsWith('//')) return '/';
  return value;
}

export function Login(): JSX.Element {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { isAdmin, setAdmin } = useAdmin();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const returnTo = safeReturnTo(params.get('return_to'));

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (saving) return;
    if (password.length === 0) {
      setError('Enter the admin password.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await login(password);
      setAdmin(true);
      navigate(returnTo, { replace: true });
    } catch (caught) {
      setError(
        caught instanceof ApiClientError && caught.status === 401
          ? 'Invalid admin password.'
          : "Couldn't sign in. The server didn't respond.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="content-region login-region">
      <h1>Sign in</h1>
      <p>Editing template metadata needs the admin account. Browsing and export stay public.</p>
      {isAdmin ? (
        <div className="login-card card">
          <p>You&apos;re signed in as the admin.</p>
          <Link className="button button-primary" to={returnTo}>
            Continue
          </Link>
        </div>
      ) : (
        <form className="login-card card" onSubmit={(event) => void submit(event)}>
          <div className="field">
            <label htmlFor="admin-password">Admin password</label>
            <input
              id="admin-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                if (error) setError(null);
              }}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'login-error' : undefined}
            />
          </div>
          {error ? (
            <p id="login-error" className="field-error" role="alert">
              {error}
            </p>
          ) : null}
          <button type="submit" className="button button-primary" disabled={saving}>
            {saving ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      )}
      <p>
        <Link to="/">Back to gallery</Link>
      </p>
    </main>
  );
}
