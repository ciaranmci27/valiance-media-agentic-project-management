/**
 * A task's own address in the app: /tasks/<id>, whatever project it is in.
 * Server and client safe (no browser code), so server links and the app's
 * own links are built the same way. In the app a click on it opens the task
 * over the page you are on; opened cold (an email, a pasted link) it is the
 * task's own page.
 */
export const taskPath = (id: string) => `/tasks/${id}`;

/**
 * The absolute link to a task: this window's origin in the browser (so a
 * link copied on a preview or a custom domain opens there), else the
 * install's configured address (NEXT_PUBLIC_APP_URL, as emails use).
 */
export function taskUrl(id: string): string {
  const origin = typeof window !== 'undefined'
    ? window.location.origin
    : (process.env.NEXT_PUBLIC_APP_URL ?? '').trim().replace(/\/+$/, '');
  return `${origin}${taskPath(id)}`;
}

const OLD_TASK_LINK = /^\/projects\/[^/]+\/?$/;
const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where a page load of an old task link goes: /projects/<pid>?task=<id> (the
 * form bells, emails and chat apps stored before /tasks/<id>) opens the task's
 * own page, never the project's page with the task over it. Null for anything
 * else. Only full page loads are sent on (the proxy checks): inside the app the
 * peek writes ?task= into whatever page is open, and that stays as it is.
 */
export function oldTaskLinkTarget(pathname: string, search: URLSearchParams): string | null {
  if (!OLD_TASK_LINK.test(pathname)) return null;
  const id = search.get('task');
  return id && TASK_ID.test(id) ? taskPath(id) : null;
}
