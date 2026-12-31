'use client';

import { COMPANY_AI_SETUP_PATH } from '@/lib/setup/gate';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { aiServerHealth } from '@/lib/ai-server';
import { InboxPowersNote } from '@/components/agent/InboxPowersNote';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Activity, ArrowRight, Bot, ChevronDown, ExternalLink, FileText, Hammer, Inbox, Network, PartyPopper, Plug, Plus, Search, Server, Webhook,
} from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { useApp } from '@/lib/store';
import { createClient } from '@/lib/supabase/client';
import { pmStorage } from '@/lib/supabase/storage';
import { BUCKETS } from '@/lib/supabase/schema';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { apiScopesFor, hasPermission, isModuleEnabled } from '@/lib/access-control';
import { buildConnectInfo } from '@/lib/agent-connect';
import { CHAT_SWITCH_HELP, CHAT_SWITCH_LABEL, withChatPowers } from '@/lib/agent-chat';
import { clientUuid } from '@/lib/client-uuid';
import { invalidateTables, loadRead, useRead, warmRead, type ReadState } from '@/lib/query-cache';
import { useIntent, aiSetupRead, aiServerReadFor, agentContextRead, agentKeyLifetimeRead, agentNewScopesRead, agentRolesRead, agentTemplatesRead, allGroupsRead, assistantSettingsReadFor } from '@/lib/reads';
import {
  applyTemplate, emptyHireDraft, firstInvalidHireStep, hireLimitsRequest, hireRefusal, hireTemplates, keyExpiryLine, limitsLine, listOf, normalizeRole,
  ownerPickerValue, projectFromLink, roleLabel, roleSuggestions, freeAgentName, sameNameMember, scopeLabel, scopesBeyondRole, draftChats, draftPowers, setDraftChat, setDraftPowers, setDraftProjects,
  settingsSummary, showMoreLabel, splitOwnerPicker, validateHireStep, windowOf, worksOutsideProjects, HIRE_OWNERS_MAX,
  type HireDraft, type HireRefusal, type HireStep,
} from '@/lib/agents-ui';
import {
  COMPANY_HIRE_STEPS, orchestratorSuggestion, pickIncludes,
} from '@/lib/agent-access-ui';
import { agentTreeRead } from '@/lib/agent-access-reads';
import type { GrantLimits } from '@/lib/permission-grid';
import { PermissionGrid } from '@/components/access/PermissionGrid';
import { Select } from '@/components/ui/inputs/Select';
import { groupTargetLabel } from '@/lib/groups';
import { newKeyFrom, workspaceApi, type AgentTemplateView, type HireResponse, type NewKey, type ProjectAgentAssignment } from '@/lib/agent-workspace';
import { webhookUrlError } from '@/lib/webhooks/endpoint-input';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { AvatarUpload } from '@/components/ui/AvatarUpload';
import { ChoiceCard, ChoiceGroup, FlowShell, StepFooter, StepPanel, Stepper } from '@/components/ui/Stepper';
import { HIRE_HREF, aiHomeHref } from '@/lib/ai-home';
import { Bone, Skeleton, SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { accessMatches, hireAudienceError, hireDefaults, initialAudience, prepareHire, switchHireAudience, type TeamDraft } from './hire-access';
import type { AgentAccessView } from '@/lib/api/agent-hierarchy';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { InstructionsField, SettingsForm } from '@/components/agent/SettingsForm';
import { RulesFields } from '@/components/agent/PowersFields';
import { ConnectSnippets, CopyButton, downloadText, SecretOnce } from '@/components/agent/ConnectPanel';
import { toast } from '@/components/ui/Toast';
import { AiSetupFlow } from './AiSetupFlow';

/** How a hire is set up: with AI (your AI tool does it), or step by step. */
export type HireMode = 'ai' | 'manual';

/** How to lay out an agent team, for anyone unsure which to pick. */
export const STRUCTURE_DOC_HREF = 'https://github.com/ciaranmci27/valiance-media-agentic-project-management/blob/main/docs/agents/structure-your-team.md';

/**
 * Hire: always a company agent (a person's own assistant is set up from Your
 * assistant and Setup, never here; an old ?kind=personal link goes to Your
 * assistant, see personalHireRedirect). A full page in nine steps, starting
 * at the template, where "Set it up with AI" is the other way in: template (or blank; the Orchestrator template first), identity,
 * who it works for (its orchestrator), who can use it, projects with each
 * project's settings form and instructions, what it may do (the permission
 * grid, rules as switches), review (everything together
 * before the one step that cannot be undone), connect (the key once, the
 * snippets carrying it while it shows, an optional webhook, AGENTS.md),
 * then the hiring confirmation. Works for and who can use it are saved right
 * after the hire (PUT /api/workspace/agents/{id}/access). Each step checks itself before Next with the server's own rules,
 * and a refusal returns to the step that can fix it. The agent is created
 * from Review. Delegated hirers prepare it for an Owner to connect.
 * In the demo every step works and the hire is pretend.
 */

const TEMPLATE_ICONS: Record<string, typeof Bot> = {
  orchestrator: Network,
  builder: Hammer,
  'data-health-watcher': Activity,
  'inbox-triage': Inbox,
  'weekly-reporter': FileText,
  'external-agent': Plug,
};

/** No switch where it would lead to silence: only the AI server is known to answer before an agent is connected. */
const CHAT_LATER = 'Off for now: nothing answers for it until it is connected. Its page says when you can turn chat on.';

const PROJECTS_PAGE = 10;
const AGENTS_HREF = aiHomeHref('agents');
const WEBHOOKS_HREF = '/settings/developers#webhooks';
type CompanyStep = (typeof COMPANY_HIRE_STEPS)[number]['key'];
const STEP_INDEX = Object.fromEntries(COMPANY_HIRE_STEPS.map((s, i) => [s.key, i])) as Record<CompanyStep, number>;
const BEFORE_HIRE = STEP_INDEX.connect;
const STEPS_WITHOUT_CONNECTION = COMPANY_HIRE_STEPS.filter(step => step.key !== 'connect');

const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

// Reloading after creation must never start a new hire in place of a retry.
// Keep only the profile link, never the one-time key or audience selections.
function rememberHire(agentId: string) {
  const url = new URL(window.location.href);
  url.searchParams.set('created', agentId);
  try { window.history.replaceState(null, '', url); }
  catch { /* Browser history can be unavailable. Keep confirming access in this session. */ }
}

export function HireFlow() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { team, projects, visibleProjects, updateTeamMember, loading: storeLoading } = useApp();
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const grantable = useMemo(() => apiScopesFor(access), [access]);
  const isOwner = access?.role === 'owner' && hasPermission(access, 'team.manage');
  const mayGrantProjects = isOwner || hasPermission(access, 'project_members.manage');
  const mayAddWebhook = hasPermission(access, 'webhooks.manage');

  // Step by step unless set up with AI (?mode=ai keeps that choice).
  const [mode, setMode] = useState<HireMode>(isOwner && searchParams.get('mode') === 'ai' ? 'ai' : 'manual');
  const [reached, setReached] = useState(0);
  const created = searchParams.get('created');
  const manual = mode === 'manual';
  const templates = useRead(manual ? agentTemplatesRead(isDemoMode) : null);
  const tree = useRead(manual ? agentTreeRead(isDemoMode) : null);
  const roles = useRead(manual ? agentRolesRead(isDemoMode) : null);
  const groups = useRead(manual ? allGroupsRead(isDemoMode) : null).data ?? [];
  // Start later steps once the person moves past Template. Keep them ready on Back.
  const preparingAccess = manual && isOwner && reached >= STEP_INDEX.identity;
  const agentScopes = useRead(preparingAccess ? agentNewScopesRead(isDemoMode) : null);
  const lifetime = useRead(preparingAccess && !isDemoMode ? agentKeyLifetimeRead : null);
  const aiServer = useRead(preparingAccess ? aiServerReadFor(isDemoMode) : null);
  const intent = useIntent();
  const aiIntent = !isOwner || isDemoMode ? {} : intent(() => { void warmRead(aiSetupRead); });
  const [teamDraft, setTeamDraft] = useState<TeamDraft>({ orchestratorId: null, include: null, exclude: [] });
  const pickMode = (next: HireMode) => {
    setMode(next);
    const params = new URLSearchParams(searchParams.toString());
    if (next === 'ai') params.set('mode', next); else params.delete('mode');
    params.delete('kind');
    router.replace(`/ai/agents/new?${params.toString()}`, { scroll: false });
    window.scrollTo({ top: 0 });
  };

  const [draft, setDraft] = useState<HireDraft>(() => {
    const base = hireDefaults(emptyHireDraft(teamMemberId || null), isOwner);
    const fromProject = searchParams.get('project');
    return mayGrantProjects && fromProject ? { ...base, projectIds: [fromProject], projects: { [fromProject]: { settings: {}, instructions: '' } } } : base;
  });
  const serialized = useMemo(() => JSON.stringify(draft), [draft]);
  const pristine = useRef(serialized);
  const [linkDropped, setLinkDropped] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [incomplete, setIncomplete] = useState<HireRefusal['incomplete']>(null);
  const [hired, setHired] = useState<HireResponse | null>(null);
  const [secret, setSecret] = useState<NewKey | null>(null);
  const [secretSaved, setSecretSaved] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [briefBusy, setBriefBusy] = useState(false);
  // The chosen picture, cropped: shown from a local link until the agent exists, then uploaded.
  const [picture, setPicture] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.url); }, [picture]);

  const step = COMPANY_HIRE_STEPS[stepIndex].key as CompanyStep;
  const template = (templates.data ?? []).find((t) => t.key === draft.templateKey) ?? null;
  const people = useMemo(() => team.filter((m) => m.role !== 'agent' && m.status !== 'suspended').sort((a, b) => a.name.localeCompare(b.name)), [team]);
  const openProjects = useMemo(() => visibleProjects.filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name)), [visibleProjects]);
  const done = hired !== null;
  const managersOnly = template?.audience === 'managers';
  const [requestId] = useState(clientUuid);
  const defaults = initialAudience(draft, teamMemberId ?? access?.member_id ?? null, managersOnly);
  const include = teamDraft.include ?? defaults;
  const plan = prepareHire(draft, isOwner, teamDraft, defaults, requestId);
  // With no key or host, the result after Review is already the last screen.
  // All editable steps keep the same indices for Back and Change.
  const progressSteps = (hired ? hired.key || hired.runtime_hosted : plan.effective.createKey)
    ? COMPANY_HIRE_STEPS : STEPS_WITHOUT_CONNECTION;
  const audienceError = hireAudienceError(include, teamDraft.exclude);
  const awaitingAccess = done && step === 'review';
  const [pendingAccess, setPendingAccess] = useState<{
    agentId: string; orchestratorId: string | null; audience: typeof plan.audience; reviewed: string;
  } | null>(null);
  const [checkedAccess, setCheckedAccess] = useState<AgentAccessView | null>(null);
  // A key alone does not mean the server is running. Use the checks shown in Setup.
  const checkingServer = aiServer.loading || aiServer.revalidating;
  const serverFailed = aiServer.failed || aiServer.refreshFailed;
  const serverStatus = checkingServer || serverFailed || !aiServer.data ? null : !aiServer.data.keys.length ? 'missing' : aiServerHealth(aiServer.data).status;
  const serverMessage = serverStatus === 'connected' ? 'Your AI server is connected'
    : serverStatus === 'missing' ? 'Set up your AI server in AI Agents > Setup first, or right after'
    : serverStatus ? 'Check the server in AI Agents > Setup before assigning work' : null;
  const serverErrorNotice = !checkingServer && serverFailed && (
    <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 text-sm text-zinc-300">
      Could not check your AI server. <Button variant="secondary" size="sm" onClick={aiServer.reload}>Try again</Button>
    </div>
  );

  // A ?project= link to an archived, trashed or unknown project is dropped once projects load, and the Projects step says so.
  const fromProject = searchParams.get('project');
  useEffect(() => {
    if (storeLoading || !fromProject) return;
    const { dropped } = projectFromLink(fromProject, openProjects.map((p) => p.id));
    if (!dropped) return;
    setDraft((d) => setDraftProjects(d, d.projectIds.filter((id) => id !== fromProject), template?.settings ?? []));
    setLinkDropped(true);
    pristine.current = JSON.stringify({ ...JSON.parse(pristine.current), projectIds: [], projects: {} });
    // Once, when projects arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeLoading, fromProject]);

  // Leaving loses a draft before the hire, and a key shown once while it is on screen.
  const keyAtRisk = done && !!secret && !secretSaved;
  const draftAtRisk = !done && (serialized !== pristine.current || !!teamDraft.orchestratorId || teamDraft.include !== null
    || teamDraft.alternateInclude != null || !!teamDraft.exclude.length);
  const atRisk = mode === 'manual' && (keyAtRisk || draftAtRisk || awaitingAccess);
  useEffect(() => {
    if (!atRisk) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [atRisk]);

  // One hire per attempt: a second click in the same tick finds the first under way and does nothing,
  // and the server makes one agent per request id however many calls arrive.
  const hiring = useRef(false);

  if (!hired && created && /^[a-f0-9-]{36}$/i.test(created)) {
    return <EmptyState framed icon={<Network />} title="Check the existing agent"
      description="Review who can use it before connecting it. If you lost a key, ask an Owner to revoke and replace it."
      action={<Button href={`/ai/agents/${created}?tab=people`}>Open agent access</Button>} />;
  }

  if (mode === 'ai') {
    const linked = fromProject ? openProjects.find((p) => p.id === fromProject)?.name ?? null : null;
    return <AiSetupFlow exitHref={AGENTS_HREF} onManual={() => pickMode('manual')} projectName={linked} />;
  }

  const go = (index: number) => {
    // A long draft can outlive the heartbeat loaded at Identity. Recheck
    // only when showing hosting, and never treat a failed refresh as proof.
    if (preparingAccess && aiServer.data && plan.effective.createKey &&
        (index === STEP_INDEX.review || (index === STEP_INDEX.connect && plan.effective.runtimeHosted))) {
      void warmRead(aiServerReadFor(isDemoMode));
    }
    setErrors({});
    setServerError(null);
    setStepIndex(index);
    setReached((r) => Math.max(r, index));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const next = async () => {
    const found = validateHireStep(step as HireStep, plan.effective, template, grantable);
    setErrors(found);
    if (Object.keys(found).length) return;
    if (step === 'review') return hire();
    go(stepIndex + 1);
  };

  const memberName = (id: string) => team.find((m) => m.id === id)?.name;
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name;

  const hire = async () => {
    if (hiring.current || busy || hired || incomplete) return;
    if (audienceError) { go(STEP_INDEX.audience); return; }
    if (teamDraft.orchestratorId && !tree.data?.agents.some(agent => agent.id === teamDraft.orchestratorId)) {
      go(STEP_INDEX.team);
      setServerError('Choose an available orchestrator or remove it to continue.');
      return;
    }
    if (draft.templateKey && !template) {
      go(STEP_INDEX.template);
      setErrors({ template: 'Choose an available template to continue.' });
      return;
    }
    // Every earlier step must still pass (a template change can unsettle the projects step).
    const bad = firstInvalidHireStep(plan.effective, template, grantable, 'review');
    if (bad) {
      go(STEP_INDEX[bad as CompanyStep]);
      setErrors(validateHireStep(bad, plan.effective, template, grantable));
      return;
    }
    hiring.current = true;
    setBusy(true);
    setServerError(null);
    setIncomplete(null);
    try {
      const result = isDemoMode ? demoHire(plan.effective) : await workspaceApi<HireResponse>('/api/workspace/agents', { method: 'POST', body: plan.body });
      if (!isDemoMode) invalidateTables(['team_members', 'project_agents', 'agent_owners', 'team_member_permissions']);
      setHired(result);
      if (!isDemoMode) rememberHire(result.agent.id);
      if (picture && !isDemoMode) void uploadPicture(result.agent.id, picture.blob);
      // The agent exists now; a key without its secret is reported, never shown as an empty box.
      try {
        setSecret(result.key ? newKeyFrom(result.key) : null);
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'The key secret did not arrive');
      }
      if (!isDemoMode && (plan.write || managersOnly)) {
        const pending = { agentId: result.agent.id, orchestratorId: teamDraft.orchestratorId, audience: plan.audience,
          reviewed: `Works for ${orchestratorName ?? 'no one'}. Who can use it: ${audienceWordsText}.` };
        setPendingAccess(pending);
        await confirmAccess(pending, plan.write);
      } else {
        go(STEP_INDEX.connect);
      }
    } catch (error) {
      const details = (error as { details?: { reason?: string; agent_id?: string } })?.details;
      if (details?.reason === 'already_hired' && details.agent_id) {
        rememberHire(details.agent_id);
        return;
      }
      const refusal = hireRefusal(
        { message: error instanceof Error ? error.message : 'Could not create the agent', details },
        { member: memberName, project: projectName },
      );
      // The refusal is shown on the step that can fix it.
      if (refusal.step) go(STEP_INDEX[refusal.step as CompanyStep]);
      setErrors(refusal.fields);
      setServerError(refusal.message);
      setIncomplete(refusal.incomplete);
    } finally {
      hiring.current = false;
      setBusy(false);
    }
  };

  // Only the initial submit may write. A retry checks for a lost response or a
  // manual correction in Settings without replaying over another person's change.
  const confirmAccess = async (pending: NonNullable<typeof pendingAccess>, write: typeof plan.write = null) => {
    const { agentId, orchestratorId, audience } = pending;
    setCheckedAccess(null);
    setBusy(true);
    setServerError(null);
    try {
      const saved = await workspaceApi<AgentAccessView>(`/api/workspace/agents/${encodeURIComponent(agentId)}/access`,
        write ? { method: 'PUT', body: write } : undefined);
      setCheckedAccess(saved.agent_id === agentId ? saved : null);
      if (!accessMatches(agentId, orchestratorId, audience, saved)) {
        throw new Error('The saved access differs from your review.');
      }
      setPendingAccess(null);
      go(STEP_INDEX.connect);
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Could not confirm access.');
    } finally {
      invalidateTables(['team_members', 'agent_audience']);
      setBusy(false);
    }
  };

  // The agent's member row takes the picture the way a member's own does
  // (same bucket, fixed path, same update); a failed upload leaves the hire standing.
  const uploadPicture = async (memberId: string, blob: Blob) => {
    try {
      const supabase = createClient();
      const path = `team/${memberId}.jpg`;
      const { error } = await pmStorage(supabase).from(BUCKETS.avatars).upload(path, blob, { upsert: true, contentType: 'image/jpeg' });
      if (error) throw error;
      const { data: { publicUrl } } = pmStorage(supabase).from(BUCKETS.avatars).getPublicUrl(path);
      if (!(await updateTeamMember(memberId, { avatar: `${publicUrl}?t=${Date.now()}` }))) throw new Error('avatar not saved');
    } catch {
      toast('error', "Agent created. The picture didn't upload. Add it from the agent's profile.");
    }
  };

  const downloadBrief = async () => {
    if (!hired) return;
    if (isDemoMode) {
      toast('info', 'AGENTS.md is made from a real agent. It is not in the demo.');
      return;
    }
    setBriefBusy(true);
    try {
      downloadText('AGENTS.md', await loadRead(agentContextRead(hired.agent.id), { force: true }));
    } catch {
      toast('error', 'Could not prepare AGENTS.md');
    } finally {
      setBriefBusy(false);
    }
  };

  const pickTemplate = (t: AgentTemplateView | null) => {
    // Picking the template already chosen changes nothing; any other rebuilds the draft from it.
    if ((t?.key ?? '') === draft.templateKey) return;
    setDraft(hireDefaults(applyTemplate(draft, template, t, grantable), isOwner));
    setTeamDraft(current => switchHireAudience(current, managersOnly, t?.audience === 'managers'));
    setErrors({});
  };

  const leave = () => router.push(AGENTS_HREF);
  const requestExit = () => { if (busy) return; if (atRisk) setConfirmLeave(true); else leave(); };

  const name = draft.name.trim() || 'your agent';
  const outside = worksOutsideProjects(template);
  const draftLimits = isOwner ? limitsLine(hireLimitsRequest(draft.limits)) : null;
  const setLimit = (key: 'budget_usd' | 'write_rate_per_minute' | 'send_rate_per_minute', value: number | '') =>
    setDraft({ ...draft, limits: { ...draft.limits, [key]: value } });
  const firstOwner = draft.ownerIds[0] ? memberName(draft.ownerIds[0]) : null;
  const escalateLabel = `Its owners (first: ${draft.ownerIds[0] === teamMemberId || !firstOwner ? 'you' : firstOwner})`;
  // The grid and the chat switch show one draft: chat's powers are ticked while it is on.
  const powers = draftPowers(draft);
  // Chat has its own line in the review, so what it needs is not warned about again.
  const beyondRole = scopesBeyondRole(draftChats(draft) ? withChatPowers(plan.effective.scopes, false) : plan.effective.scopes, agentScopes.data);
  const duplicate = sameNameMember(draft.name, team);
  const namePlaceholder = freeAgentName(team);
  const expiry = keyExpiryLine(secret?.expires_at, secret?.expires_at === undefined ? lifetime.data?.agent_key_lifetime_days : null);

  // What it may do: the one permission grid. An Owner may give what the agent role lacks; nobody gives what they lack themselves.
  const gridLimits: GrantLimits = {
    channel: 'api', holderIsAgent: true, holderName: draft.name.trim() || 'This agent',
    holderHolds: access?.role === 'owner' ? null : agentScopes.data ?? null,
    editorHolds: isDemoMode ? null : grantable,
  };
  const scopePicker = (
    agentScopes.loading && !agentScopes.data
      ? <SkeletonRows label="Loading powers" leading="check" detail={false} rows={6} />
      : (
        <div className="space-y-2">
          {errors.scopes && <p role="alert" className="text-xs text-input-error">{errors.scopes}</p>}
          <PermissionGrid
            value={powers}
            onChange={(scopes) => setDraft(setDraftPowers(draft, scopes))}
            limits={gridLimits}
            label={`What ${name} may do`}
            isAreaVisible={(area) => area.module === 'core' || isDemoMode || isModuleEnabled(access, area.module)}
          />
        </div>
      )
  );
  const companyAgents = (tree.data?.agents ?? []).map((a) => ({ orchestrator_id: a.orchestrator_id, report_count: a.report_ids.length }));
  const suggestion = orchestratorSuggestion(companyAgents, draft.templateKey);
  const orchestratorOptions = [
    { value: '', label: 'No one: it is at the top' },
    ...(tree.data?.agents ?? []).map((a) => ({ value: a.id, label: a.name })),
  ];
  const orchestratorName = teamDraft.orchestratorId ? orchestratorOptions.find((o) => o.value === teamDraft.orchestratorId)?.label ?? null : null;
  const savedAccess = checkedAccess?.audience_summary && (
    <p className="text-sm text-zinc-300">
      <strong>Saved</strong> · Works for {checkedAccess.orchestrator?.name ?? 'no one'}. Who can use it: {checkedAccess.audience_summary.words}.
      {checkedAccess.inherited_words && ` ${checkedAccess.inherited_words}`}
    </p>
  );
  const audienceSubjects = [
    { value: 'role:owner', label: 'Owners' }, { value: 'role:admin', label: 'Admins' }, { value: 'role:member', label: 'Members' }, { value: 'role:guest', label: 'Guests' },
    ...groups.map((g) => ({ value: `group:${g.id}`, label: groupTargetLabel(g.name) })),
    ...people.map((p) => ({ value: `member:${p.id}`, label: p.name })),
  ];
  const subjectNames = (values: string[]) => values.map(value => audienceSubjects.find(o => o.value === value)?.label ?? 'Someone').join(', ');
  const audienceWordsText = teamDraft.include === null && !teamDraft.exclude.length && managersOnly
    ? 'Its owners only'
    : [include.length ? subjectNames(include) : 'Everyone', teamDraft.exclude.length ? `except ${subjectNames(teamDraft.exclude)}` : null].filter(Boolean).join(', ');

  return (
    <FlowShell
      title="New agent"
      subtitle={isDemoMode ? 'Try creating a company agent without saving changes.' : 'Set up a company agent for your team.'}
      exitHref={AGENTS_HREF}
      exitLabel={done ? 'Close' : 'Cancel'}
      onExit={requestExit}
      stepper={<Stepper steps={progressSteps} current={stepIndex} reached={done ? stepIndex : Math.min(reached, BEFORE_HIRE - 1)} onJump={done || busy || incomplete ? undefined : go} label="Agent setup steps" />}
      aside={stepIndex < STEP_INDEX.review ? (
        <div className="hidden space-y-4 lg:block">
          <HirePreview draft={plan.effective} template={template} pictureUrl={picture?.url ?? null} outside={outside} />
          {isOwner && <button
            type="button"
            {...aiIntent}
            onClick={() => pickMode('ai')}
            className="group flex w-full items-center gap-3 rounded-2xl bg-white/[0.02] p-4 text-left ring-1 ring-inset ring-white/[0.06] transition-colors hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <ICONS.ai size={16} className="flex-shrink-0 text-brand-300" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-white">Rather have AI do it?</span>
              <span className="block text-xs text-zinc-400">Describe the agent you want your AI tool to create.</span>
            </span>
            <ArrowRight size={15} className="flex-shrink-0 text-zinc-500 group-hover:text-zinc-300" aria-hidden="true" />
          </button>}
        </div>
      ) : undefined}
    >
      {step === 'template' && (
        <StepPanel key="template" stepKey="template" title="What will this agent do?" description="Start with a template or a blank agent. You can edit the defaults before you create it.">
          {suggestion && (
            <div role="status" className="mb-4 flex flex-col gap-3 rounded-xl bg-white/[0.04] px-4 py-3 sm:flex-row sm:items-center">
              <p className="min-w-0 flex-1 text-sm text-zinc-300">
                {suggestion}{' '}
                <a href={STRUCTURE_DOC_HREF} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-300 underline-offset-2 hover:underline">Why</a>
              </p>
              {(templates.data ?? []).some((t) => t.key === 'orchestrator') && (
                <Button size="sm" variant="secondary" onClick={() => pickTemplate((templates.data ?? []).find((t) => t.key === 'orchestrator') ?? null)}>Use Orchestrator</Button>
              )}
            </div>
          )}
          <TemplateStep templates={templates} selected={draft.templateKey} onPick={pickTemplate} error={errors.template} />
          <p className="mt-4 text-xs text-zinc-400">
            Not sure how to lay out your agents?{' '}
            <a href={STRUCTURE_DOC_HREF} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-300 underline-offset-2 hover:underline">How to structure your agent team</a>
          </p>
          <StepFooter
            onNext={next}
            extra={isOwner && <Button {...aiIntent} variant="ghost" icon={<ICONS.ai size={14} aria-hidden="true" />} onClick={() => pickMode('ai')}>Set it up with AI</Button>}
          />
        </StepPanel>
      )}

      {step === 'identity' && (
        <StepPanel key="identity" stepKey="identity" title="Who is it?" description="How it appears on tasks, in comments and in My Tasks.">
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <TextInput label="Name *" value={draft.name} onChange={(v) => setDraft({ ...draft, name: v })} placeholder={namePlaceholder} error={errors.name} autoFocus maxLength={80} />
                {duplicate && !errors.name && (
                  <p role="status" className="mt-1.5 text-xs text-amber-300">{duplicate.role === 'agent' ? 'An agent' : 'Someone'} on the team is already called {duplicate.name}. You can keep this name, but a different one makes mentions clearer.</p>
                )}
              </div>
              <TextInput label="Title" value={draft.title} onChange={(v) => setDraft({ ...draft, title: v })} placeholder="Builder" error={errors.title} maxLength={80} />
            </div>
            <RoleField value={draft.role} onChange={(role) => setDraft({ ...draft, role })} inUse={roles.data ?? []} templateRole={template?.role ?? null} error={errors.role} />
            <div>
              <MultiSelect
                label="Owners"
                description={groups.length
                  ? `People or groups, up to ${HIRE_OWNERS_MAX} each. They get its questions and approvals, and can change it; in a group, any member can.`
                  : `Up to ${HIRE_OWNERS_MAX}. They get its questions and approvals, and can change it.`}
                value={ownerPickerValue(draft.ownerIds, draft.ownerGroupIds)}
                onChange={(values) => {
                  const { ownerIds, groupIds } = splitOwnerPicker(values);
                  setDraft({ ...draft, ownerIds, ownerGroupIds: groupIds });
                }}
                options={[
                  ...people.map((p) => ({ value: p.id, label: p.id === teamMemberId ? `${p.name} (you)` : p.name })),
                  ...groups.map((g) => ({ value: ownerPickerValue([], [g.id])[0], label: groupTargetLabel(g.name) })),
                ]}
                searchable
                placeholder="You (only you can manage it)"
                error={errors.owners}
              />
              {draft.ownerIds.length === 0 && draft.ownerGroupIds.length > 0 && (
                <p className="mt-1.5 text-xs text-zinc-500">With no person picked, you are an owner too.</p>
              )}
            </div>
            <div className="flex items-center gap-4">
              <AvatarUpload
                name={draft.name.trim() || 'New agent'}
                currentSrc={picture?.url}
                size="md"
                onCropped={(blob) => setPicture({ blob, url: URL.createObjectURL(blob) })}
                onRemove={picture ? () => setPicture(null) : undefined}
              />
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-200">Picture</p>
                <p className="mt-0.5 text-xs text-zinc-500">Optional. Its initials show otherwise.</p>
              </div>
            </div>
            <Textarea
              label="Personality and purpose"
              value={draft.description}
              onChange={(v) => setDraft({ ...draft, description: v })}
              rows={4}
              maxLength={2000}
              placeholder="What it is for, how it should sound, what it should never do."
              error={errors.description}
            />
          </div>
          <StepFooter onBack={() => go(stepIndex - 1)} onNext={next} error={serverError} />
        </StepPanel>
      )}

      {step === 'team' && (
        <StepPanel key="team" stepKey="team" title="Who does it work for?" description="Its orchestrator hands it work and settles its questions first. Optional: an agent at the top works for no one.">
          {tree.loading ? (
            <Skeleton label="Loading orchestrators" className="space-y-2"><Bone className="h-4 w-28" /><Bone className="h-10 w-full rounded-lg" /></Skeleton>
          ) : tree.failed ? <EmptyState compact variant="error" title="Could not load orchestrators" onRetry={tree.reload} /> : (
            <div className="space-y-3">
              <Select
                label="Orchestrator"
                value={teamDraft.orchestratorId ?? ''}
                onChange={(value) => setTeamDraft({ ...teamDraft, orchestratorId: value || null })}
                options={orchestratorOptions}
                searchable={orchestratorOptions.length > 8}
                placeholder="No one: it is at the top"
              />
              <p className="text-xs text-zinc-400">
                {orchestratorName
                  ? `No skipping levels: work reaches ${name} through ${orchestratorName}, and ${name} hands work only to agents directly under it.`
                  : (tree.data?.agents.length ?? 0) === 0 ? 'It is your first company agent, so it starts at the top.' : `${name} starts at the top. You can put it under an orchestrator any time on its Connections tab.`}
              </p>
            </div>
          )}
          <StepFooter onBack={() => go(stepIndex - 1)} onNext={next} nextDisabled={!tree.data || (!!teamDraft.orchestratorId && !orchestratorName)} error={serverError} />
        </StepPanel>
      )}

      {step === 'audience' && (
        <StepPanel key="audience" stepKey="audience" title="Who can use it?" description="Choose who may hand it work or talk to it.">
          <div className="space-y-4">
            {managersOnly && teamDraft.include === null && (
              <p className="rounded-xl bg-white/[0.04] px-4 py-3 text-sm text-zinc-300">{template.label} works with code or money, so it starts with its owners only. Pick others here to widen it.</p>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <MultiSelect
                label="Who can use it"
                value={include.length ? include : ['everyone']}
                onChange={(next) => setTeamDraft({ ...teamDraft, include: !next.length ? null : pickIncludes(include, next) })}
                options={[{ value: 'everyone', label: 'Everyone' }, ...audienceSubjects]}
                searchable
                placeholder="Everyone"
              />
              <MultiSelect
                label="Except"
                value={teamDraft.exclude}
                onChange={(exclude) => setTeamDraft({ ...teamDraft, exclude })}
                options={audienceSubjects}
                searchable
                placeholder="Nobody"
              />
            </div>
            {orchestratorName && <p className="text-xs text-zinc-400">Only people who can use {orchestratorName} can use it too.</p>}
            {isOwner && <div className="rounded-xl bg-white/[0.04] px-4 py-3">
              {draft.createKey && draft.runtimeHosted
                ? <Toggle size="sm" checked={draft.chat} onChange={(chat) => setDraft(setDraftChat(draft, chat))} label={CHAT_SWITCH_LABEL} description={CHAT_SWITCH_HELP} />
                : <p className="text-sm text-zinc-300">{CHAT_LATER}</p>}
            </div>}
          </div>
          <StepFooter onBack={() => go(stepIndex - 1)} onNext={next} nextDisabled={!!audienceError} error={audienceError ?? serverError} />
        </StepPanel>
      )}

      {step === 'projects' && (
        <StepPanel key="projects" stepKey="projects" title="Where does it work?" description={mayGrantProjects ? "Pick its projects. Each gets its own settings and instructions." : undefined}>
          {mayGrantProjects && linkDropped && (
            <p className="mb-4 rounded-xl bg-amber-500/[0.10] px-4 py-3 text-sm text-amber-300">The project in the link is archived, in Trash or gone, so it was left off. Pick another below.</p>
          )}
          {mayGrantProjects
            ? <ProjectsStep draft={draft} setDraft={setDraft} template={template} projects={openProjects} errors={errors} outside={outside} />
            : <EmptyState compact icon={<Network />} title="No projects assigned" description="An Owner or someone who manages project members can assign projects later." />}
          <StepFooter onBack={() => go(stepIndex - 1)} onNext={next} nextLabel={draft.projectIds.length ? 'Next' : 'Skip for now'} error={serverError} />
        </StepPanel>
      )}

      {step === 'powers' && (
        <StepPanel key="powers" stepKey="powers" title="What may it do?" description={!isOwner ? 'Choose how the agent works with people. An Owner can set limits and connect it later.'
          : plan.write ? 'The agent will start disconnected. Check who can use it in Connections before choosing its powers.'
          : 'Choose the powers on its key and how it works with people.'}>
          <div className="space-y-8">
            {isOwner && !plan.write && <section aria-labelledby="powers-key">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 id="powers-key" className="text-sm font-semibold text-white">Its access</h3>
                <Toggle checked={draft.createKey} onChange={(createKey) => setDraft({ ...draft, createKey })} label="Give it access now (a key)" size="sm" />
              </div>
              <p className="mt-1 text-xs text-zinc-500">
                {draft.createKey ? `${powers.length} ${powers.length === 1 ? 'power' : 'powers'} on. ${draft.runtimeHosted ? 'Your AI server gets the key, unless you choose to connect it yourself on the last step.' : 'You’ll see the key once, after you create the agent.'}` : 'No key or hosting. Connect it later from Access on its profile.'}
              </p>
              {draft.createKey && <div className="mt-3">{scopePicker}</div>}
              {draft.createKey && <InboxPowersNote scopes={powers} className="mt-3" />}
            </section>}
            {isOwner && <section aria-labelledby="powers-limits">
              <h3 id="powers-limits" className="text-sm font-semibold text-white">Its limits</h3>
              <p className="mt-1 mb-3 text-xs text-zinc-500">
                Safe limits to start with. Clear one for no limit, or change them any time on its profile. Spend is what its host reports, so set a limit with your AI provider too.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberInput label="Budget a month" description="Its writes stop once it is spent." value={draft.limits.budget_usd} onChange={(v) => setLimit('budget_usd', v)} min={0.01} step={5} precision={2} prefix="$" placeholder="No budget" />
                <NumberInput label="Writes a minute" description="Across all its keys." value={draft.limits.write_rate_per_minute} onChange={(v) => setLimit('write_rate_per_minute', v)} min={1} max={10000} step={1} placeholder="No limit" />
                <NumberInput label="Messages a minute" description="Chat, notifications, questions and approvals." value={draft.limits.send_rate_per_minute} onChange={(v) => setLimit('send_rate_per_minute', v)} min={1} max={10000} step={1} placeholder="No limit" />
                {plan.effective.createKey && (
                  <NumberInput label="Key lasts (days)" description="Replace it before then to keep it working." value={draft.keyDays} onChange={(keyDays) => setDraft({ ...draft, keyDays })} min={1} max={3650} step={1} placeholder="Until revoked" />
                )}
              </div>
            </section>}
            <section aria-labelledby="powers-rules">
              <h3 id="powers-rules" className="text-sm font-semibold text-white">Its rules</h3>
              <p className="mt-1 mb-3 text-xs text-zinc-500">
                {outside ? 'It has no task queue here, so only who answers its questions applies.' : 'How it works alongside people. Change them any time on its profile.'}
              </p>
              <RulesFields
                value={draft.rules}
                onChange={(rules) => setDraft({ ...draft, rules })}
                people={people}
                groups={groups}
                escalateDefaultLabel={escalateLabel}
                taskRules={!outside}
              />
            </section>
          </div>
          <StepFooter onBack={() => go(stepIndex - 1)} onNext={next} nextLabel="Review" error={serverError} />
        </StepPanel>
      )}

      {awaitingAccess && pendingAccess && (
        <StepPanel key="access-check" stepKey="review" title="Confirm access" description={`${name} already exists. Until access is confirmed, more people may be able to use it than you chose.`}>
          {busy ? (
            <SkeletonRows label="Confirming access" rows={2} leading="check" />
          ) : (
            <>
              <EmptyState compact variant="error" title="Could not confirm access" description={serverError}
                onRetry={() => void confirmAccess(pendingAccess)} />
              <div className="space-y-3 text-center">
                <p className="text-sm text-zinc-300"><strong>Reviewed</strong> · {pendingAccess.reviewed}</p>
                {savedAccess}
                <p className="text-sm text-zinc-400">Correct any differences on its page, then try again here. This only checks what’s saved.</p>
                <Button href={`/ai/agents/${pendingAccess.agentId}?tab=people`} target="_blank" rel="noopener noreferrer" variant="secondary">Open agent access</Button>
              </div>
            </>
          )}
        </StepPanel>
      )}

      {step === 'review' && !done && (
        <StepPanel key="review" stepKey="review" title={`Create ${name}?`} description="Review the settings and access for this agent.">
          <div inert={busy || !!incomplete}>
            <ReviewStep
              draft={plan.effective}
              template={template}
              pictureUrl={picture?.url ?? null}
              ownerNames={(draft.ownerIds.length || !teamMemberId ? draft.ownerIds : [teamMemberId]).map((id) => (id === teamMemberId ? `${memberName(id) ?? 'You'} (you)` : memberName(id) ?? 'Someone'))}
              groupNames={draft.ownerGroupIds.map((id) => groups.find((g) => g.id === id)?.name ?? 'A group')}
              projectNames={draft.projectIds.map((id) => projectName(id) ?? 'Project')}
              escalateTo={draft.rules.agent_escalate_to_group
                ? groupTargetLabel(groups.find((g) => g.id === draft.rules.agent_escalate_to_group)?.name ?? 'a group')
                : draft.rules.agent_escalate_to ? memberName(draft.rules.agent_escalate_to) ?? 'Someone' : escalateLabel}
              beyondRole={beyondRole}
              limits={draftLimits}
              outside={outside}
              onEdit={(s) => go(STEP_INDEX[s])}
              chatWords={!isOwner ? null : !plan.chat ? (draft.createKey && draft.runtimeHosted ? 'Off' : CHAT_LATER)
                : plan.write ? 'On, once it is connected' : 'On. It works on behalf of whoever asks.'}
              teamWords={orchestratorName ? `${orchestratorName} (orchestrator)` : 'No one: it is at the top'}
              audienceWordsText={audienceWordsText}
            />
            {plan.effective.createKey && <section aria-labelledby="hire-host" className="mt-6">
              <h3 id="hire-host" className="text-sm font-semibold text-white">Where does it run?</h3>
              <ChoiceGroup label="Where it runs" className="mt-3 grid gap-3 sm:grid-cols-2">
                <ChoiceCard id="host-ai-server" selected={draft.runtimeHosted} focusable={draft.runtimeHosted} onSelect={() => setDraft({ ...draft, runtimeHosted: true })}
                  icon={<Server size={18} />} title="Run it on the AI server (recommended)"
                  description="Once connected, your AI server picks up the agent and its key automatically. Nothing to copy."
                  meta={serverMessage ?? (checkingServer && (
                    <span role="status" aria-label="Checking your AI server" aria-busy="true"><Bone className="h-4 w-36 max-w-full" /></span>
                  ))} />
                <ChoiceCard id="host-self" selected={!draft.runtimeHosted} focusable={!draft.runtimeHosted} onSelect={() => setDraft({ ...draft, runtimeHosted: false })}
                  icon={<Plug size={18} />} title="I'll connect its host myself"
                  description="Copy the key when you create the agent. You’ll need it to connect your own program."
                  meta="For an agent that runs somewhere else" />
              </ChoiceGroup>
              {serverErrorNotice}
            </section>}
            {!isDemoMode && plan.write && (
              <p className="mt-4 rounded-xl bg-amber-500/[0.10] px-4 py-3 text-sm text-amber-300">
                The agent is created before these access changes are saved. More people may be able to use it until then. No key or hosting will start. Check its Connections tab before connecting it.
              </p>
            )}
          </div>
          {incomplete && (
            <div role="alert" className="mt-6 rounded-xl bg-amber-500/[0.10] px-4 py-3 text-sm text-amber-300">
              <p>{incomplete.remains[0] ?? 'The agent stays in Team, suspended.'} Starting over creates a separate agent.</p>
              <Link href={`/ai/agents/${incomplete.agentId}`} className="mt-1.5 inline-flex items-center gap-1 font-medium text-amber-300 underline-offset-2 hover:underline">
                Open the suspended agent <ExternalLink size={12} aria-hidden="true" />
              </Link>
            </div>
          )}
          {!incomplete && <StepFooter onBack={() => go(stepIndex - 1)} onNext={next} nextLabel="Create agent" busy={busy} busyLabel="Creating" error={serverError} />}
        </StepPanel>
      )}

      {step === 'connect' && hired && isOwner && hired.runtime_hosted && (
        <StepPanel key="connect" stepKey="connect" title={`${hired.agent.name} is set to run on your AI server`}
          description="Once connected, your AI server picks up the agent and its key automatically. Nothing to copy.">
          {serverErrorNotice || (checkingServer ? (
            <SkeletonRows label="Checking your AI server" rows={1} leading="icon" action />
          ) : (
            <div className="flex flex-col items-start gap-4 rounded-2xl bg-white/[0.025] p-5 ring-1 ring-inset ring-white/[0.06] sm:flex-row sm:items-center">
              <Server size={18} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
              <p className="min-w-0 flex-1 text-sm text-zinc-300">
                {serverStatus === 'connected' ? `It shows as Idle once the AI server has it. ${plan.chat ? 'People can then chat with it in the app.' : 'People answer its questions in My Tasks.'}`
                  : serverStatus === 'missing' ? 'The AI server setup takes about ten minutes.'
                  : 'Your AI server is not ready yet. Check its connection before assigning work.'}
              </p>
              {serverStatus !== 'connected' && <Button variant="secondary" size="sm" href={COMPANY_AI_SETUP_PATH}>
                {serverStatus === 'missing' ? 'Set up AI server' : 'Check AI server'}
              </Button>}
            </div>
          ))}
          <InboxPowersNote scopes={powers} className="mt-4" saved />
          <StepFooter onNext={() => go(STEP_INDEX.done)} nextLabel="Next" />
        </StepPanel>
      )}

      {step === 'connect' && hired && !hired.runtime_hosted && !secret && (
        <StepPanel key="connect" stepKey="connect" title={isDemoMode ? 'Demo complete' : `${hired.agent.name} was created`}
          description={isDemoMode ? 'No agent was saved.' : hired.key
            ? 'The key did not arrive. Revoke it in Settings before making another.'
            : 'No key or hosting was set up. An Owner can review who can use this agent and connect it from its Settings.'}>
          <div className="space-y-3">
            {savedAccess}
            {isOwner && !hired.key && powers.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm text-zinc-400">Draft powers for reference only. They were not granted or saved.</p>
                <p className="text-sm text-zinc-300">{listOf(powers.map(scopeLabel))}</p>
                <CopyButton label="Copy powers" text={powers.join('\n')} what="Powers" />
              </div>
            )}
            {isDemoMode ? <Button href={AGENTS_HREF}>Back to agents</Button> : (
              <Button href={`/ai/agents/${hired.agent.id}?tab=${hired.key ? 'access' : 'people'}`} target="_blank" rel="noopener noreferrer" icon={<ExternalLink size={14} />}>Open agent access</Button>
            )}
          </div>
        </StepPanel>
      )}

      {step === 'connect' && hired && isOwner && !hired.runtime_hosted && secret && (
        <StepPanel key="connect" stepKey="connect" title={`Connect ${hired.agent.name}`} description="Point the agent's host at this workspace. While the key shows, the snippets carry it, so they paste and work.">
          <div className="space-y-5">
            <SecretOnce
              secret={secret}
              heading={isDemoMode ? 'A sample key: the demo makes no real one.' : 'Copy the key now. It is not shown again.'}
              hint={isDemoMode ? 'It does not work anywhere. The snippets below show where a real key goes.' : <>
                Paste one of the snippets below as is, or put it in the agent&apos;s environment as PM_API_KEY. Lost it? Make a new key and revoke this one.{' '}
                {expiry ? <span className="font-medium">{expiry}.</span> : 'It works until it is revoked.'}
              </>}
            />
            <ConnectSnippets connect={hired.connect} agentName={hired.agent.name} onDownloadBrief={downloadBrief} briefBusy={briefBusy} secret={secret.secret} />
            {template?.webhook_events?.length ? (
              <WebhookField agentId={hired.agent.id} events={template.webhook_events} mayAdd={mayAddWebhook} isDemo={isDemoMode} />
            ) : null}
            <InboxPowersNote scopes={powers} saved />
          </div>
          <StepFooter onNext={() => { setSecretSaved(true); go(STEP_INDEX.done); }} nextLabel="I saved the key" />
        </StepPanel>
      )}

      {step === 'done' && hired && (
        <StepPanel key="done" stepKey="done" title={isDemoMode ? 'Demo complete' : 'Agent created'} description={isDemoMode ? 'No agent was saved.' : 'Check that the agent is connected before assigning its first task.'}>
          <div className="flex flex-col items-start gap-6 rounded-2xl bg-white/[0.025] p-6 ring-1 ring-inset ring-white/[0.06] sm:flex-row sm:items-center">
            <AgentAvatar id={hired.agent.id} name={hired.agent.name} src={picture?.url ?? null} size="xl" />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 text-lg font-semibold text-white"><PartyPopper size={18} className="shrink-0 text-brand-300" aria-hidden="true" /><span className="wrap-anywhere">{hired.agent.name}</span></p>
              <p className="mt-1 text-sm text-zinc-400">
                {[normalizeRole(draft.role) ? roleLabel(normalizeRole(draft.role)!) : null, template?.label, `${hired.assignments.length} ${hired.assignments.length === 1 ? 'project' : 'projects'}`].filter(Boolean).join(' · ')}
              </p>
            </div>
          </div>
          <InboxPowersNote scopes={powers} className="mt-4" saved />
          <div className="mt-8 flex flex-wrap gap-3">
            <Button variant="ghost" icon={<Plus size={15} aria-hidden="true" />} onClick={() => window.location.assign(HIRE_HREF)}>Create another</Button>
            {!isDemoMode && <Button variant={draft.projectIds[0] ? 'secondary' : 'primary'} href={`/ai/agents/${hired.agent.id}`}>Open agent</Button>}
            {draft.projectIds[0]
              ? <Button href={`/projects/${draft.projectIds[0]}?tab=tasks`} icon={<ArrowRight size={15} aria-hidden="true" />}>Give it a first task</Button>
              : isDemoMode && <Button href={AGENTS_HREF}>Back to agents</Button>}
          </div>
        </StepPanel>
      )}

      <ConfirmDialog
        isOpen={confirmLeave}
        onClose={() => setConfirmLeave(false)}
        onConfirm={leave}
        title={awaitingAccess ? 'Leave before confirming access?' : keyAtRisk ? 'Leave without the key?' : 'Discard this draft?'}
        message={awaitingAccess
          ? `The agent already exists and access may be broader than you chose. Check its Connections tab before using it.${keyAtRisk ? ' Its key cannot be shown again.' : ''}`
          : keyAtRisk
          ? 'The key is not shown again. If you leave now, make a new key from its profile and revoke this one.'
          : 'What you filled in is not saved. Discarding it cannot be undone.'}
        confirmLabel={keyAtRisk || awaitingAccess ? 'Leave' : 'Discard'}
      />
    </FlowShell>
  );
}

/** A pretend hire for the demo: an agent with a made-up id and, when asked for, a sample key. */
function demoHire(draft: HireDraft): HireResponse {
  return {
    agent: { id: `demo-agent-${randomHex(4)}`, name: draft.name.trim() },
    assignments: draft.projectIds.map((id) => ({ project_id: id }) as unknown as ProjectAgentAssignment),
    runtime_hosted: draft.runtimeHosted,
    ...(draft.createKey && !draft.runtimeHosted ? { key: demoKey(draft.scopes, draft.name, draft.keyDays) } : {}),
    connect: buildConnectInfo(window.location.origin),
  };
}

function demoKey(scopes: string[], name: string, days: number | '' = ''): NewKey {
  return { id: `demo-key-${randomHex(4)}`, name: `${name.trim()} key`, prefix: 'pk_demo_', scopes, secret: `pk_demo_${randomHex(20)}`, expires_at: days === '' ? null : new Date(Date.now() + days * 86_400_000).toISOString() };
}

/** An optional webhook that wakes the agent for its own work, for the events its template names. */
function WebhookField({ agentId, events, mayAdd, isDemo }: { agentId: string; events: string[]; mayAdd: boolean; isDemo: boolean }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ secret: string } | null>(null);
  const eventList = <span className="font-mono text-zinc-300">{events.join(', ')}</span>;
  if (!mayAdd) {
    return (
      <p className="rounded-xl bg-white/[0.04] px-4 py-3 text-sm text-zinc-300">
        Its template expects a webhook for {eventList}. Someone who manages webhooks adds one in{' '}
        <Link href={WEBHOOKS_HREF} className="font-medium text-brand-300 underline-offset-2 hover:underline">Settings &gt; Developers</Link>, filtered to this agent.
      </p>
    );
  }
  if (made) {
    return (
      <SecretOnce
        secret={made}
        heading="Webhook added. Copy its signing secret."
        what="Signing secret"
        copyLabel="Copy secret"
        hint={<>Its harness checks each delivery with it. {isDemo ? 'A sample: the demo adds no webhook.' : <>It stays in <Link href={WEBHOOKS_HREF} className="underline">Settings &gt; Developers</Link> too.</>}</>}
      />
    );
  }
  const add = async () => {
    const problem = url.trim() ? webhookUrlError(url.trim()) : 'Enter the URL its harness listens on.';
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    try {
      if (isDemo) {
        setMade({ secret: `whsec_demo_${randomHex(16)}` });
      } else {
        const result = await workspaceApi<{ secret: string }>(`/api/workspace/agents/${agentId}/webhook`, { method: 'POST', body: { url: url.trim(), events } });
        invalidateTables(['webhook_endpoints']);
        setMade({ secret: result.secret });
      }
    } catch (e) {
      const fields = (e as { details?: { fields?: Record<string, string> } })?.details?.fields;
      setError(fields?.url ?? (e instanceof Error ? e.message : 'Could not add the webhook'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby="connect-webhook" className="rounded-2xl bg-white/[0.025] p-4 ring-1 ring-inset ring-white/[0.06] sm:p-5">
      <h3 id="connect-webhook" className="flex items-center gap-2 text-sm font-semibold text-white"><Webhook size={14} aria-hidden="true" />Wake it with a webhook <span className="font-normal text-zinc-500">(optional)</span></h3>
      <p className="mt-1 text-xs leading-relaxed text-zinc-400">Its template works from webhooks rather than polling. It gets {eventList} for its own work.</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <TextInput type="url" aria-label="Webhook URL" placeholder="https://agent-host.example.com/hooks/pm" value={url} onChange={(v) => { setUrl(v); if (error) setError(null); }} error={error ?? undefined} />
        </div>
        <Button variant="secondary" onClick={add} disabled={busy}>{busy ? 'Adding' : 'Add webhook'}</Button>
      </div>
    </section>
  );
}

function TemplateStep({ templates, selected, onPick, error }: {
  templates: ReadState<AgentTemplateView[]>;
  selected: string | null;
  onPick: (t: AgentTemplateView | null) => void;
  error?: string;
}) {
  const [q, setQ] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const { isDemoMode } = useDemo();
  // A personal assistant is never hired here: while assistants are on, the template list points to Your assistant.
  const assistantsOn = useRead(assistantSettingsReadFor(isDemoMode)).data?.enabled === true;
  if (templates.loading && !templates.data) {
    return (
      <Skeleton label="Loading templates" className="grid gap-3 sm:grid-cols-2">
        {[0, 1, 2, 3].map(i => (
          <div key={i} className="space-y-3 rounded-2xl bg-white/[0.02] p-4 ring-1 ring-inset ring-white/[0.06]">
            <Bone className="h-9 w-9 rounded-xl" />
            <Bone className="h-4 w-1/2" />
            <Bone className="h-4 w-full" />
            <Bone className="h-3 w-2/3" />
          </div>
        ))}
      </Skeleton>
    );
  }
  const list = hireTemplates(templates.data ?? []);
  const hidesAssistant = assistantsOn && (templates.data ?? []).length > list.length;
  const needle = q.trim().toLowerCase();
  const shown = needle ? list.filter((t) => `${t.label} ${t.description} ${t.role ?? ''}`.toLowerCase().includes(needle)) : list;
  // Filtering can hide the selected radio. Keep one visible tab stop without changing the draft.
  const focusKey = selected === '' || shown.some((t) => t.key === selected) ? selected : shown[0]?.key ?? '';
  return (
    <div className="space-y-4">
      {templates.failed && (
        <p role="alert" className="text-sm text-amber-300">Templates did not load. You can start blank, or <button type="button" className="underline" onClick={templates.reload}>try again</button>.</p>
      )}
      {(list.length > 8 || q) && (
        <TextInput ref={searchRef} type="search" aria-label="Search templates" placeholder="Search templates" value={q} onChange={setQ} leftIcon={Search} clearable />
      )}
      {needle && !shown.length && !templates.failed && (
        <EmptyState compact variant="filtered" title="No matching templates" onClearFilters={() => { setQ(''); searchRef.current?.focus(); }} />
      )}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <ChoiceGroup label="Templates" className="grid gap-3 sm:grid-cols-2">
        {shown.map((t) => {
          const Icon = TEMPLATE_ICONS[t.key] ?? Bot;
          const limits = limitsLine(t.limits);
          return (
            <ChoiceCard
              key={t.key}
              id={`template-${t.key}`}
              focusable={focusKey === t.key}
              selected={selected === t.key}
              onSelect={() => onPick(t)}
              icon={<Icon size={18} />}
              title={t.label}
              description={t.description}
              meta={[t.role ? roleLabel(t.role) : null, `${t.scopes.length} powers`, t.settings?.length ? `${t.settings.length} settings` : null, limits ? `Limits: ${limits}` : null].filter(Boolean).join(' · ')}
            />
          );
        })}
        <ChoiceCard
          id="template-blank"
          focusable={focusKey === ''}
          selected={selected === ''}
          onSelect={() => onPick(null)}
          icon={<Bot size={18} />}
          title="Start blank"
          description="No template. Starts careful: it works only what it's given and sends finished work to review."
          meta="For a custom agent"
        />
      </ChoiceGroup>
      {hidesAssistant && (
        <Link
          href={aiHomeHref('assistant')}
          className="group flex items-center gap-4 rounded-2xl bg-white/[0.02] p-4 ring-1 ring-inset ring-white/[0.06] transition-colors hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-white/[0.06] text-zinc-300 group-hover:text-white" aria-hidden="true"><ICONS.ai size={18} /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-white">Looking for a personal assistant?</span>
            <span className="mt-0.5 block text-sm text-zinc-400">Open Your assistant to set up your own.</span>
          </span>
          <ArrowRight size={15} className="flex-shrink-0 text-zinc-500 group-hover:text-zinc-300" aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}

function RoleField({ value, onChange, inUse, templateRole, error }: {
  value: string;
  onChange: (role: string) => void;
  inUse: string[];
  templateRole: string | null;
  error?: string;
}) {
  const suggestions = roleSuggestions(value, inUse, templateRole);
  return (
    <div>
      <TextInput
        label="Role"
        description="For people, to find and group agents"
        value={value}
        onChange={onChange}
        placeholder="builder, reviewer, orchestrator"
        error={error}
        maxLength={40}
      />
      {suggestions.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Roles in use">
          {suggestions.map((role) => (
            <button
              key={role}
              type="button"
              onClick={() => onChange(role)}
              className="rounded-full bg-white/[0.04] px-2.5 py-1 text-xs text-zinc-300 transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              {roleLabel(role)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ProjectsStep({ draft, setDraft, template, projects, errors, outside }: {
  draft: HireDraft;
  setDraft: (d: HireDraft) => void;
  template: AgentTemplateView | null;
  projects: { id: string; name: string; color: string }[];
  errors: Record<string, string>;
  outside: boolean;
}) {
  const schema = template?.settings ?? [];
  const [open, setOpen] = useState<string | null>(draft.projectIds[0] ?? null);
  const [pages, setPages] = useState(1);
  const { shown, hidden } = windowOf(draft.projectIds, pages, PROJECTS_PAGE);
  const nameOf = new Map(projects.map((p) => [p.id, p]));
  return (
    <div className="space-y-4">
      {outside && (
        <p className="rounded-xl bg-white/[0.04] px-4 py-3 text-sm text-zinc-300">This agent works in another system, so it needs no projects. Leave this empty and go on.</p>
      )}
      <MultiSelect
        label="Projects"
        value={draft.projectIds}
        onChange={(ids) => { setDraft(setDraftProjects(draft, ids, schema)); if (!open && ids[0]) setOpen(ids[0]); }}
        options={projects.map((p) => ({ value: p.id, label: p.name }))}
        searchable
        placeholder="Pick projects"
      />
      {draft.projectIds.length === 0 ? (outside ? null : (
        <p className="rounded-xl bg-white/[0.02] px-4 py-3 text-sm text-zinc-400">With no projects it can&apos;t see any tasks yet. Add it to a project later from its Connections tab.</p>
      )) : (
        <ul className="space-y-2">
          {shown.map((id) => {
            const project = nameOf.get(id);
            const entry = draft.projects[id] ?? { settings: {}, instructions: '' };
            const isOpen = open === id;
            const prefix = `project:${id}:`;
            const fieldErrors = Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
            const hasErrors = Object.keys(fieldErrors).length > 0;
            return (
              <li key={id} className={`overflow-hidden rounded-2xl ring-1 ring-inset ${hasErrors ? 'bg-red-500/[0.05] ring-red-400/30' : 'bg-white/[0.025] ring-white/[0.06]'}`}>
                <button
                  type="button"
                  aria-expanded={isOpen || hasErrors}
                  onClick={() => setOpen(isOpen ? null : id)}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
                >
                  <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: project?.color || undefined }} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-white">{project?.name ?? 'Project'}</span>
                  <span className="text-xs text-zinc-500">{hasErrors ? 'Needs a look' : settingsSummary(schema, entry.settings)}</span>
                  <ChevronDown size={14} className={`text-zinc-500 transition-transform ${isOpen || hasErrors ? 'rotate-180' : ''}`} aria-hidden="true" />
                </button>
                {(isOpen || hasErrors) && (
                  <div className="animate-slideDown space-y-4 border-t border-white/[0.05] px-4 pb-4 pt-4">
                    <SettingsForm
                      schema={schema}
                      values={entry.settings}
                      onChange={(settings) => setDraft({ ...draft, projects: { ...draft.projects, [id]: { ...entry, settings } } })}
                      errors={fieldErrors}
                      idPrefix={`hire-${id}`}
                    />
                    <InstructionsField
                      id={`hire-${id}-instructions`}
                      value={entry.instructions}
                      onChange={(instructions) => setDraft({ ...draft, projects: { ...draft.projects, [id]: { ...entry, instructions } } })}
                      error={fieldErrors.instructions}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {hidden > 0 && <Button variant="ghost" size="sm" onClick={() => setPages(pages + 1)}>{showMoreLabel(hidden, PROJECTS_PAGE)}</Button>}
      {!template?.settings?.length && draft.projectIds.length > 0 && (
        <p className="text-xs text-zinc-500">{template ? 'This template has no project settings, only instructions.' : 'A blank agent has no project settings, only instructions.'}</p>
      )}
    </div>
  );
}

/** Everything the hire will make, in one place, each part with a way back to change it. */
function ReviewStep({ draft, template, pictureUrl, ownerNames, groupNames, projectNames, escalateTo, beyondRole, limits, outside, onEdit, teamWords, audienceWordsText, chatWords }: {
  chatWords: string | null;
  teamWords?: string | null;
  audienceWordsText?: string | null;
  draft: HireDraft;
  template: AgentTemplateView | null;
  pictureUrl: string | null;
  ownerNames: string[];
  groupNames: string[];
  projectNames: string[];
  escalateTo: string;
  beyondRole: string[];
  limits: string | null;
  outside: boolean;
  onEdit: (step: CompanyStep) => void;
}) {
  const role = normalizeRole(draft.role);
  const owners = [...ownerNames, ...groupNames.map(groupTargetLabel)];
  const rules = [
    ...(outside ? [] : [
      draft.rules.agent_self_assign ? 'Picks up unassigned work' : 'Works only what it is given',
      draft.rules.agent_close_policy === 'review' ? 'Sends finished work to review' : 'Closes its own tasks',
      draft.rules.agent_create_policy === 'approval' ? 'Asks before adding tasks' : 'Adds tasks right away',
    ]),
    `Asks ${escalateTo.replace(/^Its /, 'its ')}`,
  ];
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4 rounded-2xl bg-white/[0.025] p-4 ring-1 ring-inset ring-white/[0.06]">
        <AgentAvatar id={draft.name || 'new-agent'} name={draft.name || 'New agent'} src={pictureUrl} presence="idle" size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold text-white">{draft.name.trim()}</p>
          <p className="truncate text-sm text-zinc-400">
            {[...new Set([draft.title.trim() || null, role ? roleLabel(role) : null, template ? `${template.label} template` : 'Blank'].filter(Boolean))].join(' · ')}
          </p>
        </div>
        <div className="-mr-2"><Button variant="ghost" size="sm" onClick={() => onEdit('identity')} aria-label="Change name and identity">Change</Button></div>
      </div>
      <dl className="divide-y divide-white/[0.06] rounded-2xl bg-white/[0.025] ring-1 ring-inset ring-white/[0.06]">
        <ReviewRow label="Owners" onEdit={() => onEdit('identity')}>{owners.length ? listOf(owners) : 'You (only you can manage it)'}</ReviewRow>
        {teamWords && <ReviewRow label="Works for" onEdit={() => onEdit('team')}>{teamWords}</ReviewRow>}
        {audienceWordsText && <ReviewRow label="Who can use it" onEdit={() => onEdit('audience')}>{audienceWordsText}</ReviewRow>}
        {chatWords && <ReviewRow label="Chat" onEdit={() => onEdit('audience')}>{chatWords}</ReviewRow>}
        <ReviewRow label="Projects" onEdit={() => onEdit('projects')}>{projectNames.length ? listOf(projectNames) : outside ? 'None: it works in another system' : 'None yet'}</ReviewRow>
        <ReviewRow label="Access" onEdit={() => onEdit('powers')}>
          {draft.createKey ? (
            <>
              <span>A key with {draft.scopes.length} {draft.scopes.length === 1 ? 'power' : 'powers'}: {listOf(draft.scopes.map(scopeLabel))}.</span>
              {beyondRole.length > 0 && (
                <span className="mt-1 block text-amber-300">Given to this agent beyond what agents have by default: {listOf(beyondRole.map(scopeLabel))}.</span>
              )}
            </>
          ) : 'No key or hosting. An Owner can connect the agent later in Settings.'}
        </ReviewRow>
        <ReviewRow label="Rules" onEdit={() => onEdit('powers')}>{rules.join(' · ')}</ReviewRow>
        {limits && <ReviewRow label="Limits" onEdit={() => onEdit('powers')}>{limits}</ReviewRow>}
      </dl>
    </div>
  );
}

function ReviewRow({ label, onEdit, children }: { label: string; onEdit: (() => void) | null; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 px-4 py-3.5 sm:grid-cols-[120px_minmax(0,1fr)_auto]">
      <dt className="self-center text-xs font-medium text-zinc-500 sm:self-start sm:pt-0.5">{label}</dt>
      <dd className="col-span-2 row-start-2 min-w-0 wrap-anywhere text-sm leading-relaxed text-zinc-200 sm:col-span-1 sm:col-start-2 sm:row-start-1">{children}</dd>
      {onEdit && (
        <div className="col-start-2 row-start-1 -my-1 -mr-2 sm:col-start-3">
          <Button variant="ghost" size="sm" onClick={onEdit} aria-label={`Change ${label.toLowerCase()}`}>Change</Button>
        </div>
      )}
    </div>
  );
}

/** The agent taking shape, beside the steps on desktop. */
function HirePreview({ draft, template, pictureUrl, outside }: { draft: HireDraft; template: AgentTemplateView | null; pictureUrl: string | null; outside: boolean }) {
  const role = normalizeRole(draft.role);
  return (
    <div className="rounded-2xl bg-white/[0.03] p-5 ring-1 ring-inset ring-white/[0.06]">
      <div className="flex items-center gap-3">
        <AgentAvatar id={draft.name || 'new-agent'} name={draft.name || 'New agent'} src={pictureUrl} presence="idle" size="md" />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white">{draft.name.trim() || 'New agent'}</p>
          <p className="truncate text-xs text-zinc-500">{[role ? roleLabel(role) : null, template?.label ?? (draft.templateKey === '' ? 'Blank' : null)].filter(Boolean).join(' · ') || 'Pick a template'}</p>
        </div>
      </div>
      <dl className="mt-4 space-y-1.5 text-xs">
        <div className="flex justify-between gap-3"><dt className="text-zinc-500">Projects</dt><dd className="tabular-nums text-zinc-300">{draft.projectIds.length}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-zinc-500">Powers</dt><dd className="tabular-nums text-zinc-300">{draft.createKey ? draft.scopes.length : 'No key yet'}</dd></div>
        {!outside && (
          <div className="flex justify-between gap-3"><dt className="text-zinc-500">Finished work</dt><dd className="text-zinc-300">{draft.rules.agent_close_policy === 'review' ? 'Goes to review' : 'Closes itself'}</dd></div>
        )}
      </dl>
      <p className="mt-4 text-[11px] text-zinc-500">
        <Link href={AGENTS_HREF} className="hover:text-zinc-300">See the roster</Link>
      </p>
    </div>
  );
}
