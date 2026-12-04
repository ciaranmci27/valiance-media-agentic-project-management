'use client';

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { MARKDOWN_PROSE, markdownToHtml } from '@/components/ui/Markdown';
import { toast } from '@/components/ui/Toast';
import { COLLAPSED_PX, shouldCollapse } from '@/lib/chat/compose';

/**
 * An agent's answer as safe Markdown, for a chat bubble: links into the app
 * open in place (the rest in a new tab, without access to this page), code
 * blocks carry a Copy button, and an answer taller than COLLAPSE_AT_PX folds
 * with a fade and Show more.
 */

/** Answer prose, a touch tighter inside a bubble; app links read as quiet chips. */
const BUBBLE_PROSE = `${MARKDOWN_PROSE} [&_a[href^='/']]:rounded-md [&_a[href^='/']]:bg-white/[0.06] [&_a[href^='/']]:px-1.5 [&_a[href^='/']]:py-px [&_a[href^='/']]:no-underline [&_a[href^='/']]:text-zinc-100 [&_a[href^='/']:hover]:bg-white/[0.1] [&_blockquote]:text-zinc-400 [&_pre]:relative [&_pre]:pr-14`;

/** Links an agent writes to the app's own address read as links in place. */
export function internalLinks(text: string): string {
  if (typeof window === 'undefined') return text;
  const origin = window.location.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`${origin}(/[^\\s)\\]]*)`, 'g'), '$1');
}

const COPY_CLASS = 'absolute right-1.5 top-1.5 rounded-md bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

const FOLDED = 'overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]';

export async function copyText(text: string, done = 'Copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast('success', done);
  } catch {
    toast('error', 'Could not copy. Select the text and copy it instead.');
  }
}

export function ChatMarkdown({ text, onNavigate, plain = false, className = '' }: {
  text: string;
  onNavigate?: () => void;
  /** Your own words: shown as typed (no Markdown), still folding when long. */
  plain?: boolean;
  className?: string;
}) {
  const router = useRouter();
  const html = useMemo(() => (plain ? '' : markdownToHtml(internalLinks(text))), [text, plain]);
  const body = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    // Links into the app open here; the rest keep the new tab the sanitizer gave them.
    el.querySelectorAll<HTMLAnchorElement>('a[href^="/"]').forEach((a) => { a.removeAttribute('target'); a.removeAttribute('rel'); });
    el.querySelectorAll('pre').forEach((pre) => {
      if (pre.querySelector('[data-copy-code]')) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.copyCode = '';
      button.className = COPY_CLASS;
      button.textContent = 'Copy';
      button.setAttribute('aria-label', 'Copy code');
      pre.appendChild(button);
    });
    setTall(shouldCollapse(el.scrollHeight));
  }, [html, text]);

  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const copy = target.closest('[data-copy-code]');
    if (copy) {
      event.preventDefault();
      const code = copy.parentElement?.querySelector('code')?.textContent ?? '';
      void copyText(code, 'Code copied');
      return;
    }
    const anchor = target.closest('a');
    if (!anchor || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    const href = anchor.getAttribute('href') ?? '';
    const url = (() => { try { return new URL(href, window.location.origin); } catch { return null; } })();
    if (!url || url.origin !== window.location.origin) return;
    event.preventDefault();
    router.push(`${url.pathname}${url.search}`);
    onNavigate?.();
  };

  const folded = tall && !open;
  return (
    <div className={className}>
      {plain ? (
        <div ref={body} className={`whitespace-pre-wrap break-words ${folded ? FOLDED : ''}`} style={folded ? { maxHeight: COLLAPSED_PX } : undefined}>{text}</div>
      ) : (
        <div
          ref={body}
          className={`${BUBBLE_PROSE} text-zinc-200 ${folded ? FOLDED : ''}`}
          style={folded ? { maxHeight: COLLAPSED_PX } : undefined}
          onClick={onClick}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
      {tall && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="mt-1 inline-flex items-center gap-1 rounded px-1 text-xs font-medium text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {open ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
