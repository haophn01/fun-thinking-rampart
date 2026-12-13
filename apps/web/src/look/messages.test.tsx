import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bannedWordsIn } from '@rampart/api/contract';
import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecentMessages } from '../shell/RecentMessages';
import { InlineMessage } from './InlineMessage';
import inlineStyles from './InlineMessage.module.css';
import { UNDONE_TEXT } from './instant';
import { RECENT_LIMIT, clearMessages, say, useInlineMessage, useRecentMessages } from './messages';
import { SAVED_TEXT, SaveMark } from './SaveMark';

/*
 * Messages (sprint responsive, M1): an inline message stays by the action until the next one,
 * and every message also lands in the in-memory Recent list the masthead shows.
 */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(2026, 11, 13, 9, 5));
});

afterEach(() => {
  act(() => {
    clearMessages();
  });
  vi.useRealTimers();
});

describe('messages', () => {
  it('the Recent list', () => {
    const { result } = renderHook(() => useRecentMessages());
    expect(result.current).toEqual([]);

    act(() => {
      say({ tone: 'done', text: 'Saved.', where: 'Evidence' });
    });
    vi.setSystemTime(new Date(2026, 11, 13, 9, 6));
    act(() => {
      say({ tone: 'problem', text: 'Couldn’t remove it.', where: 'SSP · Assets' });
    });
    // Newest first.
    expect(result.current.map((m) => m.text)).toEqual(['Couldn’t remove it.', 'Saved.']);
    expect(result.current[0]).toMatchObject({ tone: 'problem', where: 'SSP · Assets', count: 1 });
    const firstId = result.current[0]?.id;
    expect(result.current[1]?.id).not.toBe(firstId);

    // The same tone, text and where as the newest counts up and takes the new time.
    vi.setSystemTime(new Date(2026, 11, 13, 9, 30));
    act(() => {
      say({ tone: 'problem', text: 'Couldn’t remove it.', where: 'SSP · Assets' });
    });
    expect(result.current).toHaveLength(2);
    expect(result.current[0]).toMatchObject({ id: firstId, count: 2 });
    expect(result.current[0]?.at).toEqual(new Date(2026, 11, 13, 9, 30));

    // Equal to an older one but not the newest: a new entry. A different where: a new entry.
    act(() => {
      say({ tone: 'done', text: 'Saved.', where: 'Evidence' });
      say({ tone: 'done', text: 'Saved.', where: 'Policies' });
      say({ tone: 'problem', text: 'Saved.', where: 'Policies' });
    });
    expect(result.current.map((m) => `${m.tone} ${m.where} ${String(m.count)}`)).toEqual([
      'problem Policies 1',
      'done Policies 1',
      'done Evidence 1',
      'problem SSP · Assets 2',
      'done Evidence 1',
    ]);

    // At most RECENT_LIMIT: the 21st drops the oldest.
    act(() => {
      clearMessages();
    });
    expect(result.current).toEqual([]);
    act(() => {
      for (let i = 1; i <= RECENT_LIMIT + 1; i += 1) {
        say({ tone: 'done', text: `Message ${String(i)}`, where: 'Test' });
      }
    });
    expect(RECENT_LIMIT).toBe(20);
    expect(result.current).toHaveLength(20);
    expect(result.current[0]?.text).toBe('Message 21');
    expect(result.current[19]?.text).toBe('Message 2');
    expect(new Set(result.current.map((m) => m.id)).size).toBe(20);

    // clearMessages empties it.
    act(() => {
      clearMessages();
    });
    expect(result.current).toEqual([]);
  });

  it('inline messages stay until the next action', () => {
    const { result } = renderHook(() => ({
      inline: useInlineMessage('Evidence · New item'),
      recent: useRecentMessages(),
    }));
    expect(result.current.inline.message).toBeNull();

    act(() => {
      result.current.inline.show('problem', 'The title is missing.');
    });
    expect(result.current.inline.message).toEqual({
      tone: 'problem',
      text: 'The title is missing.',
    });
    expect(result.current.recent[0]).toMatchObject({
      tone: 'problem',
      text: 'The title is missing.',
      where: 'Evidence · New item',
    });

    // No timer takes it away.
    act(() => {
      vi.advanceTimersByTime(10 * 60 * 1000);
    });
    expect(result.current.inline.message?.text).toBe('The title is missing.');

    // The next show replaces it.
    act(() => {
      result.current.inline.show('done', 'Saved.');
    });
    expect(result.current.inline.message).toEqual({ tone: 'done', text: 'Saved.' });
    expect(result.current.recent.map((m) => m.text)).toEqual(['Saved.', 'The title is missing.']);

    // clear removes it inline only.
    act(() => {
      result.current.inline.clear();
    });
    expect(result.current.inline.message).toBeNull();
    expect(result.current.recent).toHaveLength(2);
  });

  it('the inline message look', () => {
    const { rerender, container } = render(<InlineMessage message={null} />);
    // An empty polite region is there from the start, so the first message is announced.
    const region = container.querySelector('[aria-live]');
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toBeEmptyDOMElement();
    expect(container.querySelector('[role="alert"]')).toBeNull();

    rerender(<InlineMessage message={{ tone: 'done', text: 'Saved.' }} />);
    expect(container.querySelector('[aria-live]')).toBe(region);
    const done = screen.getByText('Saved.');
    expect(region).toContainElement(done);
    expect(done).toHaveAttribute('data-tone', 'done');
    expect(done).toHaveClass(inlineStyles.done ?? 'missing');

    rerender(<InlineMessage message={{ tone: 'problem', text: 'Couldn’t save the link.' }} />);
    expect(container.querySelector('[aria-live]')).toBe(region);
    const problem = screen.getByText('Couldn’t save the link.');
    expect(region).toContainElement(problem);
    expect(problem).toHaveAttribute('data-tone', 'error');
    expect(problem).toHaveClass(inlineStyles.problem ?? 'missing');
    // Polite, not a second assertive alert inside it.
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // The problem takes the error Alert's look; done is an Ink mono line.
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), 'InlineMessage.module.css'),
      'utf8',
    );
    expect(css).toMatch(
      /\.problem\s*\{[^}]*composes:\s*alert error from '\.\/Alert\.module\.css';/,
    );
    expect(css).toMatch(/\.done\s*\{[^}]*color:\s*var\(--rp-ink\);[^}]*\}/);
    expect(css).toMatch(/\.done\s*\{[^}]*font-family:\s*var\(--rp-font-mono\);[^}]*\}/);

    rerender(<InlineMessage message={null} />);
    expect(container.querySelector('[aria-live]')).toBe(region);
    expect(region).toBeEmptyDOMElement();
  });

  it('the words are plain', () => {
    expect(bannedWordsIn(UNDONE_TEXT)).toEqual([]);
    expect(SAVED_TEXT).toBe('Saved ✓');
    const { container: mark } = render(<SaveMark state="saved" problem={null} />);
    expect(mark).toHaveTextContent(SAVED_TEXT);
    expect(bannedWordsIn(mark.textContent)).toEqual([]);

    // The Recent area's own words, with a plain message in it.
    act(() => {
      say({ tone: 'done', text: 'Saved.', where: 'Evidence' });
      say({ tone: 'done', text: 'Saved.', where: 'Evidence' });
      say({ tone: 'problem', text: 'Removed.', where: 'SSP' });
    });
    const { container } = render(<RecentMessages userId="u-1" />);
    const words = container.textContent;
    expect(words).toMatch(/RECENT/);
    expect(words).toMatch(/Show all/);
    expect(words).toMatch(/Clear/);
    expect(bannedWordsIn(words)).toEqual([]);
  });
});
