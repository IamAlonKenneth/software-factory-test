import { describe, expect, it } from 'vitest';
import {
  activeFilterCount,
  defaultGalleryState,
  parseGalleryState,
  serializeGalleryState,
} from './urlState';

describe('urlState', () => {
  it('parses repeated tag and source_agent params into sorted arrays', () => {
    const state = parseGalleryState(
      '?q=welcome&category=onboarding&tag=signup&tag=onboarding&source_agent=copy-agent&source_agent=design-agent&sort=name&page=3&size=48',
    );
    expect(state.q).toBe('welcome');
    expect(state.category).toBe('onboarding');
    expect(state.tags).toEqual(['onboarding', 'signup']);
    expect(state.sourceAgents).toEqual(['copy-agent', 'design-agent']);
    expect(state.sort).toBe('name');
    expect(state.page).toBe(3);
    expect(state.size).toBe(48);
  });

  it('round-trips filters, including repeated params, through serialize→parse', () => {
    const original = {
      ...defaultGalleryState(),
      q: 'refund order',
      category: 'receipt',
      tags: ['refund', 'order'],
      status: 'archived' as const,
      sourceAgents: ['billing-agent', 'copy-agent'],
      sort: 'created_at' as const,
      page: 2,
      size: 96,
    };
    const serialized = serializeGalleryState(original);
    expect(serialized.getAll('tag')).toEqual(['order', 'refund']);
    expect(serialized.getAll('source_agent')).toEqual(['billing-agent', 'copy-agent']);
    const reparsed = parseGalleryState(serialized);
    expect(reparsed.q).toBe(original.q);
    expect(reparsed.tags).toEqual(['order', 'refund']);
    expect(reparsed.sourceAgents).toEqual(['billing-agent', 'copy-agent']);
    expect(reparsed.page).toBe(2);
    expect(reparsed.size).toBe(96);
    expect(reparsed.status).toBe('archived');
    expect(reparsed.sort).toBe('created_at');
  });

  it('omits defaults from the URL', () => {
    const serialized = serializeGalleryState(defaultGalleryState());
    expect(serialized.toString()).toBe('');
  });

  it('falls back to defaults for malformed sort/status and clamps size', () => {
    const state = parseGalleryState('?sort=popular&status=pending&size=500&page=0');
    expect(state.sort).toBe('updated_at');
    expect(state.status).toBe('open');
    expect(state.size).toBe(100);
    expect(state.page).toBe(1);
  });

  it('defaults to the active + draft union and treats legacy ?status=all as that union', () => {
    expect(defaultGalleryState().status).toBe('open');
    expect(parseGalleryState('?status=all').status).toBe('open');
    expect(serializeGalleryState({ ...defaultGalleryState(), status: 'archived' }).get('status')).toBe(
      'archived',
    );
    expect(serializeGalleryState(defaultGalleryState()).get('status')).toBeNull();
  });

  it('counts non-default constraints without counting search', () => {
    const state = {
      ...defaultGalleryState(),
      q: 'ignored',
      category: 'welcome',
      tags: ['a'],
      sourceAgents: ['copy-agent'],
      status: 'draft' as const,
    };
    expect(activeFilterCount(state)).toBe(4);
  });
});
