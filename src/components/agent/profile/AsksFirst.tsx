'use client';

import { useState, type ReactNode } from 'react';
import { ListChecks, ShieldCheck } from 'lucide-react';
import { AutonomyRequest } from '@/components/agent/AutonomyRequest';
import { agentInboxesRead, saveAsksBeforeEmail, type AgentInboxOwner } from '@/components/agent/agent-inboxes';
import { saveAgentAutonomy } from '@/components/agent/autonomy-api';
import { useAutonomyChange } from '@/components/agent/useAutonomyChange';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { toast } from '@/components/ui/Toast';
import { UndoLine } from '@/components/ui/UndoLine';
import { Select } from '@/components/ui/inputs/Select';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { escalateDefaultLabel, rulesDraftOf } from '@/lib/agent-profile';
import { AGENT_RULE_HELP, AGENT_RULE_LABELS, type AgentRulesUpdate } from '@/lib/agent-rules';
import { workspaceApi, type AgentDetail } from '@/lib/agent-workspace';
import {
  AUTONOMY_FIELD_LABEL, AUTONOMY_WORDS, autonomyChangedLine, autonomyChoices, mayChangeAutonomy, type AutonomyLevel, type AutonomyView,
} from '@/lib/autonomy-levels';
import { groupTargetLabel } from '@/lib/groups';
import { instantSave } from '@/lib/instant-save';
import { peekReadBase, useRead } from '@/lib/query-cache';
import { agentAutonomyRead, agentDetailRead, allGroupsRead } from '@/lib/reads';
import { useApp } from '@/lib/store';
import { ChoiceGrid } from './ChoiceGrid';
import { DEMO_NOTICE } from './LimitsPanel';

/**
 * Abilities, the same two cards for a company agent and an assistant:
 * - When it asks first: how much it asks overall, then one switch per kind of
 *   work. Tasks it finds in email and every other task are separate choices,
 *   side by side, each with its own rule.
 * - How it works: what it picks up and how its replies show.
 * Every choice shows at once and saves on its own (instantSave), so nothing
 * else on the page waits.
 */

type RulesPatch = { rules?: AgentRulesUpdate; stream_replies?: boolean };

function saveRules(agentId: string, isDemo: boolean, patch: RulesPatch) {
  const read = agentDetailRead(agentId, isDemo);
  return instantSave<AgentDetail | null, RulesPatch>({
    read,
    tables: ['team_members'],
    apply: (detail, change) => detail && {
      ...detail,
      rules: { ...detail.rules, ...change.rules },
      agent: change.stream_replies === undefined ? detail.agent : { ...detail.agent, stream_replies: change.stream_replies },
    },
    merge: (first, second) => ({ ...first, ...second, ...(first.rules || second.rules ? { rules: { ...first.rules, ...second.rules } } : {}) }),
    send: async change => {
      const result = await workspaceApi<Pick<AgentDetail, 'rules' | 'limits'>>(`/api/workspace/agents/${encodeURIComponent(agentId)}`, { method: 'PATCH', body: change });
      const detail = peekReadBase(read);
      return detail ? {
        ...detail,
        rules: change.rules ? result.rules : detail.rules,
        agent: change.stream_replies === undefined ? detail.agent : { ...detail.agent, stream_replies: change.stream_replies },
      } : null;
    },
  }, patch);
}

function useRules(agentId: string, isDemo: boolean) {
  return (patch: RulesPatch) => {
    if (isDemo) return toast('info', DEMO_NOTICE);
    saveRules(agentId, isDemo, patch).catch((error: unknown) => toast('error', error instanceof Error ? error.message : 'Could not save. Try again.'));
  };
}

export function AsksFirstCard({ agentId, name, detail, managed, isDemo, inboxes, autonomy: showAutonomy = true }: {
  agentId: string;
  name: string;
  /** What its manager may see. Null while that loads, or when the viewer does not manage it. */
  detail: AgentDetail | null;
  /** Whether the viewer sees its task rules, and whether they may change them. */
  managed: 'edit' | 'read' | null;
  isDemo: boolean;
  /** Whose inboxes it sorts; null when the viewer has none to decide on. */
  inboxes: AgentInboxOwner | null;
  autonomy?: boolean;
}) {
  const save = useRules(agentId, isDemo);
  const rules = detail ? rulesDraftOf(detail.rules) : null;
  const locked = managed !== 'edit';
  const email = useRead(inboxes ? agentInboxesRead(agentId, inboxes, isDemo) : null);
  const sorted = email.data ?? [];
  const saveEmail = (id: string, asks: boolean) => {
    if (isDemo) return toast('info', DEMO_NOTICE);
    saveAsksBeforeEmail(agentId, inboxes!, isDemo, id, asks).catch((error: unknown) =>
      toast('error', error instanceof Error ? error.message : 'Could not save. Try again.'));
  };
  const placeholder = <RowPlaceholder />;
  return (
    <Card className="@container" title="When it asks first" icon={<ShieldCheck />} id="asks-first"
      description={`Money, deleting and access changes always wait for a person.`}>
      <ChoiceGrid>
        {showAutonomy && <div><AutonomyField agentId={agentId} name={name} isDemo={isDemo} /></div>}
        {inboxes && (email.failed ? (
          <div><EmptyState compact variant="error" title="Could not load its inboxes" onRetry={email.reload} /></div>
        ) : !email.data ? placeholder : sorted.map(inbox => (
          <div key={inbox.id}>
            <Toggle
              checked={!inbox.auto_apply}
              onChange={asks => saveEmail(inbox.id, asks)}
              label="Ask before adding tasks from email"
              description={<>
                {sorted.length > 1 || inboxes === 'team' ? <span className="wrap-anywhere">For {inbox.address}. </span> : null}
                On: tasks and changes wait on the email for approval. Off: it applies what it is sure of, with Undo.
              </>}
            />
          </div>
        )))}
        {managed && (!rules ? placeholder : (
          <div>
            <Toggle
              checked={rules.agent_create_policy === 'approval'}
              onChange={on => save({ rules: { agent_create_policy: on ? 'approval' : 'live' } })}
              label={sorted.length ? 'Ask before adding all other tasks' : AGENT_RULE_LABELS.agent_create_policy}
              description={AGENT_RULE_HELP.agent_create_policy}
              disabled={locked}
            />
          </div>
        ))}
        {managed && (!rules ? placeholder : (
          <div>
            <Toggle
              checked={rules.agent_close_policy === 'review'}
              onChange={on => save({ rules: { agent_close_policy: on ? 'review' : 'close' } })}
              label={AGENT_RULE_LABELS.agent_close_policy}
              description={AGENT_RULE_HELP.agent_close_policy}
              disabled={locked}
            />
          </div>
        ))}
        {managed && detail && !detail.agent.delegate_of && (
          <div><Escalation detail={detail} disabled={locked} isDemo={isDemo} onChange={rules => save({ rules })} /></div>
        )}
      </ChoiceGrid>
    </Card>
  );
}

export function HowItWorksCard({ agentId, detail, canManage, isDemo }: {
  agentId: string; detail: AgentDetail | null; canManage: boolean; isDemo: boolean;
}) {
  const save = useRules(agentId, isDemo);
  return (
    <Card className="@container" title="How it works" icon={<ListChecks />} id="rp-rules">
      <ChoiceGrid>
        {!detail ? <><RowPlaceholder /><RowPlaceholder /></> : <>
          <div>
            <Toggle
              checked={rulesDraftOf(detail.rules).agent_self_assign}
              onChange={on => save({ rules: { agent_self_assign: on } })}
              label={AGENT_RULE_LABELS.agent_self_assign}
              description={AGENT_RULE_HELP.agent_self_assign}
              disabled={!canManage}
            />
          </div>
          <div>
            <Toggle
              checked={detail.agent.stream_replies !== false}
              onChange={on => save({ stream_replies: on })}
              label="Stream replies"
              description="Show the reply as it is written in Telegram, Slack and Discord."
              disabled={!canManage}
            />
          </div>
        </>}
      </ChoiceGrid>
    </Card>
  );
}

function RowPlaceholder() {
  return (
    <Skeleton label="Loading choices" className="space-y-2">
      <div className="flex items-center gap-2.5"><Bone className="h-6 w-11 shrink-0 rounded-full!" /><Bone className="h-4 w-1/2" /></div>
      <Bone className="h-3 w-5/6" />
    </Skeleton>
  );
}

export function AsksFirstSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <Card className="@container" title="When it asks first" icon={<ShieldCheck />}>
      <ChoiceGrid>{Array.from({ length: rows }, (_, i) => <RowPlaceholder key={i} />)}</ChoiceGrid>
    </Card>
  );
}

/** How much it asks overall. Raising it asks to confirm. Absent while the server has no levels. */
function AutonomyField({ agentId, name, isDemo }: { agentId: string; name: string; isDemo: boolean }) {
  const read = agentAutonomyRead(agentId, isDemo);
  const answer = useRead(read);
  const view = answer.data;
  const level = view?.level ?? null;
  const [undo, setUndo] = useState<{ from: AutonomyLevel; to: AutonomyLevel } | null>(null);
  const apply = async (to: AutonomyLevel, undoing = false) => {
    if (!view || !level || to === level) return;
    setUndo(undoing ? null : { from: level, to });
    try {
      await instantSave<AutonomyView | null, AutonomyLevel>({
        read, apply: (current, next) => current && { ...current, level: next },
        send: next => saveAgentAutonomy(agentId, next), merge: (_, next) => next,
      }, to);
    } catch (error) {
      setUndo(null);
      toast('error', error instanceof Error ? error.message : 'Could not save. Try again.');
    }
  };
  const change = useAutonomyChange(agentId, level, view, isDemo, apply);
  if (answer.loading) return (
    <Skeleton label="Loading approval choices" className="space-y-2">
      <Bone className="h-4 w-32" /><Bone className="h-9 w-full rounded-lg" /><Bone className="h-3 w-2/3" />
    </Skeleton>
  );
  if (answer.failed) return <EmptyState compact variant="error" title="Could not load approval choices" onRetry={answer.reload} />;
  if (!view || !level) return null;
  return (
    <div className="space-y-2">
      {change.dialog}
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 grow basis-56">
          <Select label={AUTONOMY_FIELD_LABEL} value={level} onChange={next => change.choose(next as AutonomyLevel)}
            options={autonomyChoices({ level: view.level, may_set: [...view.may_set, level] })}
            disabled={isDemo || !mayChangeAutonomy(view)} description={AUTONOMY_WORDS[level].description} />
        </div>
        <div className="empty:hidden sm:pt-6"><AutonomyRequest agentId={agentId} view={view} isDemo={isDemo} /></div>
      </div>
      {undo && undo.to === level && view.may_set.includes(undo.from) && (
        <UndoLine onUndo={() => change.choose(undo.from, true)}>{`${autonomyChangedLine(name, undo.to)}.`}</UndoLine>
      )}
    </div>
  );
}

const GROUP = 'group:';

/** Who gets its questions. A person or a group, never both: picking one clears the other. */
function Escalation({ detail, disabled, isDemo, onChange }: {
  detail: AgentDetail; disabled: boolean; isDemo: boolean; onChange: (rules: AgentRulesUpdate) => void;
}): ReactNode {
  const { team } = useApp();
  const groups = useRead(isDemo ? null : allGroupsRead(false)).data ?? [];
  const rules = rulesDraftOf(detail.rules);
  const suspended = new Set(team.filter(member => member.status === 'suspended').map(member => member.id));
  // Active people, and a suspended one already chosen (marked, since its owners answer instead).
  const people = team.filter(member => member.role !== 'agent' && (!suspended.has(member.id) || member.id === rules.agent_escalate_to))
    .map(member => ({ value: member.id, label: suspended.has(member.id) ? `${member.name} (suspended: its owners answer)` : member.name }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const options = [
    { value: '', label: escalateDefaultLabel(detail.owners, detail.owner_groups ?? [], suspended) },
    ...people.map(person => ({ ...person, ...(groups.length ? { group: 'People' } : {}) })),
    ...groups.map(group => ({ value: GROUP + group.id, label: groupTargetLabel(group.name), group: 'Groups' })),
  ];
  const value = rules.agent_escalate_to_group ? GROUP + rules.agent_escalate_to_group : rules.agent_escalate_to ?? '';
  return (
    <Select label="Who answers its questions" value={value} options={options} searchable={options.length > 8} disabled={disabled}
      onChange={next => onChange(next.startsWith(GROUP)
        ? { agent_escalate_to: null, agent_escalate_to_group: next.slice(GROUP.length) }
        : { agent_escalate_to: next || null, ...(rules.agent_escalate_to_group ? { agent_escalate_to_group: null } : {}) })}
      description="The person or group it asks when nobody is named." />
  );
}
