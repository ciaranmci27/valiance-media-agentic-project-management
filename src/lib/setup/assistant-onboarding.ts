import type { ProvisionPreview } from '@/lib/assistant';

/** Either read can prove that assistants are in use. Both must answer before suggesting a first test. */
export function assistantSetupState(enabled: boolean, rules: number | undefined, assigned: number | undefined) {
  if (!enabled) return 'off';
  if (rules || assigned) return 'existing';
  return rules === undefined || assigned === undefined ? 'checking' : 'first';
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
