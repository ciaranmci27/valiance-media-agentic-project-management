import { toast } from '@/components/ui/Toast';

let dismissLast: (() => void) | null = null;

/** Says what a change to started work did, with the way back. Only the last change can be taken back, so the one before stops offering it. */
export function sayRunChange(words: string, undo?: (() => void) | null): void {
  dismissLast?.();
  dismissLast = toast('success', words, undo ? { action: { label: 'Undo', onClick: undo } } : undefined);
}
