'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ICONS } from '@/lib/icons';
import { FOCUS } from '../thread-parts';
import { paint, rangeBoxes, rangeOf } from './highlight';

/**
 * Where a conversation's words are read: its emails, or a meeting's notes and
 * transcript. Whatever holds words somebody reads carries data-words with its
 * message's id, a framed email included, and gets two things from here:
 *
 *  - Picking words, with a mouse, a finger or the keyboard, shows one small
 *    "Ask Scout" by them. It opens the chat with those words quoted and never
 *    changes anything by itself.
 *  - The words a plan line came from light up while the line is pointed at.
 */

interface Reading {
  /** An email's frame has its document: its words can be picked and lit. Answers how to let go of it. */
  frameLoaded: (frame: HTMLIFrameElement) => () => void;
  /** Brings words into view and lights them for a few seconds; false when they are not on screen. */
  show: (words: string) => boolean;
}
const ReadingContext = createContext<Reading | null>(null);
export const useReading = () => useContext(ReadingContext);

/** Fewer letters are a slip of the finger, not a question. */
const PICK_MIN = 3;
const SHOW_MS = 4500;
/** How often a frame that cannot call back is asked for its selection. */
const LISTEN_MS = 400;
const BUTTON_WIDTH = 140;

interface Pick { doc: Document; messageId: string; text: string; top: number; left: number }

/** What is selected in a document, when all of it is one email's words. */
function selectionIn(doc: Document, host: HTMLElement): { range: Range; messageId: string; text: string } | null {
  const selection = doc.getSelection();
  const text = selection?.toString().trim() ?? '';
  if (!selection || selection.isCollapsed || text.length < PICK_MIN) return null;
  const surfaceOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('[data-words]') ?? null;
  const frame = doc === host.ownerDocument ? null : doc.defaultView?.frameElement ?? null;
  const surface = frame ? surfaceOf(frame) : surfaceOf(selection.anchorNode);
  if (!surface || !host.contains(surface) || (!frame && surfaceOf(selection.focusNode) !== surface)) return null;
  return { range: selection.getRangeAt(0), messageId: surface.dataset.words!, text };
}

export function ReadingArea({ agentName, onAsk, words, children }: {
  /** Whom picked words are asked about; null where nothing can be asked (a code, a finished conversation). */
  agentName: string | null;
  onAsk: (messageId: string, text: string) => void;
  /** The words to light, while a plan line is pointed at. */
  words: string | null;
  children: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const picked = useRef<Pick | null>(null);
  useEffect(() => { picked.current = pick; }, [pick]);
  // While the mouse is still selecting, or a finger is on the button (iOS drops the selection first), nothing changes.
  const selecting = useRef(false);
  const pressing = useRef(false);

  const look = useCallback((doc: Document) => {
    const box = host.current;
    if (!box || pressing.current) return;
    const found = selecting.current ? null : selectionIn(doc, box);
    const lines = found ? rangeBoxes(found.range) : [];
    const last = lines[lines.length - 1];
    if (!found || !last) {
      // Only its own document may take a pick away: the page has no selection while a frame has one.
      setPick((now) => (now?.doc === doc ? null : now));
      return;
    }
    const home = box.getBoundingClientRect();
    // A selection that runs on below the screen keeps its button in sight.
    const bottom = Math.min(last.bottom, (box.closest('[data-thread-scroll]')?.getBoundingClientRect().bottom ?? window.innerHeight) - 48);
    // A finger's own handles hang under the words.
    const gap = window.matchMedia('(pointer: coarse)').matches ? 26 : 6;
    setPick({
      doc, messageId: found.messageId, text: found.text,
      top: bottom - home.top + gap,
      left: Math.max(0, Math.min(last.left - home.left, home.width - BUTTON_WIDTH)),
    });
  }, []);

  /** Follows what is selected in a document: the page's, or an email's frame. */
  const listen = useCallback((doc: Document): (() => void) => {
    const onSelection = () => look(doc);
    const onDown = (event: PointerEvent) => { selecting.current = event.pointerType === 'mouse' && event.button === 0 && !button.current?.contains(event.target as Node); };
    const onUp = () => { selecting.current = false; look(doc); };
    const onKey = (event: KeyboardEvent) => {
      if (picked.current?.doc !== doc || event.target === button.current) return;
      if (event.key === 'Escape') { doc.getSelection()?.removeAllRanges(); return; }
      // Words picked with the keyboard: Tab goes to their button before anything else on the page.
      if (event.key === 'Tab' && !event.shiftKey) { event.preventDefault(); button.current?.focus(); }
    };
    doc.addEventListener('selectionchange', onSelection);
    doc.addEventListener('pointerdown', onDown);
    doc.addEventListener('pointerup', onUp);
    doc.addEventListener('keydown', onKey);
    return () => {
      doc.removeEventListener('selectionchange', onSelection);
      doc.removeEventListener('pointerdown', onDown);
      doc.removeEventListener('pointerup', onUp);
      doc.removeEventListener('keydown', onKey);
    };
  }, [look]);
  useEffect(() => (agentName ? listen(document) : undefined), [agentName, listen]);

  // ── Lit words ──
  // A new object each time: pointing at a line may already want these words, from before their fold opened.
  const [shown, setShown] = useState<{ words: string } | null>(null);
  const hide = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(hide.current), []);
  // A frame that loads (again) may hold the words that are wanted.
  const [frames, setFrames] = useState(0);
  const lit = words ?? shown?.words;
  useEffect(() => {
    if (!lit || !host.current || !layer.current) return;
    const range = rangeOf(host.current, lit);
    return range ? paint(range, layer.current) : undefined;
  }, [lit, shown, frames]);

  const canPick = !!agentName;
  const reading = useMemo((): Reading => ({
    frameLoaded(frame) {
      const doc = frame.contentDocument;
      if (!doc) return () => {};
      setFrames((count) => count + 1);
      if (!canPick) return () => {};
      const stop = listen(doc);
      // Some browsers never call back from a frame that may not run scripts: that one is asked instead.
      let heard = false;
      const probe = () => { heard = true; };
      doc.addEventListener('pm-probe', probe, { once: true });
      doc.dispatchEvent(new Event('pm-probe'));
      const timer = heard ? undefined : window.setInterval(() => look(doc), LISTEN_MS);
      return () => { stop(); window.clearInterval(timer); };
    },
    show(wanted) {
      const range = host.current && rangeOf(host.current, wanted);
      const first = range && rangeBoxes(range)[0];
      const scroller = host.current?.closest<HTMLElement>('[data-thread-scroll]');
      if (!first || !scroller) return false;
      const view = scroller.getBoundingClientRect();
      scroller.scrollTo({ top: scroller.scrollTop + first.top - view.top - view.height / 3, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      setShown({ words: wanted });
      window.clearTimeout(hide.current);
      hide.current = window.setTimeout(() => setShown(null), SHOW_MS);
      return true;
    },
  }), [canPick, listen, look]);

  const ask = () => {
    pressing.current = false;
    if (!pick) return;
    onAsk(pick.messageId, pick.text);
    pick.doc.getSelection()?.removeAllRanges();
    setPick(null);
  };

  return (
    <ReadingContext.Provider value={reading}>
      <div ref={host} className="relative">
        {children}
        <div ref={layer} className="pointer-events-none absolute inset-0 z-[1]" aria-hidden="true" />
        {pick && agentName && (
          <button
            ref={button}
            type="button"
            style={{ top: pick.top, left: pick.left }}
            onPointerDown={(event) => { event.preventDefault(); pressing.current = true; }}
            onPointerCancel={() => { pressing.current = false; }}
            onPointerLeave={() => { pressing.current = false; }}
            onClick={ask}
            onKeyDown={(event) => { if (event.key === 'Escape') { pick.doc.getSelection()?.removeAllRanges(); setPick(null); } }}
            className={`absolute z-[3] inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg bg-surface-overlay px-2.5 text-xs font-medium text-zinc-100 shadow-[var(--shadow-overlay)] ring-1 ring-inset ring-white/[0.1] hover:text-white ${FOCUS}`}
          >
            <ICONS.agent size={14} className="text-zinc-400" aria-hidden="true" />Ask {agentName}
          </button>
        )}
      </div>
    </ReadingContext.Provider>
  );
}
