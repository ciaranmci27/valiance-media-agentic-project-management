import { hasPermission, isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { canHireCompanyAgent } from '@/lib/ai-home';
import { audienceFromLists, audienceValue, type AudienceEntry } from '@/lib/agent-access-ui';
import { draftChats, draftPowers, hireRequestFrom, type HireDraft } from '@/lib/agents-ui';

export function companyHireAllowed(access: AccessContext | null | undefined, isDemo: boolean) {
  return hasPermission(access, 'agents.manage') && canHireCompanyAgent({
    role: access?.role, agentsOn: isModuleEnabled(access, 'agents'), isDemo,
    hireAgents: hasPermission(access, 'agents.hire'), manageTeam: hasPermission(access, 'team.manage'),
  });
}

/** A delegated hire prepares the agent for an Owner to connect. */
export function hireDefaults(draft: HireDraft, owner: boolean): HireDraft {
  return owner ? draft : { ...draft, createKey: false, runtimeHosted: false, chat: false, scopes: [] };
}

export interface TeamDraft {
  orchestratorId: string | null;
  include: string[] | null;
  exclude: string[];
  alternateInclude?: string[] | null;
}

/** Remember each choice separately so an open audience cannot carry into a restricted template. */
export function switchHireAudience(team: TeamDraft, wasRestricted: boolean, restricted: boolean): TeamDraft {
  if (wasRestricted === restricted) return team;
  return { ...team, include: team.alternateInclude ?? null, alternateInclude: team.include };
}

/** Only the template default can take effect during hire. Keep deferred powers in the local draft. */
export function prepareHire(draft: HireDraft, owner: boolean, team: TeamDraft, defaults: string[], requestId: string) {
  const audience = audienceFromLists(team.include ?? defaults, team.exclude);
  const replace = !sameAudience(audience, audienceFromLists(defaults, []));
  const write = replace || team.orchestratorId ? {
    ...(team.orchestratorId ? { orchestrator_id: team.orchestratorId } : {}),
    ...(replace ? { audience } : {}),
  } : null;
  const connects = owner && draft.createKey && !write;
  // Chat is kept on the agent even when its connection waits, so connecting it later does not turn it off.
  const chat = owner && draftChats(draft);
  const effective = hireDefaults(connects ? { ...draft, scopes: draftPowers(draft) } : draft, connects);
  const { limits, ...request } = hireRequestFrom(effective, requestId);
  return { effective, audience, write, chat, body: { ...request, ...(chat ? { chat } : {}), ...(owner ? { limits } : {}) } };
}

/** Match hireAgent: the hirer is an owner if no person was picked, even with owner groups. */
export function initialAudience(draft: HireDraft, hirer: string | null, managersOnly: boolean) {
  if (!managersOnly) return [];
  const owners = draft.ownerIds.length ? draft.ownerIds : hirer ? [hirer] : [];
  return [...owners.map(id => `member:${id}`), ...draft.ownerGroupIds.map(id => `group:${id}`)];
}

export function hireAudienceError(include: string[], exclude: string[]) {
  // audienceFromLists removes duplicates. Removing the last include means everyone.
  if (include.some(value => exclude.includes(value))) return 'Remove the same person, group or role from one of the two lists.';
  if (include.length + exclude.length > 100) return 'Choose up to 100 people, groups and roles across both lists.';
  return null;
}

function sameAudience(left: AudienceEntry[], right: AudienceEntry[]) {
  const keys = (rows: AudienceEntry[]) => rows.map(row => `${row.effect}:${audienceValue(row)}`).sort();
  return JSON.stringify(keys(left)) === JSON.stringify(keys(right));
}

export function accessMatches(agentId: string, orchestratorId: string | null, audience: AudienceEntry[],
  result: { agent_id: string; orchestrator_id: string | null; audience: AudienceEntry[] }) {
  return result.agent_id === agentId && result.orchestrator_id === orchestratorId && sameAudience(result.audience, audience);
}
