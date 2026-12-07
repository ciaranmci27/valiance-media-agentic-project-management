'use client';

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { workspaceApi } from '@/lib/agent-workspace';
import type { AppChatSearchResult } from '@/lib/chat/app-chat';
import { findMatches, foldForSearch, mergeHits, searchLoaded, searchStatus, type SearchHit } from '@/lib/chat/chat-ui';
import { IconButton } from '@/components/ui/IconButton';
import { TextInput } from '@/components/ui/inputs/TextInput';
import type { ThreadItem } from './MessageBubble';
import { TopicList } from './Topics';

/**
 * Search in one conversation (Ctrl/Cmd+F while the chat has focus, or the
 * header's search button). Two sources, merged by message:
 * - the loaded messages, searched in memory on every keystroke (instant
 *   count and first jump, no request), case and accent insensitive;
 * - the server, over the whole history, 200ms after typing stops (every
 *   match id and how many there are), case insensitive.
 * "3 of 12" (with "+" until the server answers). Enter goes to the next
 * older match, Shift+Enter newer; Escape closes and clears. Matches in
 * loaded messages are lit with the CSS Custom Highlight API (no DOM
 * changes): every one as chat-match, the current message's as chat-current.
 * Pressing Ctrl/Cmd+F again in the field is the browser's own find.
 * While nothing is typed, Jump to topic lists the conversation's topics.
 */

const SERVER_AFTER_MS = 200;
const MIN_QUERY = 2;

export const highlightsSupported = () => typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

/**
 * The highlight colors (search matches, the current one, a quote's source),
 * added once as a style element: the build's CSS parser does not know
 * ::highlight, so these rules never go through it. Without the API nothing
 * is added (the bubble flashes instead).
 */
export function ensureHighlightStyles() {
  if (!highlightsSupported() || document.getElementById('chat-highlight-styles')) return;
  const style = document.createElement('style');
  style.id = 'chat-highlight-styles';
  style.textContent = [
    '::highlight(chat-match) { background-color: color-mix(in srgb, var(--color-brand-500) 30%, transparent); color: inherit; }',
    '::highlight(chat-current) { background-color: color-mix(in srgb, var(--color-copper) 45%, transparent); color: inherit; }',
    '::highlight(chat-quote) { background-color: color-mix(in srgb, var(--color-brand-500) 30%, transparent); color: inherit; }',
  ].join('\n');
  document.head.appendChild(style);
}

export function ThreadSearch({ agentId, items, scroller, onReveal, onCurrent, onClose }: {
  agentId: string;
  /** The loaded messages, oldest first. */
  items: readonly ThreadItem[];
  scroller: RefObject<HTMLElement | null>;
  /** Brings a message into view (loading the history around it when it is not loaded). */
  onReveal: (messageId: string) => void;
  /** The match on show, so its bubble unfolds; null when none. */
  onCurrent: (messageId: string | null) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [server, setServer] = useState<{ q: string; hits: SearchHit[]; total: number } | null>(null);
  /** The match picked with Older or Newer, for the words it was picked for. */
  const [picked, setPicked] = useState<{ term: string; id: string } | null>(null);
  const term = foldForSearch(query);
  const searching = term.length >= MIN_QUERY;

  const saved = useMemo(() => items.filter((item) => !item.delivery), [items]);
  const local = useMemo(() => (searching ? searchLoaded(saved, query) : []), [searching, saved, query]);
  const serverHits = server?.q === term ? server.hits : null;
  const hits = useMemo(() => (searching ? mergeHits(local, serverHits) : []), [searching, local, serverHits]);
  // The match on show: the one picked, while it still matches; else the newest.
  const pickedAt = picked && picked.term === term ? hits.findIndex((hit) => hit.id === picked.id) : -1;
  const current = pickedAt >= 0 ? picked!.id : hits[0]?.id ?? null;
  const index = pickedAt >= 0 ? pickedAt : hits.length ? 0 : -1;

  useEffect(() => {
    if (!searching) return;
    // An answer for words no longer in the box (a slow earlier search) is dropped, never shown over the newer one.
    let current = true;
    const timer = window.setTimeout(() => {
      workspaceApi<AppChatSearchResult>(`/api/workspace/app-chat/search?q=${encodeURIComponent(query.trim())}&agent_id=${agentId}`)
        .then((data) => { if (current) setServer({ q: term, hits: (data.hits ?? []).filter((hit) => hit.agent_id === agentId).map(({ id, at }) => ({ id, at })), total: data.total ?? 0 }); })
        .catch(() => { if (current) setServer({ q: term, hits: [], total: 0 }); });
    }, SERVER_AFTER_MS);
    return () => { current = false; window.clearTimeout(timer); };
  }, [searching, term, query, agentId]);

  // Each match put on show is brought into view (a new term's newest at once: the loaded ones answer first).
  const reveal = useRef(onReveal);
  useEffect(() => { reveal.current = onReveal; }, [onReveal]);
  useEffect(() => { if (current) reveal.current(current); }, [current]);

  const report = useRef(onCurrent);
  useEffect(() => { report.current = onCurrent; }, [onCurrent]);
  useEffect(() => { report.current(current); }, [current]);
  useEffect(() => () => report.current(null), []);

  const go = (step: number) => {
    if (!hits.length) return;
    const at = ((index < 0 ? 0 : index + step) + hits.length) % hits.length;
    setPicked({ term, id: hits[at].id });
  };

  // The lit words, redrawn as matches, the current one or the loaded messages change.
  useEffect(() => {
    if (!highlightsSupported()) return;
    ensureHighlightStyles();
    const frame = requestAnimationFrame(() => {
      const root = scroller.current;
      if (!root || !searching) { CSS.highlights.delete('chat-match'); CSS.highlights.delete('chat-current'); return; }
      const all: Range[] = [];
      const now: Range[] = [];
      for (const hit of local) {
        const message = root.querySelector(`[data-message-id="${CSS.escape(hit.id)}"]`);
        if (!message) continue;
        const ranges = rangesIn(message, '[data-search-text]', (text) => findMatches(text, query));
        (hit.id === current ? now : all).push(...ranges);
      }
      CSS.highlights.set('chat-match', new Highlight(...all));
      CSS.highlights.set('chat-current', new Highlight(...now));
    });
    return () => cancelAnimationFrame(frame);
  }, [local, current, query, searching, scroller, items]);
  useEffect(() => () => {
    if (highlightsSupported()) { CSS.highlights.delete('chat-match'); CSS.highlights.delete('chat-current'); }
  }, []);

  const status = searchStatus({ query, index: Math.max(index, 0), hits: hits.length, total: serverHits ? server!.total : null, pending: searching && !serverHits });
  return (
    <>
      <div data-thread-search="" className="flex flex-shrink-0 items-center gap-1.5 border-b border-white/[0.06] px-3 py-2 sm:px-4">
        <TextInput
          aria-label="Search this conversation"
          placeholder="Search messages"
          value={query}
          onChange={setQuery}
          leftIcon={Search}
          size="sm"
          autoFocus
          className="min-w-0 flex-1"
          inputClassName="max-sm:text-base"
          onKeyDown={(event) => {
            if (event.key === 'Enter') { event.preventDefault(); go(event.shiftKey ? -1 : 1); }
            if (event.key === 'Escape') { event.preventDefault(); onClose(); }
          }}
        />
        <span className="min-w-[4.5rem] text-right text-[11px] tabular-nums text-zinc-400" role="status" aria-live="polite">{status}</span>
        <IconButton size="sm" icon={<ChevronUp />} label="Older match" disabled={hits.length < 2} onClick={() => go(1)} />
        <IconButton size="sm" icon={<ChevronDown />} label="Newer match" disabled={hits.length < 2} onClick={() => go(-1)} />
        <IconButton size="sm" icon={<X />} label="Close search" onClick={onClose} />
      </div>
      {/* Nothing typed yet: Jump to topic, each topic by when it started and what was said first. */}
      {!searching && <TopicList agentId={agentId} onPick={(id) => onReveal(id)} />}
    </>
  );
}

/**
 * DOM ranges for the spans find picks out of a message's shown text (they may cross element boundaries).
 * With `plain`, a pill counts as the text it stands for (its data-plain, what a quote holds), and a
 * range touching it covers the whole pill.
 */
export function rangesIn(message: Element, selector: string, find: (text: string) => [number, number][], plain = false): Range[] {
  type Piece = { node: Text | Element; length: number; whole: boolean };
  const pieces: Piece[] = [];
  let text = '';
  const starts: number[] = [];
  const add = (node: Text | Element, value: string, whole: boolean) => { starts.push(text.length); text += value; pieces.push({ node, length: value.length, whole }); };
  const walk = (parent: Node) => {
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) add(node as Text, node.nodeValue ?? '', false);
      else if (node instanceof Element && !node.matches('[data-copy-code], .sr-only, [hidden]')) {
        // A pill, read plain: its data-plain stands for its words.
        if (plain && node.hasAttribute('data-plain')) add(node, node.getAttribute('data-plain') ?? '', true);
        else walk(node);
      }
    }
  };
  for (const area of message.matches(selector) ? [message] : [...message.querySelectorAll(selector)]) walk(area);
  if (!pieces.length) return [];
  const at = (offset: number) => {
    let i = starts.length - 1;
    while (i > 0 && starts[i] > offset) i--;
    return i;
  };
  return find(text).map(([start, end]) => {
    const range = document.createRange();
    const a = at(start);
    const b = at(Math.max(start, end - 1));
    const first = pieces[a];
    const last = pieces[b];
    if (first.whole) range.setStartBefore(first.node);
    else range.setStart(first.node, Math.min(start - starts[a], first.length));
    if (last.whole) range.setEndAfter(last.node);
    else range.setEnd(last.node, Math.min(end - starts[b], last.length));
    return range;
  });
}
