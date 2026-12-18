import type { ProvisionPreview } from '@/lib/assistant';

export const AI_GOALS = ['mine', 'team', 'company'] as const;
export type AiGoal = (typeof AI_GOALS)[number];

export function parseGoals(saved: string | null): AiGoal[] {
  const selected = saved?.split(',');
  return AI_GOALS.filter((goal) => selected?.includes(goal));
}

// A device-local preference only. Access, the server, assignments and the pilot
// are read from PM, never inferred from a saved choice.
const storageKey = (memberId: string) => `ai-setup-goals:${memberId}`;

export function readGoals(memberId: string | null): AiGoal[] {
  try {
    return memberId ? parseGoals(window.localStorage.getItem(storageKey(memberId))) : [];
  } catch {
    return [];
  }
}

export function saveGoals(memberId: string | null, goals: AiGoal[]) {
  if (!memberId) return;
  try {
    window.localStorage.setItem(storageKey(memberId), goals.join(','));
  } catch {
    // With storage blocked the guide still works for this visit.
  }
}

export function guideFor(input: {
  goals: AiGoal[];
  assistantsOn: boolean;
  existingTeam: boolean;
  serverReady: boolean;
  pilotReady: boolean;
  skipPilot: boolean;
}) {
  const wantsTeam = input.goals.includes('team');
  const wantsPersonal = wantsTeam || input.goals.includes('mine');
  const showCompany = input.goals.includes('company');
  const showTeam = input.assistantsOn && (input.existingTeam || (wantsTeam && (input.pilotReady || input.skipPilot)));
  const next = !input.serverReady ? 'server'
    : wantsPersonal && !input.assistantsOn ? 'enable'
    : wantsTeam && showTeam ? 'team'
    : wantsPersonal && !input.pilotReady ? 'pilot'
    : showCompany ? 'company' : 'personal';
  return { wantsTeam, wantsPersonal, showCompany, showTeam, next } as const;
}

/** Provisioning returns one row per template, but its total_missing counts people. */
export function recipients(rows: ProvisionPreview['agents']) {
  const people = new Map<string, { id: string; name: string; assignments: ProvisionPreview['agents'] }>();
  for (const row of rows) {
    const person = people.get(row.person.id);
    if (person) person.assignments.push(row);
    else people.set(row.person.id, { ...row.person, assignments: [row] });
  }
  return [...people.values()];
}

type Assignment = Omit<ProvisionPreview['agents'][number], 'agent_id'>;

/** The server orders dry runs by person, then setup. A changed list needs a fresh review. */
export function sameAssignments(before: Assignment[], after: Assignment[]) {
  return before.length === after.length && before.every((row, i) =>
    row.person.id === after[i].person.id && row.person.name === after[i].person.name
    && row.setup_id === after[i].setup_id && row.template_key === after[i].template_key);
}
