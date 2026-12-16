'use client';

import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { CircleHelp } from 'lucide-react';
import { isMacPlatform } from '@/lib/chat/app-chat';
import { IconButton } from '@/components/ui/IconButton';
import { Popover } from '@/components/ui/Popover';

type Props = {
  holder: RefObject<HTMLDivElement | null>;
  hintId: string;
  touch: boolean;
  picking: boolean;
  editing: boolean;
  queueing: boolean;
  canInterrupt: boolean;
};

/** Watch the message and quote fields without re-rendering the draft on modifier changes. */
function useModifier(holder: Props['holder']) {
  const [held, setHeld] = useState('');
  useEffect(() => {
    const root = holder.current;
    if (!root) return;
    const clear = () => setHeld('');
    const update = (event: KeyboardEvent) => {
      if (!(event.target instanceof HTMLTextAreaElement) || event.isComposing) return;
      if (event.shiftKey) setHeld('Shift');
      else if (event.metaKey && !event.altKey) setHeld('⌘');
      else if (event.ctrlKey && !event.altKey) setHeld('Ctrl');
      else clear();
    };
    root.addEventListener('keydown', update);
    root.addEventListener('keyup', update);
    root.addEventListener('focusout', clear);
    window.addEventListener('blur', clear);
    return () => {
      root.removeEventListener('keydown', update);
      root.removeEventListener('keyup', update);
      root.removeEventListener('focusout', clear);
      window.removeEventListener('blur', clear);
    };
  }, [holder]);
  return held;
}

export function ComposerShortcuts({ holder, hintId, touch, picking, editing, queueing, canInterrupt }: Props) {
  const held = useModifier(holder);
  const anchor = useRef<HTMLButtonElement>(null);
  const tipId = useId();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = () => { clearTimeout(timer.current); setOpen(true); };
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(false), 160);
  };

  const command = isMacPlatform() ? '⌘' : 'Ctrl';
  const action = editing ? 'save' : queueing ? 'queue' : 'send';
  const interrupt = queueing && !editing;
  const hint = () => {
    if (picking) return 'Enter to select';
    if (held === 'Shift') return 'Shift + Enter for a new line';
    if (held && interrupt && !canInterrupt) return 'Send now unavailable';
    if (held) return `${held} + Enter to ${interrupt ? 'send now' : action}`;
    return `Enter to ${action}`;
  };

  return (
    <div className="chat-shortcuts flex shrink-0 items-center whitespace-nowrap text-[11px] leading-tight text-zinc-400">
      <span id={hintId} className="sr-only">
        {picking ? 'Enter or Tab to select. Escape to close.' : touch ?
          `Return starts a line. Tap ${action}.` :
          `Enter to ${action}. Shift + Enter for a new line.${interrupt && canInterrupt ? ` ${command} + Enter to send now.` : ''}`}
      </span>
      <IconButton
        ref={anchor} label="Chat shortcuts" icon={<CircleHelp />} tooltip={false} size="sm"
        aria-describedby={open ? tipId : undefined}
        onPointerEnter={event => { if (!touch && event.pointerType === 'mouse') show(); }}
        onPointerLeave={event => { if (!touch && event.pointerType === 'mouse') leave(); }}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) show(); }}
        onBlur={() => setOpen(false)}
        onPointerDown={event => event.preventDefault()}
        onClick={() => { if (open) setOpen(false); else show(); }}
      />
      {!touch && <span data-chat-hint="" aria-hidden="true">{hint()}</span>}
      <Popover
        anchorRef={anchor} open={open} role="tooltip" align="start" onClose={() => setOpen(false)} width={294}
        className="rounded-xl border border-white/10 bg-surface-overlay shadow-[var(--shadow-overlay)]"
      >
        <div id={tipId} className="cursor-auto p-3.5 text-xs text-zinc-400" onPointerEnter={show} onPointerLeave={leave}>
          <p className="mb-2.5 font-semibold text-zinc-100">Chat shortcuts</p>
          <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-2 [&_dd]:text-right [&_dd]:text-zinc-200">
            {touch ? <>
              <dt>{editing ? 'Save changes' : queueing ? 'Add a follow-up' : 'Send message'}</dt>
              <dd>{editing ? 'Tap Save' : queueing ? 'Tap Queue' : 'Tap Send'}</dd>
              <dt>New line</dt><dd>Return</dd>
              {!editing && <><dt>Send now</dt><dd>↵ in the queue</dd></>}
            </> : <>
              {picking && <><dt>Select a suggestion</dt><dd>Enter or Tab</dd></>}
              <dt>{editing ? 'Save changes' : 'Send or queue'}</dt><dd>Enter</dd>
              {editing ? <><dt>Cancel edit</dt><dd>Esc</dd></> :
                <><dt>Send now</dt><dd>{command} + Enter</dd></>}
              <dt>New line</dt><dd>Shift + Enter</dd>
              <dt>Find in chat</dt><dd>{command} + F</dd>
              <dt>Focus last message</dt><dd>↑ when empty</dd>
            </>}
            <dt>Mention</dt><dd>@</dd>
            <dt>Quick actions</dt><dd>/</dd>
          </dl>
          {!editing && <p className="mt-3 border-t border-white/10 pt-2.5 leading-relaxed">
            {touch ? 'Tap Queue to wait for the reply.' : 'Enter queues a follow-up while the agent works.'}{' '}
            Send now interrupts the reply and asks for one answer to both messages. Completed actions stay done.
          </p>}
        </div>
      </Popover>
    </div>
  );
}
