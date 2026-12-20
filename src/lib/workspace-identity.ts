import type { AccessContext } from '@/lib/access-control';
import { MODULE_IDS } from '@/lib/modules/registry';

const message = 'Failed to load workspace access';
class AccessRefusedError extends Error {}

async function readAccess(response: Response): Promise<AccessContext> {
  if (!response.ok) {
    const reason = (await response.json().catch(() => null))?.error || message;
    if (response.status === 401 || response.status === 403) throw new AccessRefusedError(reason);
    throw new Error(reason);
  }
  const access: AccessContext = (await response.json()).data.access;
  if (access.status === 'suspended') throw new AccessRefusedError('Account suspended');
  return access;
}

// Grants, modules and reachable projects are sets. A different row order
// should keep the existing context object and all its warm reads.
function scope(access: AccessContext) {
  const sorted = (values: readonly string[]) => [...new Set(values)].sort();
  return JSON.stringify([
    access.member_id, access.role, access.status, access.principal_id, access.principal_role,
    sorted(access.app_permissions), sorted(access.api_permissions), sorted(access.project_ids),
    sorted(access.modules ?? MODULE_IDS),
  ]);
}

/** A change to assigned projects alone has no effect on company-wide
 * knowledge. Keep unrelated reads mounted, including open editors. */
export function changedAccessTables(previous: AccessContext, next: AccessContext) {
  return scope({ ...previous, project_ids: next.project_ids }) === scope(next) ? ['project_members'] : undefined;
}

/** Startup and SIGNED_IN share /me. Startup can wait on getUser longer
 * than a later refresh, so only the latest request may publish its answer. */
export function createWorkspaceIdentity(
  request: () => Promise<Response>,
  publish: (access: AccessContext | null, error: string | null) => void,
) {
  let pending: Promise<AccessContext> | null = null;
  let latest: Promise<AccessContext> | null = null;
  let active: AccessContext | null = null;

  function start(force = false) {
    if (pending && !force) return pending;
    const read: Promise<AccessContext> = request().then(readAccess).finally(() => {
      if (pending === read) pending = null;
    });
    latest = read;
    pending = read;
    return read;
  }

  async function apply(read = start()) {
    try {
      const access = await read;
      if (latest !== read) return;
      if (!active || scope(active) !== scope(access)) active = access;
      publish(active, null);
    } catch (error) {
      if (latest !== read) return;
      if (error instanceof AccessRefusedError) active = null;
      if (!active) publish(null, error instanceof Error ? error.message : message);
      throw error;
    }
  }

  function reset() {
    latest = null;
    pending = null;
    active = null;
    publish(null, null);
  }

  // A successful write or its realtime event must observe the new settings,
  // even when a focus check from before the change is still in flight.
  const refresh = () => apply(start(true));
  return { start, apply, refresh, reset, current: (read: Promise<AccessContext>) => latest === read };
}
