import { useEffect, useState } from 'react';
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { logout } from './lib/api';
import { AdminProvider, useAdmin } from './lib/adminContext';
import { ToastProvider } from './components/Toast';
import { Detail, DetailRedirect } from './pages/Detail';
import { Gallery } from './pages/Gallery';
import { Health } from './pages/Health';
import { Login } from './pages/Login';
import { NotFound } from './pages/NotFound';

function GlobalSearch(): JSX.Element {
  const navigate = useNavigate();
  const [term, setTerm] = useState('');

  return (
    <form
      className="global-search"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        const query = term.trim();
        navigate(query ? `/t?q=${encodeURIComponent(query)}` : '/');
      }}
    >
      <label className="visually-hidden" htmlFor="global-search">
        Search templates
      </label>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        id="global-search"
        type="search"
        value={term}
        placeholder="Search name, subject, or description"
        onChange={(event) => setTerm(event.target.value)}
      />
      <kbd>/</kbd>
    </form>
  );
}

function TopBar(): JSX.Element {
  const { isAdmin, setAdmin } = useAdmin();
  const navigate = useNavigate();

  const signOut = async (): Promise<void> => {
    try {
      await logout();
    } catch {
      // the local marker still clears; the cookie expires server-side
    }
    setAdmin(false);
    navigate('/');
  };

  return (
    <header className="topbar">
      <Link to="/" className="brand">
        ALON · Template Gallery
      </Link>
      <GlobalSearch />
      <nav className="topbar-actions" aria-label="Account">
        <Link to="/health" className="status-link">
          <span className="status-dot status-active" aria-hidden="true" />
          System health
        </Link>
        {isAdmin ? (
          <>
            <span className="account-role">Admin</span>
            <button type="button" className="button button-ghost" onClick={() => void signOut()}>
              Sign out
            </button>
          </>
        ) : (
          <Link to="/login" className="button button-ghost">
            Sign in
          </Link>
        )}
      </nav>
    </header>
  );
}

function ScrollToTop(): null {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function KeyboardShortcuts(): null {
  const location = useLocation();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const onGallery = location.pathname === '/' || location.pathname === '/t';
      const field = document.getElementById(onGallery ? 'gallery-search' : 'global-search');
      if (field instanceof HTMLInputElement) {
        event.preventDefault();
        field.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [location.pathname]);
  return null;
}

function Shell(): JSX.Element {
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <TopBar />
      <KeyboardShortcuts />
      <ScrollToTop />
      <main id="main" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Gallery />} />
          <Route path="/t" element={<Gallery />} />
          <Route path="/t/:slug" element={<DetailRedirect />} />
          <Route path="/t/:slug/edit" element={<Detail />} />
          <Route path="/t/:slug/versions/:version" element={<Detail />} />
          <Route path="/t/:slug/:tab" element={<Detail />} />
          <Route path="/login" element={<Login />} />
          <Route path="/health" element={<Health />} />
          <Route path="/system" element={<Navigate to="/health" replace />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
    </div>
  );
}

export function App(): JSX.Element {
  return (
    <ToastProvider>
      <AdminProvider>
        <Shell />
      </AdminProvider>
    </ToastProvider>
  );
}
