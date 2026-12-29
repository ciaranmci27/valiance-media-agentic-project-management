'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { JUMP_AFTER } from './JumpButton';

/** How long opening keeps its place while late pictures and emails' frames come in above it. */
const SETTLE_MS = 4000;
/** Room above the email it lands on. */
const LAND_GAP = 12;
/** How much of the card has to show before it counts as in view. */
const CARD_PEEK = 88;

const smooth = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

/**
 * Where the open conversation stands on screen: it lands on the right email,
 * says when the subject scrolled away (phones) and when the agent's card is
 * far below, and goes to that card.
 */
export function useThreadScroll({ ready, landOn }: {
  /** The conversation is on screen. */
  ready: boolean;
  /** The email it opens on; null opens at the top. */
  landOn: string | null;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const subject = useRef<HTMLDivElement>(null);
  const mail = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [subjectGone, setSubjectGone] = useState(false);
  const [cardBelow, setCardBelow] = useState(false);

  const measure = useCallback(() => {
    const box = scroller.current;
    if (!box) return;
    // Taller than nothing only where the subject scrolls with the email; the desktop header stays.
    const height = subject.current?.offsetHeight ?? 0;
    setSubjectGone(height > 0 && box.scrollTop > height - LAND_GAP);
    const top = card.current?.offsetTop ?? 0;
    setCardBelow(top > box.clientHeight * JUMP_AFTER && top > box.scrollTop + box.clientHeight - CARD_PEEK);
  }, []);
  useEffect(() => {
    if (!ready) return;
    const sizes = new ResizeObserver(measure);
    for (const node of [scroller.current, mail.current]) if (node) sizes.observe(node);
    return () => sizes.disconnect();
  }, [ready, measure]);

  // Where it opens is settled once: an email that comes in later never moves the page.
  const [opensOn, setOpensOn] = useState<{ id: string | null } | null>(null);
  if (ready && !opensOn) setOpensOn({ id: landOn });
  // Before anything is painted. What still loads above keeps pushing it down,
  // so it holds its place until that has settled or the person scrolls.
  useLayoutEffect(() => {
    const box = scroller.current;
    const node = opensOn?.id ? document.getElementById(`email-${opensOn.id}`) : null;
    if (!box || !mail.current || !node) return;
    // The browser's own anchoring would read as the person scrolling.
    box.style.overflowAnchor = 'none';
    let at = 0;
    const land = () => {
      box.scrollTop += node.getBoundingClientRect().top - box.getBoundingClientRect().top - LAND_GAP;
      at = box.scrollTop;
    };
    const onScroll = () => { if (Math.abs(box.scrollTop - at) > 1) stop(); };
    const sizes = new ResizeObserver(land);
    const timer = window.setTimeout(() => stop(), SETTLE_MS);
    const stop = () => {
      window.clearTimeout(timer);
      sizes.disconnect();
      box.removeEventListener('scroll', onScroll);
      box.style.overflowAnchor = '';
    };
    land();
    sizes.observe(mail.current);
    box.addEventListener('scroll', onScroll);
    return stop;
  }, [opensOn]);

  const jump = useCallback((focus = true) => {
    const box = scroller.current;
    const it = card.current;
    if (!box || !it) return;
    const fits = it.offsetHeight + 32 <= box.clientHeight;
    box.scrollTo({ top: fits ? box.scrollHeight : it.offsetTop, behavior: smooth() });
    if (focus) it.querySelector<HTMLElement>('section')?.focus({ preventScroll: true });
  }, []);

  return { scroller, subject, mail, card, subjectGone, cardBelow, measure, jump };
}
