/**
 * Import from Asana, who is who: what the people routes answer and the
 * import screen shows. Pure types and words, shared by the server, the
 * MCP tools and the browser.
 */

export interface ImportPick {
  /** The teammate chosen, or null for Nobody. */
  member: { id: string; name: string } | null;
  set_at: string;
}

export interface ImportPerson {
  /** The Asana user id. */
  id: string;
  name: string;
  email: string | null;
  /** Top-level tasks assigned to them in the chosen projects. */
  tasks: number;
  /** Chosen projects they are a member of. */
  projects: number;
  /** Their tasks and comments the newest import of this workspace that met them counted, unmatched. */
  last_import_items: number;
  /** The teammate their email matches, if any. */
  email_match: { id: string; name: string } | null;
  /** A pick made here, which wins over the email match; null: email matching only. */
  pick: ImportPick | null;
}

export interface ImportHeading {
  project_id: string;
  section_id: string;
  name: string;
  suggestion: string | null;
  kind: 'status' | 'priority' | null;
  tasks: number;
  conflict_count: number;
  conflicts: string[];
}

export interface ImportPeople {
  /** Named headings found while scanning the selected projects' task lists. */
  sections: ImportHeading[];
  details: Record<string, number>;
  /**
   * People with work in the chosen projects whom no teammate's email
   * matches, then everyone picked before (picks are remembered for later
   * runs), most work first.
   */
  people: ImportPerson[];
  /** People with work in the chosen projects matched by email. */
  matched: number;
  /** False when Asana's time ran out before every task was counted: counts are then at least these. */
  complete: boolean;
  /** Teammates a person can be matched to: active people, never agents. */
  members: { id: string; name: string; email: string }[];
}

/** "41 tasks, member of 2 projects", in plain words; null when nothing is known. */
export function workSentence(person: Pick<ImportPerson, 'tasks' | 'projects' | 'last_import_items'>): string | null {
  const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
  const parts: string[] = [];
  if (person.tasks) parts.push(plural(person.tasks, 'task', 'tasks'));
  if (person.projects) parts.push(`member of ${plural(person.projects, 'project', 'projects')}`);
  if (!person.tasks && person.last_import_items) parts.push(`${plural(person.last_import_items, 'task or comment', 'tasks and comments')} last import`);
  if (parts.length === 0) return null;
  const sentence = parts.join(', ');
  return sentence[0].toUpperCase() + sentence.slice(1);
}
