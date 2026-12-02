import { Link, useNavigate } from 'react-router-dom';

export type DetailTab = 'preview' | 'source' | 'variables' | 'versions';

const TABS: Array<{ key: DetailTab; label: string }> = [
  { key: 'preview', label: 'Preview' },
  { key: 'source', label: 'Source' },
  { key: 'variables', label: 'Variables' },
  { key: 'versions', label: 'Versions' },
];

interface TabsProps {
  slug: string;
  active: DetailTab;
}

export function Tabs({ slug, active }: TabsProps): JSX.Element {
  const navigate = useNavigate();
  const index = TABS.findIndex((tab) => tab.key === active);

  const move = (delta: number): void => {
    const next = TABS[(index + delta + TABS.length) % TABS.length]!;
    navigate(`/t/${encodeURIComponent(slug)}/${next.key}`);
  };

  return (
    <div
      className="tabbar"
      role="tablist"
      aria-label="Template sections"
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          move(1);
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          move(-1);
        }
      }}
    >
      {TABS.map((tab) => (
        <Link
          key={tab.key}
          to={`/t/${encodeURIComponent(slug)}/${tab.key}`}
          role="tab"
          aria-selected={tab.key === active}
          tabIndex={tab.key === active ? 0 : -1}
          className={`tab${tab.key === active ? ' is-active' : ''}`}
        >
          {tab.label}
        </Link>
      ))}
    </div>
  );
}
