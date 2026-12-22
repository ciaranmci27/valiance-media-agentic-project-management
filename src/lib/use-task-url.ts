'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { closeTask, openTask, openTaskFromUrl, type RecordRef } from '@/lib/panels';

/**
 * Opening a task from anywhere: the one record peek host in the shell
 * (`RecordPeekHost`) shows it over the current page, and the URL carries it
 * as `?task=<id>` so the address bar is a link to it and the phone's Back
 * closes it. Callers only open and close; the host owns the URL.
 */
export function useTaskUrlParam() {
  return { openTask, closeTask };
}

export type TaskUrlStep =
  | { kind: 'none' }
  /** The first record opened: a new history entry, so Back closes it. */
  | { kind: 'push'; taskId: string }
  /** A record replacing an open one: no new entry to back out of. */
  | { kind: 'replace'; taskId: string }
  /** Closing what this session pushed: step back off its entry. */
  | { kind: 'back' }
  /** Closing what came in the URL (a cold load, a pasted link): drop the param, stay on the entry. */
  | { kind: 'clear' };

/**
 * The history rule (chat UX spec 2b): what the URL does when the open record
 * changes. `inUrl` is the URL's `?task=` now, `open` the task the peek shows,
 * `pushed` whether this session pushed the entry the URL is on.
 */
export function taskUrlStep(inUrl: string | null, open: string | null, pushed: boolean): TaskUrlStep {
  if (open === inUrl) return { kind: 'none' };
  if (open) return inUrl ? { kind: 'replace', taskId: open } : { kind: 'push', taskId: open };
  return pushed ? { kind: 'back' } : { kind: 'clear' };
}

/** The current URL with `?task=` set to `taskId`, or without it. */
export function withTaskParam(href: string, taskId: string | null): string {
  const url = new URL(href, 'http://x');
  if (taskId) url.searchParams.set('task', taskId);
  else url.searchParams.delete('task');
  return url.pathname + url.search + url.hash;
}

const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Keeps the open record and the URL's `?task=` in step, for the one host:
 * - The URL changes (a cold load, Back, a link to another page): the peek
 *   follows it (opens, switches or closes).
 * - The peek changes (openTask, closeTask): the URL follows by `taskUrlStep`.
 */
export function useTaskUrlSync(record: RecordRef | null, urlTask: string | null) {
  const inUrl = urlTask && TASK_ID.test(urlTask) ? urlTask : null;
  const open = record?.kind === 'task' ? record.id : null;
  // The entry this session pushed (its address), while the URL is still on it.
  const pushed = useRef<string | null>(null);
  const lastOpen = useRef(open);

  // Remove the peek before the new page and its Ask dock paint.
  useLayoutEffect(() => {
    if (!inUrl) pushed.current = null;
    if (inUrl) openTaskFromUrl(inUrl);
    else closeTask();
  }, [inUrl]);

  // The peek moved: the URL follows (only for changes made in the app, not those the URL caused).
  useEffect(() => {
    if (lastOpen.current === open) return;
    lastOpen.current = open;
    const here = window.location.pathname + window.location.search + window.location.hash;
    const current = new URLSearchParams(window.location.search).get('task');
    const onPushed = pushed.current !== null && pushed.current === here;
    const step = taskUrlStep(current && TASK_ID.test(current) ? current : null, open, onPushed);
    if (step.kind === 'push') {
      window.history.pushState(null, '', withTaskParam(here, step.taskId));
      pushed.current = window.location.pathname + window.location.search + window.location.hash;
    } else if (step.kind === 'replace') {
      window.history.replaceState(null, '', withTaskParam(here, step.taskId));
      if (onPushed) pushed.current = window.location.pathname + window.location.search + window.location.hash;
    } else if (step.kind === 'back') {
      pushed.current = null;
      window.history.back();
    } else if (step.kind === 'clear') {
      pushed.current = null;
      window.history.replaceState(null, '', withTaskParam(here, null));
    }
  }, [open]);
}
