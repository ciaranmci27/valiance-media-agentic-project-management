'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { AppChatRef, AppChatRefItem } from '@/lib/chat/app-chat';
import { APP_CHAT_REFS_MAX } from '@/lib/chat/app-chat';
import { searchChatRefs } from '@/lib/chat/app-chat-client';
import { mentionAt, slashAt, slashMatches } from '@/lib/chat/compose';

/**
 * The composer's @ picker and / menu (Composer): which one is open for the
 * text and caret, the search behind @, the active option, and the menu's
 * anchor at the caret kept inside the composer's width. Escape closes one
 * until its trigger goes; the first option is active again whenever the
 * list changes. Nothing while an IME is composing a word.
 */

export const sameRef = (a: Pick<AppChatRef, 'kind' | 'id'>, b: Pick<AppChatRef, 'kind' | 'id'>) => a.kind === b.kind && a.id === b.id;

const MENU_WIDTH = 340;

/** Where the caret sits inside a textarea, in px from its top left (a mirror of its text up to the caret). */
function caretPoint(box: HTMLTextAreaElement, position: number): { left: number; top: number; height: number } {
  const style = window.getComputedStyle(box);
  const mirror = document.createElement('div');
  for (const prop of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'tabSize', 'textTransform', 'wordSpacing'] as const) {
    mirror.style[prop] = style[prop];
  }
  Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', top: '0', left: '-9999px' });
  mirror.textContent = box.value.slice(0, position);
  const marker = document.createElement('span');
  marker.textContent = '​';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const point = { left: marker.offsetLeft, top: marker.offsetTop - box.scrollTop, height: parseFloat(style.lineHeight) || 20 };
  document.body.removeChild(mirror);
  return point;
}

export function useRefMenu({ text, caret, composing, refs, agentId, box, holder, assistantActions, newTopic = false }: {
  /** New topic is offered in the / menu (something was said since the last topic started). */
  newTopic?: boolean;
  assistantActions?: readonly string[];
  text: string;
  caret: number;
  composing: boolean;
  refs: readonly AppChatRef[];
  agentId: string | null;
  box: RefObject<HTMLTextAreaElement | null>;
  holder: RefObject<HTMLDivElement | null>;
}) {
  /** The menu's anchor (a span the composer places inside its holder): moved to the caret. */
  const anchor = useRef<HTMLSpanElement>(null);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const mention = composing ? null : mentionAt(text, caret);
  const hasActions = !!slashMatches('', { newTopic, assistantActions }).length;
  const slash = composing || mention || !hasActions ? null : slashAt(text, caret);
  const triggerStart = mention ? mention.start : slash ? 0 : null;
  const menu: 'mention' | 'slash' | null = triggerStart === null || triggerStart === dismissedAt ? null : mention ? 'mention' : 'slash';
  const menuKey = `${menu}:${mention?.query ?? ''}:${slash?.query ?? ''}`;
  const [activeAt, setActiveAt] = useState({ key: '', index: 0 });
  // The first option is active again whenever the list changes.
  const active = activeAt.key === menuKey ? activeAt.index : 0;
  const setActive = (next: number | ((index: number) => number)) => setActiveAt({ key: menuKey, index: typeof next === 'function' ? next(active) : next });
  const query = mention?.query.trim() ?? '';
  const [found, setFound] = useState<{ q: string; items: AppChatRefItem[] } | null>(null);
  const searchSeq = useRef(0);
  useEffect(() => {
    if (menu !== 'mention') return;
    const seq = ++searchSeq.current;
    const timer = window.setTimeout(() => {
      searchChatRefs(query, agentId)
        .then((items) => { if (seq === searchSeq.current) setFound({ q: query, items }); })
        .catch(() => { if (seq === searchSeq.current) setFound({ q: query, items: [] }); });
    }, query ? 150 : 0);
    return () => window.clearTimeout(timer);
  }, [menu, query, agentId]);
  const options = useMemo(() => (found?.items ?? []).filter((item) => !refs.some((ref) => sameRef(ref, item))), [found, refs]);
  const actions = useMemo(() => (slash ? slashMatches(slash.query, { newTopic, assistantActions }) : []), [slash, newTopic, assistantActions]);
  const count = menu === 'mention' ? options.length : menu === 'slash' ? actions.length : 0;
  // A closed menu opens again for the next @ or /, never for the one closed.
  if (triggerStart === null && dismissedAt !== null) setDismissedAt(null);
  const full = refs.length >= APP_CHAT_REFS_MAX;

  // The menu's anchor: at the caret, kept inside the composer's width.
  const [menuWidth, setMenuWidth] = useState(MENU_WIDTH);
  useLayoutEffect(() => {
    const el = box.current;
    const point = anchor.current;
    const wrap = holder.current;
    if (!menu || !el || !point || !wrap || triggerStart === null) return;
    const at = caretPoint(el, triggerStart);
    const boxRect = el.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const width = Math.min(MENU_WIDTH, wrapRect.width - 16);
    const left = Math.max(8, Math.min(boxRect.left - wrapRect.left + at.left, wrapRect.width - width - 8));
    // A queue or keyboard can resize the composer while the picker is open.
    point.style.left = `min(${left}px, 100% - 1px)`;
    point.style.top = `min(${boxRect.top - wrapRect.top + Math.max(0, at.top)}px, 100% - ${at.height}px)`;
    point.style.height = `${at.height}px`;
    // Measured from the layout just drawn, before paint: the menu opens at its width at once.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMenuWidth(width);
  }, [menu, triggerStart, text, box, holder]);

  return { anchor, mention, slash, hasActions, triggerStart, menu, active, setActive, setDismissedAt, query, found, options, actions, count, full, menuWidth };
}

/** IME composition (Japanese, Chinese, Korean) and caret moves by keys: the menus wait for the finished word. */
export function CompositionWatcher({ target, onChange, onSelect }: { target: RefObject<HTMLTextAreaElement | null>; onChange: (composing: boolean) => void; onSelect: () => void }) {
  useEffect(() => {
    const el = target.current;
    if (!el) return;
    const start = () => onChange(true);
    const end = () => { onChange(false); onSelect(); };
    const keyup = (event: KeyboardEvent) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) onSelect(); };
    el.addEventListener('compositionstart', start);
    el.addEventListener('compositionend', end);
    el.addEventListener('keyup', keyup);
    return () => { el.removeEventListener('compositionstart', start); el.removeEventListener('compositionend', end); el.removeEventListener('keyup', keyup); };
  }, [target, onChange, onSelect]);
  return null;
}
