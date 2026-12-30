import { delayWords, type TaskDelay } from '@/lib/task-delays';

/** What was said about a delay: "Waiting on a supplier or vendor · Northwind Labels", then the details. Only details: those alone. */
export function DelayNote({ delay }: { delay: Pick<TaskDelay, 'reason' | 'waiting_on' | 'details'> }) {
  const words = delayWords(delay) || (delay.details ? '' : 'Details not shown to you');
  return (
    <div className="min-w-0">
      {words && <p className="break-words text-sm text-zinc-200">{words}</p>}
      {delay.details && <p className={`whitespace-pre-wrap break-words text-sm ${words ? 'mt-0.5 text-zinc-400' : 'text-zinc-200'}`}>{delay.details}</p>}
    </div>
  );
}
