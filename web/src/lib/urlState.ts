/**
 * The URL is the state (§2.2, §2.3). Parse and serialize the gallery filter set
 * here so back/forward, reload, and shared links all resolve through one code path.
 */

export const DEFAULT_SORT = 'updated_at';
export const DEFAULT_SIZE = 24;
export const DEFAULT_STATUS = 'active';

export type SortOption = 'updated_at' | 'created_at' | 'name';
export type StatusOption = 'active' | 'draft' | 'archived' | 'all';

export interface GalleryState {
  q: string;
  category: string;
  tags: string[];
  status: StatusOption;
  sourceAgents: string[];
  sort: SortOption;
  page: number;
  size: number;
}

export function defaultGalleryState(): GalleryState {
  return {
    q: '',
    category: '',
    tags: [],
    status: DEFAULT_STATUS,
    sourceAgents: [],
    sort: DEFAULT_SORT,
    page: 1,
    size: DEFAULT_SIZE,
  };
}

function parseSort(value: string | null): SortOption {
  return value === 'created_at' || value === 'name' ? value : DEFAULT_SORT;
}

function parseStatus(value: string | null): StatusOption {
  return value === 'draft' || value === 'archived' || value === 'all'
    ? value
    : DEFAULT_STATUS;
}

function parsePositiveInt(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, parsed);
}

function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b),
  );
}

export function parseGalleryState(search: URLSearchParams | string): GalleryState {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const size = parsePositiveInt(params.get('size'), DEFAULT_SIZE);
  return {
    q: params.get('q') ?? '',
    category: params.get('category') ?? '',
    tags: uniqueSorted(params.getAll('tag')),
    status: parseStatus(params.get('status')),
    sourceAgents: uniqueSorted(params.getAll('source_agent')),
    sort: parseSort(params.get('sort')),
    page: parsePositiveInt(params.get('page'), 1),
    // The API clamps to 1–100; keep UI values sane without inventing a 4th size.
    size: Math.min(100, size),
  };
}

/**
 * Canonical serialization: repeated `tag` / `source_agent` values are sorted,
 * defaults are omitted, and unknown params never survive (callers build the
 * parameters from scratch).
 */
export function serializeGalleryState(state: GalleryState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.category) params.set('category', state.category);
  for (const tag of uniqueSorted(state.tags)) params.append('tag', tag);
  for (const agent of uniqueSorted(state.sourceAgents)) params.append('source_agent', agent);
  if (state.status !== DEFAULT_STATUS && state.status !== 'all') params.set('status', state.status);
  if (state.sort !== DEFAULT_SORT) params.set('sort', state.sort);
  if (state.page > 1) params.set('page', String(state.page));
  if (state.size !== DEFAULT_SIZE) params.set('size', String(state.size));
  return params;
}

export function sameGalleryState(a: GalleryState, b: GalleryState): boolean {
  return serializeGalleryState(a).toString() === serializeGalleryState(b).toString();
}

/** Human-facing count of non-default constraints (used by "Filters (2)"). */
export function activeFilterCount(state: GalleryState): number {
  let count = 0;
  if (state.category) count += 1;
  count += state.tags.length;
  count += state.sourceAgents.length;
  if (state.status !== DEFAULT_STATUS) count += 1;
  return count;
}

export function pageCount(total: number, size: number): number {
  if (size <= 0) return 1;
  return Math.max(1, Math.ceil(total / size));
}
