'use client';

import { Pill } from '@/components/ui/Pill';
import { useMemo, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { scopeGroups, AGENT_SCOPE_BEYOND_ROLE, AGENT_SCOPE_OWNER_ONLY, type ScopeGroup } from '@/lib/agents-ui';
import {
  AGENT_RULE_LABELS, CLOSE_POLICY_OPTIONS, CREATE_POLICY_OPTIONS, ESCALATE_DEFAULT_LABEL, type AgentRulesDraft,
} from '@/lib/agent-rules';
import { groupTargetLabel } from '@/lib/groups';
import { AUTONOMY_FIELD_LABEL, AUTONOMY_WORDS, autonomyChoices, type AutonomyLevel } from '@/lib/autonomy-levels';
import { PermissionGrid } from '@/components/access/PermissionGrid';
import { scopesToGrid } from '@/lib/permission-grid';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { Select } from '@/components/ui/inputs/Select';
import { Toggle } from '@/components/ui/inputs/Toggle';

// A grouped Manage checkbox would grant several separate key permissions.
// "View" also understates logging time and contributing to initiatives.
// Keep those individual powers, plus warnings and suggestions, visible below.
const singleScopes = new Set<string>(scopesToGrid([]).areas.flatMap(area =>
  Object.values(area.cells).flatMap(cell => cell.keys.length === 1 ? cell.keys : []),
).filter(key => key !== 'time.manage_own' && key !== 'initiatives.read'));

export function ScopePicker({
  grantable, groups: given, value, onChange, preset, error, disabled, agentHeld, mayGiveBeyondRole = true, beyondRoleNote = AGENT_SCOPE_BEYOND_ROLE,
}: {
  grantable: readonly string[];
  /** Groups to offer instead of an agent's (a person's own key offers every scope they hold). */
  groups?: ScopeGroup[];
  value: string[];
  onChange: (scopes: string[]) => void;
  /** The template's scopes, marked "Suggested". */
  preset?: readonly string[];
  error?: string;
  disabled?: boolean;
  /** What the agent holds from its role; the others are marked. Left out: nothing is marked. */
  agentHeld?: readonly string[] | null;
  /** Whether the viewer may give an agent a power its role lacks (who manages access: an Owner). */
  mayGiveBeyondRole?: boolean;
  /** What a power beyond the role says when it may be given. */
  beyondRoleNote?: string;
}) {
  const groups = useMemo(() => given ?? scopeGroups(grantable, agentHeld), [given, grantable, agentHeld]);
  const selected = new Set(value);
  const suggested = new Set(preset ?? []);
  const independent = new Map<string, string>();
  const special = groups.flatMap(group => group.scopes).filter(scope => {
    if (!singleScopes.has(scope.key) || scope.beyondRole || scope.sensitive || suggested.has(scope.key)) return true;
    independent.set(scope.key, scope.description);
    return false;
  });
  const toggle = (key: string, on: boolean) => onChange(on ? [...value, key] : value.filter((v) => v !== key));

  return (
    <div className="space-y-2">
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <PermissionGrid value={value} onChange={onChange} readOnly={disabled}
        label="Key permissions" independentScopes={independent} />
      {special.length > 0 && (
        <section className="pt-3">
          <h3 className="text-sm font-semibold text-white">Special powers</h3>
          <ul className="mt-3 divide-y divide-white/[0.05] rounded-xl px-4 ring-1 ring-inset ring-white/[0.06]">
            {special.map((scope) => {
              const locked = !!scope.beyondRole && !mayGiveBeyondRole;
              return (
                <li key={scope.key} className="py-2">
                  <Checkbox
                    checked={selected.has(scope.key)}
                    onChange={(on) => toggle(scope.key, on)}
                    // A locked power can still be taken off if it was on; never put on.
                    disabled={disabled || (locked && !selected.has(scope.key))}
                    label={
                      <span className="flex flex-wrap items-center gap-2">
                        <span className={`text-sm ${locked ? 'text-zinc-400' : 'text-zinc-100'}`}>{scope.label}</span>
                        {suggested.has(scope.key) && <Pill tone="info">Suggested</Pill>}
                        {scope.beyondRole && <Pill tone="neutral">Not by default</Pill>}
                        {scope.sensitive && (
                          <Pill tone="waiting">
                            <AlertTriangle size={10} aria-hidden="true" />Sensitive
                          </Pill>
                        )}
                      </span>
                    }
                    description={scope.beyondRole ? <>{scope.description} <span className="text-zinc-400">{locked ? AGENT_SCOPE_OWNER_ONLY : beyondRoleNote}</span></> : scope.description}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

/** A group's value in the escalation picker, beside people's member ids. */
const GROUP_PREFIX = 'group:';

/**
 * The four rules as plain switches and choices, in the order the Team page
 * asks them. It escalates to a person or a group, never both: picking one
 * clears the other. With `autonomy`, a first row says how much it asks
 * before it acts (the levels the viewer may choose, plus the current one).
 * With `streamReplies`, a switch for showing its chat replies as they are
 * written (the agent's profile; hiring leaves it on).
 */
export function RulesFields({ value, onChange, people, groups = [], disabled, escalateDefaultLabel, escalation: fixedEscalation, taskRules = true, autonomy, autonomyPlaceholder, streamReplies }: {
  value: AgentRulesDraft;
  onChange: (rules: AgentRulesDraft) => void;
  /** Who it may escalate to: people on the team. */
  people: { id: string; name: string }[];
  /** Groups it may escalate to instead (any member answers). */
  groups?: { id: string; name: string }[];
  disabled?: boolean;
  /** The empty choice with who it is today ("Its owners (first: Morgan)"); the plain label without. */
  escalateDefaultLabel?: string;
  /** Shown instead of the picker when who it escalates to is fixed (a personal agent asks its person). */
  escalation?: ReactNode;
  /** False for an agent with no task queue (it works in another system): only who it asks shows. */
  taskRules?: boolean;
  /** How much it asks: the chosen level, the levels this viewer may set, and whether they may change it. */
  autonomy?: { value: AutonomyLevel; /** The level saved now: offered even when this viewer could not choose it. */ saved: AutonomyLevel; maySet: readonly AutonomyLevel[]; onChange: (level: AutonomyLevel) => void; disabled?: boolean; /** On the row's right: Request full autonomy, or that it was asked. */ request?: ReactNode };
  autonomyPlaceholder?: ReactNode;
  /** Stream replies (agent_stream_replies, on by default): its replies in Telegram, Slack and Discord show as they are written. */
  streamReplies?: { value: boolean; onChange: (on: boolean) => void; disabled?: boolean };
}) {
  const escalation = value.agent_escalate_to_group ? `${GROUP_PREFIX}${value.agent_escalate_to_group}` : value.agent_escalate_to ?? '';
  const choose = (v: string) => onChange(v.startsWith(GROUP_PREFIX)
    ? { ...value, agent_escalate_to: null, agent_escalate_to_group: v.slice(GROUP_PREFIX.length) }
    : { ...value, agent_escalate_to: v || null, agent_escalate_to_group: null });
  const options = [
    { value: '', label: escalateDefaultLabel ?? ESCALATE_DEFAULT_LABEL },
    ...people.map((p) => ({ value: p.id, label: p.name, ...(groups.length ? { group: 'People' } : {}) })),
    ...groups.map((g) => ({ value: `${GROUP_PREFIX}${g.id}`, label: groupTargetLabel(g.name), group: 'Groups' })),
  ];
  return (
    <div className="divide-y divide-white/[0.06] rounded-xl bg-white/[0.025] ring-1 ring-inset ring-white/[0.06]">
      {!autonomy && autonomyPlaceholder && <div className="px-4 py-3.5">{autonomyPlaceholder}</div>}
      {autonomy && (
        <div className="flex flex-wrap items-start gap-3 px-4 py-3.5">
          <div className="min-w-0 flex-1 basis-56">
          <Select
            label={AUTONOMY_FIELD_LABEL}
            value={autonomy.value}
            onChange={(level) => autonomy.onChange(level as AutonomyLevel)}
            options={autonomyChoices({ level: autonomy.saved, may_set: [...autonomy.maySet, autonomy.value] })}
            disabled={autonomy.disabled}
            description={AUTONOMY_WORDS[autonomy.value].description}
          />
          </div>
          {autonomy.request && <div className="sm:pt-6">{autonomy.request}</div>}
        </div>
      )}
      {taskRules && (<>
      <div className="px-4 py-3.5">
        <Toggle
          checked={value.agent_self_assign}
          onChange={(on) => onChange({ ...value, agent_self_assign: on })}
          label={AGENT_RULE_LABELS.agent_self_assign}
          description="On: it claims ready work nobody is assigned to. Off: it works only what it is given."
          disabled={disabled}
        />
      </div>
      <div className="px-4 py-3.5">
        <Toggle
          checked={value.agent_close_policy === 'review'}
          onChange={(on) => onChange({ ...value, agent_close_policy: on ? 'review' : 'close' })}
          label="Send finished work to review"
          description={(value.agent_close_policy === 'review' ? CLOSE_POLICY_OPTIONS[1] : CLOSE_POLICY_OPTIONS[0]).detail}
          disabled={disabled}
        />
      </div>
      <div className="px-4 py-3.5">
        <Toggle
          checked={value.agent_create_policy === 'approval'}
          onChange={(on) => onChange({ ...value, agent_create_policy: on ? 'approval' : 'live' })}
          label="New tasks need approval"
          description={(value.agent_create_policy === 'approval' ? CREATE_POLICY_OPTIONS[1] : CREATE_POLICY_OPTIONS[0]).detail}
          disabled={disabled}
        />
      </div>
      </>)}
      {streamReplies && (
        <div className="px-4 py-3.5">
          <Toggle
            checked={streamReplies.value}
            onChange={streamReplies.onChange}
            label="Stream replies"
            description="Show the reply as it is written in Telegram, Slack and Discord."
            disabled={streamReplies.disabled}
          />
        </div>
      )}
      <div className="px-4 py-3.5">
        {fixedEscalation ? (
          <div>
            <p className="text-sm font-medium text-zinc-300">{AGENT_RULE_LABELS.agent_escalate_to}</p>
            <p className="mt-1 text-sm text-zinc-400">{fixedEscalation}</p>
          </div>
        ) : (
          <Select
            label={AGENT_RULE_LABELS.agent_escalate_to}
            value={escalation}
            onChange={choose}
            options={options}
            searchable={options.length > 8}
            disabled={disabled}
            description={groups.length ? 'Who gets its questions when nobody is named: a person, or a group where any member answers.' : 'Who gets its questions when nobody is named.'}
          />
        )}
      </div>
    </div>
  );
}
