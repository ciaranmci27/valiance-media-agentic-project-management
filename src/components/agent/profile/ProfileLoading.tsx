import { useSyncExternalStore, type ReactNode } from 'react';
import { Gauge, KeyRound, ListChecks, Network, PlayCircle, Receipt, Server, ShieldCheck, StickyNote, Users } from 'lucide-react';
import { DataTable } from '@/components/ui/DataTable';
import { Card, CardRow } from '@/components/ui/Card';
import { Bone, Skeleton, SkeletonRows } from '@/components/ui/Skeleton';
import { ICONS } from '@/lib/icons';
import { AUTONOMY_FIELD_LABEL } from '@/lib/autonomy-levels';

function subscribeToHash(change: () => void) {
  window.addEventListener('hashchange', change);
  window.addEventListener('popstate', change);
  return () => {
    window.removeEventListener('hashchange', change);
    window.removeEventListener('popstate', change);
  };
}

export function useProfileHash() {
  return useSyncExternalStore(subscribeToHash, () => window.location.hash, () => '');
}

export function FieldPlaceholder({ label }: { label?: string }) {
  return (
    <div className="min-w-0 space-y-1.5">
      {label ? <p className="text-xs font-medium text-zinc-300">{label}</p> : <Bone className="h-4 w-1/3" />}
      <Bone className="h-9 w-full rounded-lg" />
      <Bone className="h-3.5 w-2/3" />
    </div>
  );
}

export function RulesSkeleton({ notes, showApproval = true }: { notes: boolean; showApproval?: boolean }) {
  return (
    <Skeleton label="Loading rules" className="space-y-6">
      <CardRow className="lg:grid-cols-2">
        <Card fill title="How it works" icon={<ListChecks />} description={<Bone className="h-4 w-48 max-w-full" />}>
          <div className="divide-y divide-white/[0.06] rounded-xl bg-white/[0.025] ring-1 ring-inset ring-white/[0.06]">
            {showApproval && <div className="px-4 py-3.5"><FieldPlaceholder label={AUTONOMY_FIELD_LABEL} /></div>}
            {[0, 1, 2, 3].map(i => (
              <div key={i} className="space-y-1.5 px-4 py-3.5">
                <div className="flex items-center gap-2.5">
                  <Bone className="h-6 w-11 shrink-0 rounded-full" />
                  <Bone className="h-4 w-1/2" />
                </div>
                <Bone className="h-4 w-full" />
              </div>
            ))}
            <div className="px-4 py-3.5"><FieldPlaceholder /></div>
          </div>
        </Card>
        <Card fill className={notes ? 'lg:row-span-2' : undefined} title="Limits" icon={<Gauge />} description={<Bone className="h-12 w-56 max-w-full" />}>
          <div className="grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 9 }, (_, i) => <FieldPlaceholder key={i} />)}
          </div>
          <div className="mt-4 space-y-1.5">
            <Bone className="h-5 w-16" />
            <Bone className="h-5 w-2/3" />
          </div>
        </Card>
        {notes && <Card title="Agent notes" icon={<StickyNote />}><Bone className="h-14 w-full rounded-xl" /></Card>}
      </CardRow>
    </Skeleton>
  );
}

export function ProjectsSkeleton({ canAdd }: { canAdd: boolean }) {
  return (
    <section aria-labelledby="ap-setup">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id="ap-setup" className="text-sm font-semibold text-white">Set up</h2>
          <Bone className="mt-0.5 h-4 w-32" />
        </div>
        {canAdd && <Bone className="h-7 w-40 rounded-lg" />}
      </div>
      <div className="overflow-hidden rounded-2xl bg-white/[0.02] ring-1 ring-inset ring-white/[0.06]">
        <SkeletonRows label="Loading projects" action />
      </div>
    </section>
  );
}

export function GuideSkeleton({ name }: { name: string }) {
  return (
    <Card className="@container" title={`How to use ${name}`} icon={<ICONS.agent />}>
      <Skeleton label="Loading agent guide" className="grid grid-cols-1 gap-6 @[38rem]:grid-cols-2">
        <div className="space-y-4">
          {['What it does', 'What it won’t do'].map(label => (
            <div key={label}>
              <h3 className="text-xs font-medium text-zinc-400">{label}</h3>
              <div className="mt-2 space-y-1.5">
                <Bone className="h-5 w-full" />
                <Bone className="h-5 w-2/3" />
              </div>
            </div>
          ))}
        </div>
        <div className="space-y-4">
          <div>
            <h3 className="text-xs font-medium text-zinc-400">Where to reach it</h3>
            <div className="mt-2 flex items-center gap-3 rounded-lg bg-white/[0.03] px-3 py-2.5">
              <Bone className="h-8 w-8 rounded-lg" />
              <div className="min-w-0 flex-1 space-y-1">
                <Bone className="h-4 w-20" />
                <Bone className="h-4 w-2/3" />
              </div>
              <Bone className="h-7 w-20 rounded-lg" />
            </div>
          </div>
          <div>
            <h3 className="text-xs font-medium text-zinc-400">Try asking</h3>
            <div className="mt-2 space-y-2">
              {[0, 1, 2].map(i => <Bone key={i} className="h-10 w-full rounded-lg" />)}
            </div>
          </div>
        </div>
      </Skeleton>
    </Card>
  );
}

export function AccessColumns({ main, side }: { main: ReactNode; side: ReactNode }) {
  return (
    <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
      <div className="flex min-w-0 flex-col gap-6">{main}</div>
      <div className="flex min-w-0 flex-col gap-6">{side}</div>
    </div>
  );
}

export function AccessFieldsSkeleton() {
  return (
    <Skeleton label="Loading access" className="flex flex-col gap-6">
      <Card title="Works for" icon={<Network />} id="access-works-for">
        <div className="space-y-4">
          <FieldPlaceholder />
          <Bone className="h-4 w-2/3" />
          <Bone className="h-6 w-1/2" />
        </div>
      </Card>
      <Card title="Who can use it" icon={<Users />} id="access-audience">
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldPlaceholder />
          <FieldPlaceholder />
        </div>
      </Card>
    </Skeleton>
  );
}

export function AccessSkeleton({ personal, own = false }: { personal: boolean; own?: boolean }) {
  return (
    <AccessColumns
      main={<>
        {personal ? (
          <Card title={own ? 'Admin controls' : 'Who it works for'} icon={<Users />}>
            <Skeleton label="Loading access"><Bone className="h-5 w-2/3" /></Skeleton>
          </Card>
        ) : <AccessFieldsSkeleton />}
        <Card title="Where it runs" icon={<Server />}><FieldPlaceholder /></Card>
        {!personal && <Card title="Managed by" icon={<ShieldCheck />}><Bone className="h-6 w-32" /></Card>}
      </>}
      side={<Card title="Agent keys" icon={<KeyRound />}>
        <div className="space-y-2">
          <Bone className="h-4 w-2/3" />
          <Bone className="h-4 w-1/2" />
        </div>
      </Card>}
    />
  );
}

export function BillingSkeleton({ description }: { description?: string }) {
  return (
    <Skeleton label="Loading billing">
      <Card title="Billing" icon={<Receipt />} description={description ?? <Bone className="h-8 w-72 max-w-full" />}>
        <div className="flex items-center gap-2.5">
          <Bone className="h-6 w-11 rounded-full" />
          <span className="text-sm font-medium text-zinc-300">Bills time</span>
        </div>
        <Bone className="mt-1.5 h-4 w-2/3" />
      </Card>
    </Skeleton>
  );
}

export function OverviewSkeleton() {
  return (
    <Skeleton label="Loading overview">
      <Card>
        <div className="flex flex-col gap-4 sm:flex-row">
          <Bone className="h-[72px] w-[72px] shrink-0 rounded-full!" />
          <div className="min-w-0 flex-1 space-y-2">
            <Bone className="h-5 w-40" />
            <Bone className="h-4 w-32" />
            <Bone className="h-5 w-2/3" />
          </div>
        </div>
        <div className="mt-4 border-t border-white/[0.06] pt-4"><Bone className="h-6 w-28" /></div>
      </Card>
    </Skeleton>
  );
}

export const RUN_COLUMNS = {
  status: { key: 'status', header: 'Status', width: 'w-[120px]' },
  agent: { key: 'agent', header: 'Agent' },
  title: { key: 'title', header: 'Worked on' },
  started: { key: 'started', header: 'Started' },
  length: { key: 'length', header: 'Took', align: 'right' },
} as const;

// Leave the rest of the profile table for the title, even with a long unbroken name.
export const PROFILE_RUN_WIDTHS: Partial<Record<string, string>> = { status: 'w-32', started: 'w-28', length: 'w-32' };

export function RunRowsSkeleton({ lockAgent }: { lockAgent: boolean }) {
  const columns = Object.values(RUN_COLUMNS).filter(column => !lockAgent || column.key !== 'agent');
  return (
    <Skeleton label="Loading runs">
      <DataTable
        bare
        fixedLayout={lockAgent}
        columns={columns.map(({ key, ...column }) => ({
          key, ...column, width: lockAgent ? PROFILE_RUN_WIDTHS[key] : undefined,
          render: () => key === 'status' ? <Bone className="h-5 w-20 rounded-full" />
            : key === 'title' ? <Bone className="h-5 w-3/4" />
            : <Bone className={key === 'length' ? 'ml-auto h-3.5 w-12' : 'h-3.5 w-20'} />,
        }))}
        data={[0, 1, 2, 3, 4, 5]}
        keyExtractor={i => String(i)}
        mobileCard={() => (
          <div className="p-4">
            <div className="flex items-center gap-2">
              <Bone className="h-5 w-20 rounded-full" />
              {!lockAgent && <Bone className="h-3.5 w-1/4" />}
              <Bone className="ml-auto h-3.5 w-24" />
            </div>
            <Bone className="mt-2 h-5 w-3/4" />
          </div>
        )}
      />
    </Skeleton>
  );
}

export const PROFILE_FEED_BODY = 'border-t border-white/[0.06] @[68rem]:max-h-[clamp(20rem,45dvh,36rem)] @[68rem]:overflow-y-auto';

export function RunsSkeleton() {
  return (
    <Card toolbar title="Runs" icon={<PlayCircle />} action={<Bone className="h-9 w-24 rounded-lg" />}
      bodyClassName={PROFILE_FEED_BODY}>
      <RunRowsSkeleton lockAgent />
    </Card>
  );
}
