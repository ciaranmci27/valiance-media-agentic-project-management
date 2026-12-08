/**
 * Making a shared inbox someone's personal inbox (Settings > Email, an
 * Owner's action; pm.make_inbox_personal in the database). Pure, so the
 * server and the screen read the same rule:
 *
 * It may become a person's only when everyone who reads it today is that
 * person or one of that person's own agents (team_members.delegate_of), so
 * nobody loses access. Everyone who reads it: its people and agents
 * (inbox_access), its handlers, and the people in its live member and
 * handler groups.
 */

/** One way someone reads a shared inbox: by name, or through a group. */
export interface InboxReaderLink {
  member_id: string;
  name: string;
  is_agent: boolean;
  /** The person an agent works for (a personal agent), or null. */
  works_for: string | null;
  /** The live group they read it through, or null when they read it by name (or handle it). */
  group: { id: string; name: string } | null;
}

/** Someone who would lose access: a person or agent by name, or a group (whose people would). */
export interface LosingParty {
  kind: 'member' | 'group';
  id: string;
  name: string;
}

/** Whose personal inbox a shared inbox can become, as an Owner sees it in Settings. */
export interface MakePersonalState {
  /**
   * The person it would become personal to, from who reads it; null when
   * nobody reads it (any person may be chosen) or only company agents do.
   */
  person_id: string | null;
  /** Who would lose access if it became that person's. Empty: it can. */
  losing: LosingParty[];
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** Who would lose access if the inbox became personId's: everyone but them and their own agents. */
export function losingAccess(readers: readonly InboxReaderLink[], personId: string): LosingParty[] {
  const out = new Map<string, LosingParty>();
  for (const reader of readers) {
    if (reader.member_id === personId || (reader.is_agent && reader.works_for === personId)) continue;
    if (reader.group) out.set(`group:${reader.group.id}`, { kind: 'group', id: reader.group.id, name: reader.group.name });
    else out.set(`member:${reader.member_id}`, { kind: 'member', id: reader.member_id, name: reader.name });
  }
  return [...out.values()].sort((a, b) => (a.kind === b.kind ? byName(a, b) : a.kind === 'member' ? -1 : 1));
}

/**
 * The person a shared inbox would become personal to, and who would lose
 * access: the caller when they read it, else the first person who reads it
 * by name, else the person its agents work for. Nobody reading it leaves the
 * choice open.
 */
export function makePersonalState(readers: readonly InboxReaderLink[], callerId: string): MakePersonalState {
  const people = readers.filter((reader) => !reader.is_agent).sort(byName);
  const person = people.some((reader) => reader.member_id === callerId)
    ? callerId
    : people[0]?.member_id ?? readers.find((reader) => reader.is_agent && reader.works_for)?.works_for ?? null;
  if (!person) return { person_id: null, losing: losingAccess(readers, '') };
  return { person_id: person, losing: losingAccess(readers, person) };
}

/** "Max", "Max and the Support group", "Max, Ada and Bolt": who would lose access, in words. */
export function losingWords(losing: readonly LosingParty[]): string {
  const names = losing.map((party) => (party.kind === 'group' ? `the ${party.name} group` : party.name));
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
