import { linkParts, type TextPart } from '@/lib/communications/email/display';

/**
 * Links in plain text, the way the app shows them everywhere: a
 * `[text](https://...)` link is labelled with its text, and a bare web
 * address with its short label ("loom.com/share/..." becomes "loom.com").
 * Only http and https are links; any other scheme stays plain text. The
 * stored text is never changed: the API, MCP and editing all keep it raw.
 */

/** The longest label a `[text](url)` link may have; past it, the brackets stay as typed. */
const MAX_LABEL = 300;

/**
 * Where a `(url)` that opens at `open` closes: the url runs to the bracket
 * that balances the opening one, so a Wikipedia address like
 * `.../Foo_(bar)` keeps its own brackets. Null when it is not a web
 * address, holds a space, or never closes.
 */
function markdownUrl(text: string, open: number): { url: string; end: number } | null {
  if (!/^\(https?:\/\//i.test(text.slice(open, open + 9))) return null;
  let depth = 0;
  for (let i = open + 1; i < text.length; i++) {
    const char = text[i];
    if (/\s|[<>"]/.test(char)) return null;
    if (char === '(') depth++;
    else if (char === ')') {
      if (depth === 0) {
        const url = text.slice(open + 1, i);
        return /^https?:\/\/[^/?#]/i.test(url) ? { url, end: i + 1 } : null;
      }
      depth--;
    }
  }
  return null;
}

/** The text split into plain runs and links, each link with the label it shows. */
export function textLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let plainFrom = 0;
  const pushPlain = (to: number) => {
    if (to > plainFrom) parts.push(...linkParts(text.slice(plainFrom, to)));
  };
  let at = text.indexOf('[');
  while (at !== -1) {
    // The label runs to the first ']' with no '[' or line break before it.
    const close = text.indexOf(']', at + 1);
    const label = close === -1 ? '' : text.slice(at + 1, close);
    const link = close !== -1 && text[close + 1] === '(' && label.trim() && label.length <= MAX_LABEL && !/[[\n]/.test(label)
      ? markdownUrl(text, close + 1)
      : null;
    if (link) {
      pushPlain(at);
      parts.push({ url: link.url, label: label.trim() });
      plainFrom = link.end;
      at = text.indexOf('[', link.end);
    } else {
      at = text.indexOf('[', at + 1);
    }
  }
  pushPlain(text.length);
  // Neighbouring plain runs read as one.
  return parts.reduce<TextPart[]>((out, part) => {
    const last = out[out.length - 1];
    if (last && 'text' in last && 'text' in part) out[out.length - 1] = { text: last.text + part.text };
    else out.push(part);
    return out;
  }, []);
}

/**
 * The text as a preview shows it, labels only: `[text](url)` becomes text
 * and a bare address its short label. For task cards and rows, notification
 * lines, emails and chat notices; never for what the API or MCP answer.
 */
export function previewText(text: string): string;
export function previewText(text: string | null | undefined): string | null;
export function previewText(text: string | null | undefined): string | null {
  if (!text) return text ?? null;
  return textLinks(text).map((part) => ('url' in part ? part.label : part.text)).join('');
}
