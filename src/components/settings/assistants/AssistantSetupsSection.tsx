'use client';

import { useInstantSave } from '@/components/ui/useInstantSave';
import { useMemo, useState } from 'react';
import { AlertTriangle, Trash2, UsersRound } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Button } from '@/components/ui/Button';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { recipients, sameAssignments } from '@/lib/setup/assistant-onboarding';
import { Select } from '@/components/ui/inputs/Select';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { toast } from '@/components/ui/Toast';
import { workspaceApi, WorkspaceApiError } from '@/lib/agent-workspace';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, useRead, setReadData } from '@/lib/query-cache';
import { allGroupsRead, assistantSetupsReadFor, assistantSetupsRead } from '@/lib/reads';
import { skippedSetupWords, type AssistantSetupView, type ProvisionPreview } from '@/lib/assistant';
import { demoBlocked } from './demo';
import { GiveAssistantDialog } from './GiveAssistantDialog';

const ROLE_WORDS: Record<string, string> = { owner: 'Owners', admin: 'Admins', member: 'Members', guest: 'Guests' };

/** People per provisioning call; the loop runs until nobody is left or a round makes nobody new. */
const PAGE = 200;
const MAX_ROUNDS = 50;
const route = '/api/workspace/assistants/provision';

async function previewAssignments() {
  const agents: ProvisionPreview['agents'] = [];
  const pages: ProvisionPreview['agents'][] = [];
  let after: string | undefined;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const page = await workspaceApi<ProvisionPreview>(route, { method: 'POST', body: { dry_run: true, limit: PAGE, after } });
    agents.push(...page.agents);
    pages.push(page.agents);
    if (!page.next_after) {
      if (recipients(agents).length !== page.total_missing) throw new Error('The list changed. Preview recipients again.');
      return { ...page, agents, pages };
    }
    after = page.next_after;
  }
  throw new Error('This list is too large to preview together. Choose fewer roles or groups.');
}

/**
 * Who gets an assistant: roles and groups, each on or off, and one button
 * that gives everyone they match theirs. The button shows who first (a dry
 * run), then makes them, page by page, until nobody is missing, and says
 * how many people got one and how many could not. A setup that cannot be
 * used (its template is gone, or its feature is off) says why on its row
 * and in the preview. New people in a listed role or group get theirs when
 * they join it, and someone whose role changes to a listed one gets theirs
 * then too.
 */
export function AssistantSetupsSection() {
  const { isDemoMode } = useDemo();
  const read = useRead(assistantSetupsReadFor(isDemoMode));
  const groupRead = useRead(allGroupsRead(isDemoMode));
  const groups = groupRead.data ?? [];
  const setups = useMemo(() => read.data ?? [], [read.data]);
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const switches = useInstantSave<boolean>('assistant-setups');
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewAssignments>> | null>(null);
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const people = useMemo(() => recipients(preview?.agents ?? []), [preview]);
  const [result, setResult] = useState<string | null>(null);
  const [giving, setGiving] = useState(false);

  const taken = useMemo(() => new Set(setups.map((setup) => setup.match_role ? `role:${setup.match_role}` : `group:${setup.match_group_id}`)), [setups]);
  const options = [
    ...Object.entries(ROLE_WORDS).filter(([role]) => !taken.has(`role:${role}`)).map(([role, label]) => ({ value: `role:${role}`, label, group: 'Roles' })),
    ...groups.filter((group) => !taken.has(`group:${group.id}`)).map((group) => ({ value: `group:${group.id}`, label: group.name, group: 'Groups' })),
  ];

  const refresh = () => invalidateTables(['assistant_setups', 'team_members']);
  const run = async (key: string, work: () => Promise<void>) => {
    if (demoBlocked(isDemoMode)) return;
    if (busy) return;
    setBusy(key);
    setResult(null);
    try {
      await work();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const selected = options.some(option => option.value === adding);
  const add = () => run('add', async () => {
    const [kind, id] = adding.split(':');
    await workspaceApi('/api/workspace/assistants/setups', { method: 'POST', body: kind === 'role' ? { match_role: id } : { match_group_id: id } });
    setAdding('');
    setPreview(null);
    refresh();
  });
  const toggle = (setup: AssistantSetupView, enabled: boolean) => {
    if (demoBlocked(isDemoMode)) return;
    // The list was made from the rules as they were.
    setPreview(null);
    setResult(null);
    void switches.save(setup.id, enabled, async () => {
      await workspaceApi(`/api/workspace/assistants/setups/${setup.id}`, { method: 'PATCH', body: { enabled } });
      setReadData(assistantSetupsRead, (rows) => (rows ?? []).map((row) => (row.id === setup.id ? { ...row, enabled } : row)));
      refresh();
    });
  };
  const remove = (setup: AssistantSetupView) => run(setup.id, async () => {
    await workspaceApi(`/api/workspace/assistants/setups/${setup.id}`, { method: 'DELETE' });
    setPreview(null);
    refresh();
    toast('success', 'Removed. Assistants it already gave stay with their people.');
  });
  const showPreview = () => run('preview', async () => {
    setShown(SHOW_MORE_STEP);
    setPreview(await previewAssignments());
  });
  const giveEveryone = () => run('give', async () => {
    if (!preview) return;
    const latest = await previewAssignments();
    if (!sameAssignments(preview.agents, latest.agents)) {
      setPreview(latest);
      setShown(SHOW_MORE_STEP);
      setResult('Recipients changed. Review the new list before continuing.');
      return;
    }
    setPreview(null);
    const assigned = new Set<string>();
    let remaining = latest.total_missing;
    try {
      // Send the exact dry-run pages reviewed by the Owner. A late joiner
      // must never replace a departed recipient or extend this run.
      for (const agents of preview.pages) {
        const page = await workspaceApi<ProvisionPreview>(route, { method: 'POST', body: { limit: PAGE, approved: { remaining, agents } } });
        for (const agent of page.agents) if (agent.agent_id) assigned.add(agent.agent_id);
        remaining = page.remaining;
        if (page.agents.some((agent) => !agent.agent_id)) break;
      }
      const made = `${assigned.size} ${assigned.size === 1 ? 'assistant' : 'assistants'} assigned.`;
      setResult(remaining > 0 ? `${made} ${remaining} still waiting. Preview recipients again to check who is left.` : made);
    } catch (error) {
      setResult(error instanceof WorkspaceApiError && error.status === 409
        ? 'Recipients or rules changed. Earlier assignments stay in place. Preview recipients again before continuing.'
        : 'Some assignments may have finished. Preview recipients again before retrying.');
    } finally {
      invalidateTables(['team_members', 'api_keys']);
    }
  });

  const label = (setup: AssistantSetupView) => setup.match_role ? ROLE_WORDS[setup.match_role] ?? setup.match_role : setup.match_group_name ?? 'A removed group';
  const rules = new Map(setups.map((setup) => [setup.id, setup]));
  const enabledCount = setups.filter((setup) => switches.value(setup.id, setup.enabled)).length;

  return (
    <section className="glass-card h-full rounded-xl p-4 lg:p-5" aria-labelledby="assistant-setups-heading">
      <SettingsSectionHeader
        icon={UsersRound}
        headingId="assistant-setups-heading"
        title="Who gets an assistant"
        description="People who join these roles and groups get one automatically. Assistants already given stay when you remove a rule."
        action={<Button size="sm" onClick={() => { if (!demoBlocked(isDemoMode)) setGiving(true); }}>Give someone an assistant</Button>}
      />

      {setups.length > 0 && (
        <ul className="mb-4 max-h-96 divide-y divide-white/[0.06] overflow-y-auto">
          {setups.map((setup) => (
            <li key={setup.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="wrap-anywhere text-sm font-medium text-zinc-100">{label(setup)}</p>
                {setup.skipped_reason ? (
                  <p className="flex items-start gap-1.5 text-xs text-amber-300">
                    <AlertTriangle size={12} className="mt-0.5 flex-shrink-0" aria-hidden="true" />{skippedSetupWords(setup.skipped_reason)}
                  </p>
                ) : (
                  <p className="text-xs text-zinc-400">{setup.match_role ? 'Everyone with this role' : 'Everyone in this group'}</p>
                )}
              </div>
              <div className="flex flex-shrink-0 items-center gap-2">
                <Toggle size="sm" checked={switches.value(setup.id, setup.enabled)} onChange={(value) => void toggle(setup, value)} aria-label={`${label(setup)} get an assistant`} />
                <IconButton size="sm" tone="danger" icon={<Trash2 />} disabled={!!busy}
                  label={`Stop giving ${label(setup)} an assistant`} onClick={() => void remove(setup)} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {read.failed && <EmptyState compact variant="error" title="Could not load assignment rules" onRetry={read.reload} />}
      {read.loading && <SkeletonRows label="Checking existing assignments" rows={2} action className="-mx-4 lg:-mx-5" />}
      {groupRead.failed && <EmptyState compact variant="error" title="Could not load groups" onRetry={groupRead.reload} />}
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 grow basis-48">
          <Select label="Add a role or group" value={selected ? adding : ''} onChange={setAdding} disabled={!!busy || !read.data} options={options} placeholder="Choose" searchable={options.length > 8} emptyText="Every role and group is listed" />
        </div>
        <Button variant="secondary" disabled={!selected || !!busy || !read.data} onClick={() => void add()}>Add rule</Button>
      </div>

      {(enabledCount > 0 || preview || result) && <div className="mt-4 border-t border-white/[0.06] pt-4">
        {result && <p className="mb-3 text-sm text-zinc-300" role="status">{result}</p>}
        {preview ? (
          <div className="rounded-lg bg-white/[0.04] px-4 py-3">
            {preview.skipped_setups.length > 0 && (
              <ul className="mb-3 space-y-1">
                {preview.skipped_setups.map((skip) => {
                  const setup = setups.find((row) => row.id === skip.setup_id);
                  return (
                    <li key={skip.setup_id} className="flex items-start gap-1.5 text-sm text-amber-300">
                      <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
                      <span><span className="font-medium">{setup ? label(setup) : 'A setup'}:</span> {skippedSetupWords(skip.reason)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
            {preview.total_missing === 0 ? (
              <p className="text-sm text-zinc-300">{preview.skipped_setups.length > 0 ? 'Nobody else is missing one from the setups that work.' : 'Everyone these roles and groups match already has theirs.'}</p>
            ) : (
              <>
                <p className="text-sm text-zinc-200">
                  {preview.agents.length} {preview.agents.length === 1 ? 'assistant' : 'assistants'} for {people.length} {people.length === 1 ? 'person' : 'people'}
                </p>
                <ul className="mt-2 grid gap-2 text-sm text-zinc-300 sm:grid-cols-2">
                  {people.slice(0, shown).map((person) => (
                    <li className="min-w-0 wrap-anywhere" key={person.id}>
                      {person.name}
                      {person.assignments.map((row) => {
                        const rule = rules.get(row.setup_id);
                        const template = rule?.template_key === row.template_key ? rule.template_label : null;
                        return (
                          <span className="block text-xs text-zinc-400" key={row.setup_id}>
                            {rule ? label(rule) : 'Assignment rule'} · {template || row.template_key}
                          </span>
                        );
                      })}
                    </li>
                  ))}
                </ul>
                <ShowMore shown={shown} total={people.length} onMore={() => setShown((n) => n + SHOW_MORE_STEP)} noun="people" />
                <p className="mt-2 text-xs text-zinc-400">They can start once the AI server connects and picks them up. No invitation email is sent.</p>
              </>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="ghost" disabled={!!busy} onClick={() => setPreview(null)}>Cancel</Button>
              {preview.total_missing > 0 && (
                <Button disabled={!!busy} onClick={() => void giveEveryone()}>
                  {busy === 'give' ? 'Assigning' : 'Assign assistants'}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <Button variant="secondary" icon={<ICONS.ai size={14} aria-hidden="true" />} disabled={enabledCount === 0 || !!busy} onClick={() => void showPreview()}>
            {busy === 'preview' ? 'Checking recipients' : busy === 'give' ? 'Assigning' : 'Preview recipients'}
          </Button>
        )}
      </div>}
      <GiveAssistantDialog isOpen={giving} onClose={() => setGiving(false)} />
    </section>
  );
}
