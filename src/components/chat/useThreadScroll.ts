'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { plainPreview } from '@/lib/chat/app-chat';
import { UNREAD_OPEN_GAP, unreadOpenTop } from '@/lib/chat/chat-ui';
import { itemKey, type ThreadItem } from './MessageBubble';

/**
 * How a conversation scrolls:
 * - Opening: at the New divider (64px below the top) when the first unread
 *   starts more than a screen above the bottom (unreadOpenTop), else at the
 *   bottom.
 * - Anchored to the bottom: a new message keeps the newest in view while you
 *   are there; scrolled up, a new answer counts on Jump to latest instead.
 * - More than a screen up (or reading a far stretch), Jump to latest shows;
 *   while an answer streams, any distance up (away) shows it too.
 * - Older history loads by itself when you come within 800px of the top (a
 *   sentinel the browser watches); loading keeps the first message you can
 *   see exactly where it was, measured before the change and restored in a
 *   layout effect (no frame at the wrong place).
 * - A screen reader hears each new answer once.
 */

const NEAR_BOTTOM = 96;
const LOAD_OLDER_MARGIN = 800;

export function useThreadScroll({ items, windowed, resetKey, opening, agentName, canLoadOlder, onLoadOlder }: {
  items: readonly ThreadItem[];
  /** Showing a far stretch that does not reach the newest. */
  windowed: boolean;
  /** The conversation: a new one starts at the bottom again. */
  resetKey: string;
  /** The conversation's current answer is in: only then may it open at the New divider (a cached page shown first stays pinned to the bottom). */
  opening: boolean;
  agentName: string | null;
  canLoadOlder: boolean;
  onLoadOlder: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  /** The message list: when it grows (a message drawn at its real size, an image, a fold opening) the newest stays in view if you were there. */
  const content = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const firstPaint = useRef(true);
  /** The conversation whose opening paint is done: only that one may open at the New divider (Jump to latest's repaint never does). */
  const openedFor = useRef<string | null>(null);
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const [farUp, setFarUp] = useState(false);
  const [unseen, setUnseen] = useState(0);
  /** Scrolled away from the newest (kept in step with atBottom, for render). */
  const [away, setAway] = useState(false);
  // The newest message that is not yours, and what a screen reader hears when a new answer lands (once; the log itself stays quiet, your own words are not read back).
  let newest: ThreadItem | undefined;
  for (let i = items.length - 1; i >= 0; i--) if (items[i].from !== 'me') { newest = items[i]; break; }
  const [heard, setHeard] = useState<{ reset: string; key: string | null } | null>(null);
  const [announce, setAnnounce] = useState('');
  const newestKey = newest ? itemKey(newest) : null;
  if (!windowed && items.length && (heard?.reset !== resetKey || heard.key !== newestKey)) {
    setHeard({ reset: resetKey, key: newestKey });
    if (heard?.reset === resetKey && newestKey) {
      if (newest?.from === 'agent') setAnnounce(`${agentName ?? 'Agent'}: ${plainPreview(newest.text).slice(0, 240)}`);
      // Scrolled up: it counts on Jump to latest (at the bottom, the list follows it instead).
      if (away) setUnseen((n) => n + 1);
    }
  }

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    atBottom.current = true;
    setUnseen(0);
    setFarUp(false);
    setAway(false);
  }, []);


  /** Remembers where the first visible message sits, so the next change of the list keeps it there. */
  const keepAnchor = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    for (const node of el.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const box = node.getBoundingClientRect();
      if (box.bottom > top) { anchor.current = { id: node.dataset.messageId!, top: box.top - top }; return; }
    }
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    const kept = anchor.current;
    if (el && kept) {
      anchor.current = null;
      const node = el.querySelector<HTMLElement>(`[data-message-id="${kept.id}"]`);
      if (node) el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - kept.top;
      return;
    }
    if (!items.length || windowed) return;
    if (el && opening && openedFor.current !== resetKey) {
      // A conversation's first paint with messages: at the New divider when it is far up, else at the bottom.
      openedFor.current = resetKey;
      firstPaint.current = true;
      const divider = el.querySelector<HTMLElement>('[data-unread-divider]');
      const box = el.getBoundingClientRect();
      const top = unreadOpenTop({ dividerTop: divider ? divider.getBoundingClientRect().top - box.top + el.scrollTop : null, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight });
      if (top !== null && divider) {
        firstPaint.current = false;
        atBottom.current = false;
        el.scrollTop = top;
        // Again once the groups around it have drawn at their real size (off-screen ones only guess theirs).
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (!divider.isConnected || atBottom.current) return;
          el.scrollTop += divider.getBoundingClientRect().top - el.getBoundingClientRect().top - UNREAD_OPEN_GAP;
        }));
        return;
      }
    }
    if (el && (firstPaint.current || atBottom.current)) {
      // Pinned to the newest (the scroll event that follows settles Jump to latest).
      firstPaint.current = false;
      el.scrollTop = el.scrollHeight;
      atBottom.current = true;
    }
  }, [items, windowed, resetKey, opening]);

  // The box growing or shrinking (a long message, chips, the keyboard) keeps the newest in view when you were there.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      if (el.clientHeight === height) return;
      height = el.clientHeight;
      if (atBottom.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    const list = content.current;
    const grows = list ? new ResizeObserver(() => { if (atBottom.current && !anchor.current) el.scrollTop = el.scrollHeight; }) : null;
    if (list) grows!.observe(list);
    return () => { observer.disconnect(); grows?.disconnect(); };
  }, []);

  // Older history, by itself, near the top.
  const load = useRef(onLoadOlder);
  useLayoutEffect(() => { load.current = onLoadOlder; }, [onLoadOlder]);
  useEffect(() => {
    const root = scroller.current;
    const target = sentinel.current;
    if (!root || !target || !canLoadOlder || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      // Not on the first paint (it lands at the bottom right after).
      if (entries.some((entry) => entry.isIntersecting) && !firstPaint.current && root.scrollTop < root.scrollHeight - root.clientHeight - 1) load.current();
    }, { root, rootMargin: `${LOAD_OLDER_MARGIN}px 0px 0px 0px` });
    observer.observe(target);
    return () => observer.disconnect();
  }, [canLoadOlder, items.length]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = distance < NEAR_BOTTOM && !windowed;
    setAway(!atBottom.current);
    const far = windowed || distance > el.clientHeight;
    setFarUp((current) => (current === far ? current : far));
    if (atBottom.current) setUnseen((n) => (n ? 0 : n));
  }, [windowed]);

  return { scroller, sentinel, content, atBottom, firstPaint, farUp, setFarUp, unseen, away, announce, scrollToBottom, keepAnchor, onScroll };
}
