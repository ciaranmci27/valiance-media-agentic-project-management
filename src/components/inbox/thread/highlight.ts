import { findWords } from './find-words';

/**
 * Lights up words where they stand, in the page or inside an email's frame,
 * without touching a node of either: the browser paints the text itself (CSS
 * Custom Highlight API), and one that cannot gets soft boxes laid over it in
 * the page's own layer. Either way nothing moves and nothing is left behind.
 */

const NAME = 'inbox-words';
type FrameWindow = Window & typeof globalThis;

/** The email's own document when these words are in a frame, else the page's. */
function wordsRoot(surface: HTMLElement): Node | null {
  const frame = surface.querySelector('iframe');
  return frame ? frame.contentDocument?.body ?? null : surface;
}

/** Every email's words on screen, the newest first. A folded one is not on screen. */
function surfaces(host: HTMLElement): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>('[data-words]')].filter((surface) => !surface.closest('[inert]')).reverse();
}

/** Where the words first stand, newest email first; null when none of them has them. */
export function rangeOf(host: HTMLElement, words: string): Range | null {
  for (const surface of surfaces(host)) {
    const root = wordsRoot(surface);
    const place = root && findWords(root, words);
    if (!place) continue;
    const range = root.ownerDocument!.createRange();
    range.setStart(place.start.node, place.start.offset);
    range.setEnd(place.end.node, place.end.offset);
    return range;
  }
  return null;
}

/** How far a document's own coordinates sit from the page's: a frame's place in it, border included. */
export function frameOffset(doc: Document): { left: number; top: number } {
  const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
  if (!frame) return { left: 0, top: 0 };
  const box = frame.getBoundingClientRect();
  return { left: box.left + frame.clientLeft, top: box.top + frame.clientTop };
}

/** A range's boxes, line by line, in the page's coordinates. */
export function rangeBoxes(range: Range): { left: number; top: number; right: number; bottom: number }[] {
  const { left, top } = frameOffset(range.startContainer.ownerDocument!);
  return [...range.getClientRects()].filter((box) => box.width > 0 && box.height > 0)
    .map((box) => ({ left: box.left + left, top: box.top + top, right: box.right + left, bottom: box.bottom + top }));
}

/** Paints a range; answers how to take it off again. `layer` is an empty box laid over the emails, for browsers that need it. */
export function paint(range: Range, layer: HTMLElement): () => void {
  const doc = range.startContainer.ownerDocument!;
  const win = doc.defaultView as FrameWindow | null;
  const framed = doc !== layer.ownerDocument;
  // An email is on white paper in either theme, so it needs more color than the page does.
  const brand = getComputedStyle(layer).getPropertyValue('--color-brand-500').trim() || 'Highlight';
  const color = `color-mix(in srgb, ${brand} ${framed ? 38 : 30}%, transparent)`;
  if (win?.Highlight && win.CSS?.highlights) {
    const sheet = new win.CSSStyleSheet();
    sheet.replaceSync(`::highlight(${NAME}) { background-color: ${color}; }`);
    const highlight = new win.Highlight(range);
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    win.CSS.highlights.set(NAME, highlight);
    return () => {
      // A newer highlight may have taken its place already: only its own goes.
      if (win.CSS.highlights.get(NAME) === highlight) win.CSS.highlights.delete(NAME);
      doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((one) => one !== sheet);
    };
  }
  const draw = () => {
    const home = layer.getBoundingClientRect();
    layer.replaceChildren(...rangeBoxes(range).map((box) => {
      const mark = layer.ownerDocument.createElement('span');
      Object.assign(mark.style, {
        position: 'absolute', borderRadius: '3px', background: color,
        left: `${box.left - home.left}px`, top: `${box.top - home.top}px`, width: `${box.right - box.left}px`, height: `${box.bottom - box.top}px`,
      });
      return mark;
    }));
  };
  draw();
  // The boxes follow the words when the page gets narrower or an image above them loads.
  const sizes = new ResizeObserver(draw);
  sizes.observe(layer);
  return () => {
    sizes.disconnect();
    layer.replaceChildren();
  };
}
