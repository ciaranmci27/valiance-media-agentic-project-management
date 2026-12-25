'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';

/**
 * An invite link to pass on by hand: the link in a read-only field (click
 * selects it all) and a Copy button that says Copied for a moment. When the
 * clipboard is blocked, the selected text is there to copy by keyboard.
 */
export function CopyLinkField({ link, label = 'Invite link', className = '' }: { link: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const copy = async () => {
    input.current?.select();
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // Blocked: the link stays selected for Ctrl+C.
    }
  };

  return (
    <div className={`flex items-center gap-1.5 ${className}`}>
      <TextInput
        ref={input}
        readOnly
        value={link}
        aria-label={label}
        onFocus={() => input.current?.select()}
        className="min-w-0 flex-1"
        inputClassName="font-mono"
      />
      <Button
        type="button"
        variant="secondary"
        onClick={() => { void copy(); }}
        icon={copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      >
        <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
      </Button>
    </div>
  );
}
