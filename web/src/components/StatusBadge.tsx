import type { TemplateStatus } from '../lib/api';

const LABELS: Record<TemplateStatus, string> = {
  draft: 'Draft',
  active: 'Active',
  archived: 'Archived',
};

const MEANINGS: Record<TemplateStatus, string> = {
  draft: "Agent published it; you haven't reviewed it yet.",
  active: 'Approved and current.',
  archived: 'Hidden from the default gallery; links still work.',
};

export function StatusBadge({ status }: { status: TemplateStatus }): JSX.Element {
  return (
    <span className={`status-badge status-${status}`} title={MEANINGS[status]}>
      <span className="status-dot" aria-hidden="true" />
      <span>{LABELS[status]}</span>
    </span>
  );
}
