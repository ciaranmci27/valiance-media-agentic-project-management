/**
 * The colour of the browser's own bars on a phone.
 *
 * Safari from iOS 26 ignores theme-color: it takes the colour of a full-width
 * fixed element at the top edge (.app-top-edge, or .app-menu-edge while a
 * tablet's drawer is open), and keeps it for as long as that element is rendered, so
 * each is removed, never faded, when the other takes over (globals.css).
 * Chrome on Android and older Safari read the meta tag this keeps in step.
 */
export function paintBrowserBars(): void {
  const color = getComputedStyle(document.querySelector('.app-menu-edge') ?? document.body).backgroundColor;
  let meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.append(meta);
  }
  meta.content = asRgb(color);
}

/** A mixed colour computes to `color(srgb 0.1 0.2 0.3)`, which older browsers do not take in the tag. */
export function asRgb(color: string): string {
  const mixed = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)/.exec(color);
  if (!mixed) return color;
  return `rgb(${mixed.slice(1).map((part) => Math.round(Math.min(1, Math.max(0, Number(part))) * 255)).join(', ')})`;
}
