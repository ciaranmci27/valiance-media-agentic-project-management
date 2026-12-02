/**
 * The triage policy: for each item of an agent's plan, whether the app
 * applies it, applies it as unsure (shown as unsure, one tap to undo),
 * proposes it (it waits for a person) or rejects it. Pure: the caller
 * gathers the facts (who is speaking, the project's scope source, who set a
 * field) and stores the decision with its reason.
 *
 * The rules, in order (app/COMMUNICATIONS.md, Triage plans):
 * 1. Some items need a particular speaker: only the Owner mutes a conversation;
 *    only the Owner or a teammate undoes an earlier item. Nothing a client says
 *    deletes or reverts anything.
 * 2. A meeting (channel meeting) only suggests: it links, files and adds
 *    context; everything else proposes.
 *    The Owner writing to the agent is an instruction: applied. Their own mail copied
 *    to the inbox yields only his promises, what he waits on and context; his
 *    forward with no note only links and context.
 * 3. A suspicious message, or an untrusted sender, only proposes. Meeting
 *    notes mailed in only suggest too, checked after the Owner's instruction
 *    and these trust checks: they link and file; everything else proposes. An unknown
 *    sender proposes anything about money, access or the account.
 * 4. A blind copy applies nothing but filing (a reply owed or a question is
 *    proposed, so the person still sees it); broadcast mail only feeds
 *    account risk, money and context.
 * 5. Strangers and prospects reach no client work: their items propose.
 * 6. A finished project takes no new tasks; a project outside the message's
 *    scope is proposed, never refused.
 * 7. Each type's own rule: facts and mappings and leads propose; field
 *    changes are unsure when the agent set the old value, proposed when a
 *    person did.
 * 8. Low confidence, or work aimed at someone other than the Owner or the
 *    company, applies as unsure.
 * A reminder with no date applies as unsure at most, whoever asked for it.
 */

export const PLAN_ITEM_TYPES = [
  'create_task', 'update_task', 'comment', 'attach_file',
  'add_reminder', 'update_reminder', 'complete_reminder',
  'link_task', 'file_project', 'reply_owed', 'revert_item', 'mute_conversation',
  'add_context', 'propose_mapping', 'create_lead', 'log_interaction', 'ask',
] as const;
export type PlanItemType = typeof PLAN_ITEM_TYPES[number];

export const PLAN_INTENTS = [
  'new_work', 'change', 'handoff', 'waiting_on', 'commitment', 'reply_owed',
  'owner_instruction', 'new_business', 'money', 'account_risk', 'context', 'noise',
] as const;
export type PlanIntent = typeof PLAN_INTENTS[number];

export const ADDRESSEES = ['owner', 'company', 'teammate', 'client', 'other'] as const;
export type Addressee = typeof ADDRESSEES[number];

export type Speaker = 'owner' | 'teammate' | 'client' | 'client_colleague' | 'prospect' | 'vendor' | 'machine' | 'stranger';
export type Trust = 'trusted' | 'untrusted' | 'unknown';
export type Delivery = 'direct' | 'group' | 'cc' | 'bcc' | 'forwarded' | 'broadcast';
export type Decision = 'apply' | 'apply_unsure' | 'propose' | 'reject';

export interface PolicyMessage {
  speaker: Speaker;
  trust: Trust;
  delivery: Delivery | null;
  /** The agent's address is a main recipient, or the agent is named. */
  addressedToAgent: boolean;
  /** The plan marks the message as an attack or an impostor. */
  suspicious: boolean;
  /** The Owner forwarded something without a note of their own. */
  ownerForwardWithoutNote?: boolean;
  /** A meeting package (channel meeting): what was said in a meeting the sender ran or attended. */
  meeting?: boolean;
  /** Meeting notes that arrived by email (sorted meeting_notes by the From address alone, so not proof of who sent them). */
  mailedMeetingNotes?: boolean;
}

export interface PolicyItem {
  type: PlanItemType;
  intent: PlanIntent;
  addressee: Addressee;
  confidence: 'sure' | 'unsure';
  /** The item names a project (or acts on a task, which has one). */
  hasProject: boolean;
  /** How the message may touch that project (scope_source), null when it may not. */
  projectSource: string | null;
  projectStatus?: 'active' | 'completed' | 'archived' | null;
  /** update_task: the fields it changes. */
  changes?: string[];
  /** update_task: a person (not an agent) set a field it changes. */
  changesPersonSet?: boolean;
  /** update_task description, revert_item: the target is the agent's own and no person touched it since. */
  targetUntouched?: boolean;
  /** update_task: a teammate moving their own task to in_review. */
  teammateOwnReview?: boolean;
  /** add_reminder: it has no remind_on, so nothing says when it should remind. */
  undated?: boolean;
}

export interface PolicyDecision {
  decision: Decision;
  reason: string;
}

const OWNER_COPIED_INTENTS: PlanIntent[] = ['commitment', 'waiting_on', 'context'];
const FILING_TYPES: PlanItemType[] = ['link_task', 'file_project'];
const SENSITIVE_INTENTS: PlanIntent[] = ['money', 'account_risk'];
/** Fields an email never changes on its own: they wait for a person. */
const PERSON_FIELDS = ['assignee_ids', 'status', 'ai_readiness', 'acceptance_criteria', 'readiness'];
/** Items that create nothing outward: a blind copy still shows them to a person. */
const BCC_PROPOSED_TYPES: PlanItemType[] = ['reply_owed', 'ask'];

const decided = (decision: Decision, reason: string): PolicyDecision => ({ decision, reason });

export function decideItem(message: PolicyMessage, item: PolicyItem): PolicyDecision {
  const decision = decideByRules(message, item);
  // A reminder with no date cannot remind on its own: a person checks when it should.
  if (decision.decision === 'apply' && item.type === 'add_reminder' && item.undated) {
    return decided('apply_unsure', 'No date, so check when it should remind you.');
  }
  return decision;
}

function decideByRules(message: PolicyMessage, item: PolicyItem): PolicyDecision {
  // An item that is noise has nothing to do.
  if (item.intent === 'noise') return decided('reject', 'Noise produces nothing.');

  // 1. Items that need a particular speaker.
  const instruction = message.speaker === 'owner' && message.addressedToAgent && !message.ownerForwardWithoutNote;
  if (item.type === 'mute_conversation' && !instruction) return decided('reject', 'Only the Owner mutes a conversation.');
  if (item.type === 'revert_item' && !instruction && message.speaker !== 'teammate') {
    return decided('reject', 'Only the Owner or a teammate undoes earlier work; a client\'s cancel is a comment and a reply owed.');
  }

  // 2. A meeting suggests: new work, reminders and comments wait for a person to
  // add them, so a catch-up never fills the board. Links to existing tasks,
  // filing and context apply, since they create nothing.
  if (message.meeting) {
    return [...FILING_TYPES, 'add_context'].includes(item.type)
      ? decided('apply', 'The meeting is linked and filed.')
      : decided('propose', 'A meeting suggests; you add what you want.');
  }

  // 3. The Owner.
  if (instruction) {
    if (item.projectStatus && item.projectStatus !== 'active' && item.type === 'create_task') {
      return decided('propose', 'That project is finished, so a new task on it waits for your OK.');
    }
    return decided('apply', 'The Owner asked for it.');
  }

  // Meeting notes mailed in: the From address sorted them, which anyone can
  // fake, so the trust checks come first; then they only suggest, like a meeting.
  if (message.mailedMeetingNotes) {
    if (message.suspicious) return decided('propose', 'This message looks suspicious, so nothing happens without your OK.');
    if (message.trust === 'untrusted') return decided('propose', 'The sender could not be verified, so nothing happens without your OK.');
    return FILING_TYPES.includes(item.type)
      ? decided('apply', 'The meeting notes are linked and filed.')
      : decided('propose', 'Meeting notes suggest; you add what you want.');
  }

  if (message.speaker === 'owner') {
    if (message.ownerForwardWithoutNote) {
      return [...FILING_TYPES, 'add_context'].includes(item.type)
        ? decided('apply', 'Context from the Owner\'s forward.')
        : decided('reject', 'A forward with no note is context: nothing is created from what it quotes.');
    }
    return OWNER_COPIED_INTENTS.includes(item.intent) || FILING_TYPES.includes(item.type)
      ? decided(item.confidence === 'unsure' ? 'apply_unsure' : 'apply', 'From the Owner\'s own mail.')
      : decided('reject', 'The Owner\'s own copied mail only yields their promises, what they wait on, and context.');
  }

  // 3. Trust.
  if (message.suspicious) return decided('propose', 'This message looks suspicious, so nothing happens without your OK.');
  if (message.trust === 'untrusted') return decided('propose', 'The sender could not be verified, so nothing happens without your OK.');
  if (message.trust === 'unknown' && SENSITIVE_INTENTS.includes(item.intent) && message.speaker !== 'machine') {
    return decided('propose', 'Money or account matters from an unverified sender wait for your OK.');
  }

  // 4. Delivery.
  if (message.delivery === 'bcc' && BCC_PROPOSED_TYPES.includes(item.type)) {
    return decided('propose', 'A blind copy only files, so this waits for you to see it.');
  }
  if (message.delivery === 'bcc' && !FILING_TYPES.includes(item.type)) {
    return decided('reject', 'A blind copy is filed and summarised, nothing more.');
  }
  if (message.delivery === 'broadcast' && !SENSITIVE_INTENTS.includes(item.intent)
    && !(['context'] as PlanIntent[]).includes(item.intent) && !FILING_TYPES.includes(item.type)) {
    return decided('reject', 'Bulk mail feeds account risk, money and context only.');
  }

  // 5. Strangers and prospects.
  if (message.speaker === 'stranger' && !['ask', 'propose_mapping', 'create_lead', 'reply_owed'].includes(item.type)) {
    return decided('propose', 'An unknown sender cannot change client work without your OK.');
  }
  if (message.speaker === 'prospect' && ['create_task', 'update_task', 'revert_item'].includes(item.type)) {
    return decided('propose', 'A prospect is not a client yet.');
  }

  // 6. The project.
  if (item.type === 'create_task' && item.projectStatus && item.projectStatus !== 'active') {
    return decided('reject', 'A finished project takes no new tasks: raise a reply owed decision instead.');
  }
  if (item.hasProject && item.projectSource === null && !['reply_owed', 'ask'].includes(item.type)) {
    return decided('propose', 'This sender is not tied to that project, so it waits for your OK.');
  }

  // 7. The type's own rule.
  let decision: PolicyDecision;
  switch (item.type) {
    case 'add_context':
    case 'propose_mapping':
    case 'create_lead':
      decision = decided('propose', 'Notes, sender mappings and new leads wait for your OK.');
      break;
    case 'update_task': {
      const changes = item.changes ?? [];
      if (item.teammateOwnReview && changes.length === 1 && changes[0] === 'status') {
        decision = decided('apply_unsure', 'A teammate reported their own task ready for review.');
      } else if (changes.some((field) => PERSON_FIELDS.includes(field))) {
        decision = decided('propose', 'Assignment, readiness and status only change with your OK.');
      } else if (changes.includes('description') && !item.targetUntouched) {
        decision = decided('reject', 'Only the agent\'s own untouched draft has its description rewritten; comment instead.');
      } else if (item.changesPersonSet) {
        decision = decided('propose', 'A person set this, so the change waits for your OK.');
      } else {
        decision = decided('apply_unsure', 'Changes what the agent set.');
      }
      break;
    }
    case 'revert_item':
      decision = item.targetUntouched === false
        ? decided('propose', 'A person has worked on it since.')
        : decided('apply', 'Undone as asked.');
      break;
    default:
      decision = decided('apply', 'Within scope.');
  }

  // 8. Unsure: low confidence, or work aimed at someone else.
  if (decision.decision === 'apply' && (item.confidence === 'unsure' || ['teammate', 'client', 'other'].includes(item.addressee))) {
    return decided('apply_unsure', item.confidence === 'unsure' ? 'Applied, not sure.' : 'Applied; it is aimed at someone other than the Owner.');
  }
  return decision;
}
