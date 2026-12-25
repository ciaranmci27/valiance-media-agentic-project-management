import { useSyncExternalStore, type ReactNode } from 'react';
import { Gauge, KeyRound, ListChecks, Network, PlayCircle, Receipt, Server, ShieldCheck, Users } from 'lucide-react';
import { DataTable } from '@/components/ui/DataTable';
import { Card } from '@/components/ui/Card';
import { Bone, Skeleton, SkeletonRows } from '@/components/ui/Skeleton';
import { ICONS } from '@/lib/icons';
import { AUTONOMY_FIELD_LABEL } from '@/lib/autonomy-levels';
import { ChoiceGrid } from './ChoiceGrid';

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

/** `managedOnly`: a manager's own assistant, whose first card its page already shows. */
export function RulesSkeleton({ managedOnly = false }: { managedOnly?: boolean }) {
  const works = (
    <Card className="@container" title="How it works" icon={<ListChecks />}>
      <Skeleton label="Loading choices"><ChoiceGrid>{[0, 1].map(i => <SwitchPlaceholder key={i} />)}</ChoiceGrid></Skeleton>
    </Card>
  );
  return managedOnly ? works : (
    <div className="space-y-6">
      <Card className="@container" title="When it asks first" icon={<ShieldCheck />}>
        <Skeleton label="Loading choices">
          <ChoiceGrid>
            <FieldPlaceholder label={AUTONOMY_FIELD_LABEL} />
            {[0, 1, 2].map(i => <SwitchPlaceholder key={i} />)}
          </ChoiceGrid>
        </Skeleton>
      </Card>
      {works}
    </div>
  );
}

function SwitchPlaceholder() {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2.5"><Bone className="h-6 w-11 shrink-0 rounded-full!" /><Bone className="h-4 w-1/2" /></div>
      <Bone className="h-3 w-5/6" />
    </div>
  );
}

/** Settings: limits, billing for who sets it, then how it runs. `own`: a manager's own assistant. */
export function SettingsSkeleton({ billing, own = false }: { billing: boolean; own?: boolean }) {
  return (
    <div className="space-y-6">
      <Card className="@container" title="Limits" icon={<Gauge />} description={<Bone className="h-4 w-56 max-w-full" />}>
        <Skeleton label="Loading limits" className="grid gap-4 @lg:grid-cols-2 @4xl:grid-cols-3">
          {Array.from({ length: 9 }, (_, i) => <FieldPlaceholder key={i} />)}
        </Skeleton>
      </Card>
      {billing && <BillingSkeleton />}
      {own && <Card title="Admin controls" icon={<Users />}><Skeleton label="Loading access"><Bone className="h-5 w-2/3" /></Skeleton></Card>}
      <Card title="Where it runs" icon={<Server />}><FieldPlaceholder /></Card>
      <Card title="Agent keys" icon={<KeyRound />}>
        <div className="space-y-2">
          <Bone className="h-4 w-2/3" />
          <Bone className="h-4 w-1/2" />
        </div>
      </Card>
    </div>
  );
}

export function ProjectsSkeleton({ canAdd }: { canAdd: boolean }) {
  return (
    <Card id="ap-projects" title="Project access" icon={<ICONS.project />} bodyClassName="pb-1"
      description={<Bone className="h-4 w-48" />}
      action={canAdd && <Bone className="h-7 w-32 rounded-lg" />}
    >
      <SkeletonRows label="Loading projects" action />
    </Card>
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
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-6">{main}</div>
      <div className="flex min-w-0 flex-col gap-6">{side}</div>
    </div>
  );
}

export function AccessFieldsSkeleton() {
  return (
    <Skeleton label="Loading access" className="flex flex-col gap-6">
      <Card title="Who can use it" icon={<Users />} id="access-audience">
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldPlaceholder />
          <FieldPlaceholder />
        </div>
      </Card>
    </Skeleton>
  );
}

/** Connections: who can use it and where it works. Your own assistant's page already says it is yours. */
export function PeopleSkeleton({ personal, own = false, canAdd }: { personal: boolean; own?: boolean; canAdd: boolean }) {
  return (
    <div className="space-y-6">
      {!own && (personal
        ? <Card title="Who it works for" icon={<Users />}><Skeleton label="Loading access"><Bone className="h-5 w-2/3" /></Skeleton></Card>
        : <AccessColumns main={<><AccessFieldsSkeleton /><Card title="Managed by" icon={<ShieldCheck />}><Bone className="h-6 w-32" /></Card></>}
          side={<Card title="Works for" icon={<Network />}><FieldPlaceholder /></Card>} />)}
      <ProjectsSkeleton canAdd={canAdd} />
    </div>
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
        <div className="space-y-2">
          <Bone className="h-6 w-2/3" />
          <Bone className="h-5 w-40" />
          <Bone className="h-4 w-32" />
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
