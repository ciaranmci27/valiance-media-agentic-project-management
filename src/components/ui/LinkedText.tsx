'use client';

import { Fragment, useMemo } from 'react';
import { Tooltip } from '@/components/ui/Tooltip';
import { textLinks } from '@/lib/link-text';

/**
 * Plain text with its links as links that open in a new tab: `[text](url)`
 * shows its text, a bare address its short label, and the full address is
 * in the tooltip on hover or focus. Each link's tooltip trigger is an inline
 * span, so a long label wraps with the sentence around it.
 */
export function LinkedText({ text }: { text: string }) {
  const parts = useMemo(() => textLinks(text), [text]);
  return parts.map((part, index) => ('url' in part ? (
    <Tooltip key={index} inline content={<span className="block max-w-xs whitespace-normal break-all">{part.url}</span>}>
      <a
        href={part.url}
        target="_blank"
        rel="noopener noreferrer"
        className="pointer-events-auto rounded text-brand-300 underline decoration-brand-300/30 underline-offset-2 [overflow-wrap:anywhere] hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        {part.label}
      </a>
    </Tooltip>
  ) : <Fragment key={index}>{part.text}</Fragment>));
}
