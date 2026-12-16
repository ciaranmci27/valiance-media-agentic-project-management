'use client';

import { useId, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Layers, Loader2, Pencil, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { IconButton } from '@/components/ui/IconButton';
import { ICONS } from '@/lib/icons';
import type { OutboxItem } from '@/lib/chat/app-chat-client';

type QueuedItem = Pick<OutboxItem, 'clientId' | 'text' | 'refs' | 'quotes' | 'files'>;

interface QueueProps {
  items: readonly QueuedItem[];
  paused: string | null;
  canInterrupt: boolean;
  busy: string | null;
  onInterrupt: (id: string) => void;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onResume: () => void;
}

export function QueuedMessages({ items, paused, canInterrupt, busy, onInterrupt, onEdit, onRemove, onResume }: QueueProps) {
  const list = useRef<HTMLOListElement>(null);
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const multiple = items.length > 1;
  // A new stack starts folded. Keep the choice through edits and additions.
  if (!multiple && expanded) setExpanded(false);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const blocked = !!busy;

  function focusRow(index: number) {
    const root = list.current?.closest('[data-chat-thread]');
    requestAnimationFrame(() => {
      const rows = list.current?.children;
      const row = rows?.[index] ?? rows?.[index - 1];
      (row?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]') ?? root?.querySelector<HTMLTextAreaElement>('form textarea'))?.focus();
    });
  }

  if (!items.length) return null;
  return (
    <section aria-label="Queued messages" className="chat-queue min-w-0 shrink-0 rounded-xl border border-white/10 text-xs">
      {multiple && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded(value => !value)}
          className="flex min-h-9 w-full items-center gap-2 rounded-xl px-2.5 text-zinc-300 hover:text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
        >
          <Layers size={14} aria-hidden="true" />
          <span aria-live="polite" aria-atomic="true">{items.length} queued</span>
          <Chevron size={14} aria-hidden="true" className="ml-auto" />
        </button>
      )}
      {paused && (
        <div className="flex min-h-8 items-center gap-2 px-2.5 text-zinc-400">
          <span role="status" className="min-w-0 flex-1 [overflow-wrap:anywhere]">{paused}</span>
          <Button type="button" variant="ghost" size="sm" disabled={blocked} onClick={onResume}>Resume</Button>
        </div>
      )}
      <ol id={listId} ref={list} hidden={multiple && !expanded} className="chat-queue-list divide-y divide-white/10 overflow-y-auto overscroll-contain">
        {(!multiple || expanded) && items.map((item, index) => {
          const id = item.clientId;
          const context = [...(item.files ?? []).map(file => file.name), ...item.refs.map(ref => ref.name)].join(' · ');
          const words = [...(item.quotes ?? []).map(quote => quote.note), item.text].filter(Boolean).join(' · ');
          return (
            <li key={id} className="flex items-center gap-1.5 px-2.5 py-1">
              {multiple
                ? <span aria-hidden="true" className="tabular-nums text-zinc-400">{index + 1}</span>
                : <span role="status" className="text-zinc-400">{busy === id ? 'Sending' : 'Queued'}</span>}
              <div className="min-w-0 flex-1">
                {words && <p className="truncate text-zinc-200">{words}</p>}
                {context && <p className="truncate text-zinc-400">{context}</p>}
              </div>
              {(canInterrupt || busy === id) && (
                <IconButton
                  size="sm"
                  icon={busy === id ? <Loader2 className="motion-safe:animate-spin" /> : <ICONS.sendNow />}
                  label={busy === id ? 'Sending' : 'Send now'}
                  aria-description="Add this to the current request for one combined reply"
                  disabled={blocked}
                  onClick={() => onInterrupt(id)}
                />
              )}
              <RowActionsMenu label={`Actions for queued message ${index + 1}`} actions={[
                { label: 'Edit', icon: <Pencil size={14} />, disabled: blocked, onClick: () => onEdit(id) },
                { label: 'Remove', icon: <X size={14} />, variant: 'danger', disabled: blocked, onClick: () => {
                  onRemove(id);
                  focusRow(index);
                } },
              ]} />
            </li>
          );
        })}
      </ol>
    </section>
  );
}
