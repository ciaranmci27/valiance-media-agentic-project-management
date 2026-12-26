'use client';

import { useState } from 'react';
import { KeyRound, Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import { Bone, EmptyCard, RailCard, Skeleton, TabToolbar, ToolbarButton } from '@/components/projects/TabLayout';
import { useUndoTrash } from '@/components/projects/useUndoTrash';
import { AvatarGroup } from '@/components/ui/Avatar';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { hasPermission } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { encryptionStatusRead } from '@/lib/reads';
import { useApp } from '@/lib/store';
import { formatAgo } from '@/lib/time-format';
import type { ProjectCredentialListItem } from '@/lib/types';
import { KeyPanel } from './KeyPanel';
import { KeySetup } from './KeySetup';
import { keyType } from './key-types';

/**
 * A project's Keys tab: its logins, API keys, cards and bank details, one row
 * each, opened in the side panel. "Credentials" in the API, the permissions'
 * keys and the client portal.
 */
export function KeysTab({ projectId }: { projectId: string }) {
  const { deleteCredential, getCredentialsByProject, team, getProject } = useApp();
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const undoTrash = useUndoTrash();
  const canManage = hasPermission(access, 'credentials.manage');
  const canRead = canManage || hasPermission(access, 'credentials.reveal_shared');
  const encryption = useRead(canRead && !isDemoMode ? encryptionStatusRead : null);
  const [search, setSearch] = useState('');
  // The open key ('new' adds one), and whether it opens on its form.
  const [open, setOpen] = useState<{ id: string; edit: boolean } | null>(null);

  const toolbar = (loading: boolean, some: boolean) => (
    <TabToolbar
      search={some && !loading ? { value: search, onChange: setSearch, placeholder: 'Search keys' } : undefined}
      extra={loading && <Bone className="h-9 flex-1 rounded-lg sm:w-64 sm:flex-initial" />}
      primary={canManage && (loading ? <Bone className="h-9 w-9 rounded-lg sm:w-24" /> : <ToolbarButton icon={<Plus />} label="Add key" onClick={() => setOpen({ id: 'new', edit: true })} />)}
    />
  );

  if (isDemoMode || !canRead) {
    return <EmptyState framed icon={<Lock />} title="Keys unavailable"
      description={isDemoMode ? 'Keys are unavailable in the demo.' : 'Ask a workspace owner for access to project keys.'} />;
  }
  // A refresh that fails leaves a list that already opened in place.
  if (encryption.data !== true && (encryption.failed || encryption.refreshFailed)) {
    return <EmptyState framed variant="error" title="Could not load keys" description="Check your connection and try again." onRetry={encryption.reload} />;
  }
  if (encryption.data === undefined) {
    return (
      <>
        {toolbar(true, true)}
        <Skeleton label="Loading keys">
          <div className="glass-card divide-y divide-white/[0.06] rounded-xl">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3 px-4 py-3">
                <Bone className="h-8 w-8 flex-shrink-0 rounded-lg" /><Bone className={`h-3.5 ${i % 2 ? 'w-40' : 'w-28'}`} />
              </div>
            ))}
          </div>
        </Skeleton>
      </>
    );
  }
  if (!encryption.data) {
    if (canManage && hasPermission(access, 'settings.manage')) return <KeySetup />;
    return (
      <RailCard title="Keys unavailable" icon={<Lock size={16} className="text-zinc-400" aria-hidden="true" />}>
        <p className="text-sm text-zinc-400">Ask a workspace owner to finish setting up encryption.</p>
      </RailCard>
    );
  }

  const keys = getCredentialsByProject(projectId);
  const query = search.trim().toLowerCase();
  const shown = keys.filter((key) => !query || key.label.toLowerCase().includes(query) || keyType(key.category).label.toLowerCase().includes(query));
  const openKey = open && open.id !== 'new' ? keys.find((key) => key.id === open.id) : null;
  const onProject = new Set(getProject(projectId)?.member_ids ?? []);
  // An owner already opens every key, and so do you if you are here to share one.
  const people = team.filter((member) => member.id !== teamMemberId && member.role !== 'owner' && onProject.has(member.id));

  // Acts at once with Undo (DESIGN.md Rule 6).
  const trash = async (key: ProjectCredentialListItem) => {
    setOpen(null);
    if (await deleteCredential(key.id)) undoTrash('project_credentials', key.id, { message: 'Key moved to Trash' });
  };

  const name = (key: ProjectCredentialListItem, meta?: string) => {
    const Icon = keyType(key.category).icon;
    return (
      <span className="flex min-w-0 items-center gap-3">
        <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-zinc-300"><Icon size={15} aria-hidden="true" /></span>
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-2">
            <button type="button" onClick={(event) => { event.stopPropagation(); setOpen({ id: key.id, edit: false }); }}
              className="min-w-0 truncate rounded text-left font-medium text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              {key.label}
            </button>
            {key.submitted_by_client && <Pill tone="info" className="flex-shrink-0">From client</Pill>}
          </span>
          {meta && <span className="mt-0.5 block truncate text-xs text-zinc-400">{meta}</span>}
        </span>
      </span>
    );
  };
  // Someone taken off the project no longer opens its keys.
  const sharedWith = (key: ProjectCredentialListItem) => people.filter((member) => key.shared_member_ids?.includes(member.id));
  const menu = (key: ProjectCredentialListItem) => (
    <RowActionsMenu label={`Actions for ${key.label}`} actions={[
      { label: 'Edit', icon: <Pencil size={14} />, onClick: () => setOpen({ id: key.id, edit: true }) },
      { label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger', onClick: () => void trash(key) },
    ]} />
  );
  const columns: Column<ProjectCredentialListItem>[] = [
    { key: 'name', header: 'Name', sortValue: (key) => key.label.toLowerCase(), render: (key) => name(key), width: 'w-[42%]' },
    { key: 'type', header: 'Type', sortValue: (key) => keyType(key.category).label, render: (key) => keyType(key.category).label },
    // Someone a key is shared with sees only their own access, so the column would say nothing.
    ...(canManage ? [{
      key: 'shared', header: 'Shared with', render: (key: ProjectCredentialListItem) => {
        const members = sharedWith(key);
        return members.length
          ? <span aria-label={members.map((member) => member.name).join(', ')} role="img" className="inline-flex"><AvatarGroup users={members} /></span>
          : <span className="text-zinc-500">Not shared</span>;
      },
    }] : []),
    { key: 'updated', header: 'Updated', sortValue: (key) => key.updated_at, render: (key) => <span className="whitespace-nowrap text-zinc-400">{formatAgo(key.updated_at)}</span> },
    ...(canManage ? [{ key: 'actions', header: <span className="sr-only">Actions</span>, align: 'right' as const, width: 'w-16', render: menu }] : []),
  ];

  return (
    <>
      {toolbar(false, keys.length > 0)}
      {keys.length === 0 ? (
        <EmptyCard icon={<KeyRound />} title="No keys yet"
          description={canManage ? 'Keep logins, API keys, cards and bank details here, encrypted, and choose who can open each one.' : 'Keys someone shares with you show here.'} />
      ) : shown.length === 0 ? (
        <EmptyState framed variant="filtered" title="No keys match" onClearFilters={() => setSearch('')} />
      ) : (
        <DataTable columns={columns} data={shown} keyExtractor={(key) => key.id} onRowClick={(key) => setOpen({ id: key.id, edit: false })}
          initialSort={{ key: 'name', dir: 'asc' }} pageSize={SHOW_MORE_STEP} noun="keys" fixedLayout
          mobileCard={(key) => (
            <div className="glass-card flex items-center justify-between gap-3 rounded-xl p-4 text-sm">
              {name(key, [keyType(key.category).label, canManage && sharedWith(key).length ? `Shared with ${sharedWith(key).length}` : null, formatAgo(key.updated_at)].filter(Boolean).join(' · '))}
              {canManage && menu(key)}
            </div>
          )} />
      )}
      {open && (open.id === 'new' || openKey) && (
        <KeyPanel key={open.id} projectId={projectId} record={openKey ?? null} startEditing={open.edit} people={people} canManage={canManage}
          onClose={() => setOpen(null)} onTrash={(key) => void trash(key)} />
      )}
    </>
  );
}
