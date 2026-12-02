import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiClientError,
  patchTemplate,
  type CuratePatch,
  type TemplateDetail,
  type TemplateStatus,
} from '../lib/api';
import { useToast } from './Toast';

interface CurateModalProps {
  template: TemplateDetail;
  categories?: string[];
  onClose: () => void;
  onOptimistic: (patch: CuratePatch) => void;
  onRollback: () => void;
  onSaved: (detail: TemplateDetail) => void;
}

interface FormState {
  name: string;
  description: string;
  category: string;
  tags: string[];
  status: TemplateStatus;
}

const STATUSES: TemplateStatus[] = ['draft', 'active', 'archived'];

function normalizeCategory(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function toForm(template: TemplateDetail): FormState {
  return {
    name: template.name,
    description: template.description,
    category: template.category,
    tags: [...template.tags],
    status: template.status,
  };
}

function sameForm(a: FormState, b: FormState): boolean {
  return (
    a.name === b.name &&
    a.description === b.description &&
    a.category === b.category &&
    a.status === b.status &&
    a.tags.length === b.tags.length &&
    a.tags.every((tag, index) => tag === b.tags[index])
  );
}

export function CurateModal({
  template,
  categories = [],
  onClose,
  onOptimistic,
  onRollback,
  onSaved,
}: CurateModalProps): JSX.Element {
  const toast = useToast();
  const initial = useMemo(() => toForm(template), [template]);
  const [form, setForm] = useState<FormState>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [showDiscard, setShowDiscard] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const dirty = !sameForm(form, initial);

  useEffect(() => {
    nameRef.current?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const requestClose = (): void => {
    if (dirty) setShowDiscard(true);
    else onClose();
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (showDiscard) setShowDiscard(false);
        else requestClose();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });

  const setField = <K extends keyof FormState>(key: K, value: FormState[K]): void => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const commitTag = (raw: string): void => {
    const tag = raw.trim().replace(/,+$/, '');
    if (!tag) return;
    if (tag.length > 32) {
      setErrors((current) => ({ ...current, tags: 'Tags must be 32 characters or fewer.' }));
      return;
    }
    if (form.tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      setErrors((current) => ({ ...current, tags: `“${tag}” is already added.` }));
      setTagDraft('');
      return;
    }
    if (form.tags.length >= 10) {
      setErrors((current) => ({ ...current, tags: 'Use up to 10 tags.' }));
      return;
    }
    setField('tags', [...form.tags, tag]);
    setTagDraft('');
  };

  const validate = (): Record<string, string> => {
    const next: Record<string, string> = {};
    if (form.name.trim().length === 0) next.name = 'Name is required.';
    else if (form.name.length > 120) next.name = 'Name must be 120 characters or fewer.';
    if (form.description.length > 500) {
      next.description = 'Description must be 500 characters or fewer.';
    }
    if (form.tags.length > 10) next.tags = 'Use up to 10 tags.';
    return next;
  };

  const buildPatch = (): CuratePatch => {
    const patch: CuratePatch = {};
    if (form.name !== initial.name) patch.name = form.name.trim();
    if (form.description !== initial.description) patch.description = form.description;
    const category = normalizeCategory(form.category);
    if (category !== template.category) patch.category = category;
    if (form.status !== initial.status) patch.status = form.status;
    if (
      form.tags.length !== initial.tags.length ||
      form.tags.some((tag, index) => tag !== initial.tags[index])
    ) {
      patch.tags = form.tags;
    }
    return patch;
  };

  const submit = async (): Promise<void> => {
    if (saving) return;
    const nextErrors = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      if (nextErrors.name) nameRef.current?.focus();
      return;
    }
    const patch = buildPatch();
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }

    setSaving(true);
    setFormError(null);
    onOptimistic(patch);
    try {
      const updated = await patchTemplate(template.slug, patch);
      onSaved(updated);
      toast.push(
        patch.name && patch.name !== template.name
          ? `Renamed to “${updated.name}”`
          : 'Changes saved',
        'success',
      );
      onClose();
    } catch (error) {
      onRollback();
      const message =
        error instanceof ApiClientError
          ? error.message
          : 'Something went wrong while saving.';
      setFormError(`Couldn't save: ${message} Your edits are still here.`);
      toast.push("Couldn't save. Your edits are still here.", 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal curate-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="curate-title"
      >
        <header className="modal-header">
          <h2 id="curate-title">Edit details</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={requestClose}>
            ×
          </button>
        </header>

        <form
          className="curate-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              void submit();
            }
          }}
        >
          <div className="modal-body">
            <div className="field">
              <label htmlFor="curate-name">Name</label>
              <input
                id="curate-name"
                ref={nameRef}
                value={form.name}
                maxLength={121}
                aria-invalid={Boolean(errors.name)}
                aria-describedby={errors.name ? 'curate-name-error' : 'curate-name-count'}
                onChange={(event) => setField('name', event.target.value)}
              />
              <div className="field-footer">
                {errors.name ? (
                  <p id="curate-name-error" className="field-error" role="alert">
                    {errors.name}
                  </p>
                ) : (
                  <span />
                )}
                <span id="curate-name-count" className="counter">
                  {form.name.length}/120
                </span>
              </div>
            </div>

            <div className="field">
              <label htmlFor="curate-description">Description</label>
              <textarea
                id="curate-description"
                rows={4}
                value={form.description}
                aria-invalid={Boolean(errors.description)}
                onChange={(event) => setField('description', event.target.value)}
              />
              <div className="field-footer">
                {errors.description ? (
                  <p className="field-error" role="alert">
                    {errors.description}
                  </p>
                ) : (
                  <span />
                )}
                <span className="counter">{form.description.length}/500</span>
              </div>
            </div>

            <div className="field">
              <label htmlFor="curate-category">Category</label>
              <input
                id="curate-category"
                list="curate-category-options"
                value={form.category}
                placeholder="e.g. welcome"
                onChange={(event) => setField('category', event.target.value)}
              />
              <datalist id="curate-category-options">
                {categories.map((category) => (
                  <option key={category} value={category} />
                ))}
              </datalist>
            </div>

            <div className="field">
              <label htmlFor="curate-tags">Tags</label>
              <div className="tag-input">
                {form.tags.map((tag) => (
                  <span key={tag} className="tag-chip tag-token">
                    {tag}
                    <button
                      type="button"
                      aria-label={`Remove tag ${tag}`}
                      onClick={() => setField('tags', form.tags.filter((value) => value !== tag))}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  id="curate-tags"
                  value={tagDraft}
                  placeholder={form.tags.length === 0 ? 'Add a tag' : ''}
                  aria-describedby="curate-tags-help"
                  onChange={(event) => setTagDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ',') {
                      event.preventDefault();
                      commitTag(tagDraft);
                    } else if (event.key === 'Backspace' && tagDraft === '' && form.tags.length > 0) {
                      setField('tags', form.tags.slice(0, -1));
                    }
                  }}
                  onBlur={() => {
                    if (tagDraft.trim()) commitTag(tagDraft);
                  }}
                />
              </div>
              <p id="curate-tags-help" className="helper">
                Up to 10 tags; press Enter or comma to add.
              </p>
              {errors.tags ? (
                <p className="field-error" role="alert">
                  {errors.tags}
                </p>
              ) : null}
            </div>

            <fieldset className="field status-field">
              <legend>Status</legend>
              <div className="segmented" role="group" aria-label="Status">
                {STATUSES.map((status) => (
                  <button
                    key={status}
                    type="button"
                    className={`segment${form.status === status ? ' is-active' : ''}`}
                    aria-pressed={form.status === status}
                    onClick={() => setField('status', status)}
                  >
                    {status.charAt(0).toUpperCase() + status.slice(1)}
                  </button>
                ))}
              </div>
              {form.status === 'archived' ? (
                <p className="helper">Archived templates are hidden from the default gallery.</p>
              ) : null}
            </fieldset>

            <p className="curate-notice">
              HTML, subject, and variables come from the publishing agent. Editing metadata never
              creates a new version.
            </p>

            {formError ? (
              <p className="form-error" role="alert">
                {formError}
              </p>
            ) : null}
          </div>

          <footer className="modal-footer">
            <button type="button" className="button button-secondary" onClick={requestClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="button button-primary"
              disabled={!dirty || saving}
              title={!dirty ? 'No changes yet' : undefined}
            >
              {saving ? 'Saving…' : 'Save changes'}
            </button>
          </footer>
        </form>

        {showDiscard ? (
          <div className="confirm-overlay" role="alertdialog" aria-labelledby="discard-title">
            <div className="confirm-dialog">
              <h3 id="discard-title">Discard your changes?</h3>
              <p>You have unsaved edits to this template.</p>
              <div className="confirm-actions">
                <button type="button" className="button button-secondary" onClick={() => setShowDiscard(false)}>
                  Keep editing
                </button>
                <button type="button" className="button button-danger" onClick={onClose}>
                  Discard
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
