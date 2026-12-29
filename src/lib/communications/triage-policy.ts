import type { SenderStanding } from './sender-standing';

/**
 * The triage policy: for each item of an agent's plan, whether the app
 * applies it, proposes it (a suggestion that waits for a person) or rejects
 * it. Pure: the caller gathers the facts (who is speaking, the project's scope
 * source, who set a field, the inbox's Apply automatically setting) and
 * stores the decision with its reason.
 *
 * Suggestions first (app/COMMUNICATIONS.md, Triage plans): the rules below
 * say what may happen at all. What they allow is still only a suggestion
 * unless the inbox has Apply automatically on, or the person wrote to the
 * agent telling it to (intent owner_instruction: being told is the
 * approval); even then, strangers and prospects, a suspicious message or
 * sender (standing suspicious), and anything about money or the account
 * always wait for a person. Outside content never authorizes deleting,
 * undoing or reaching outside the team (ITEM_REACH) by itself: only the Owner
 * or a teammate, verified, may instruct those. A sender who is only
 * unverified (nothing proved either way) applies only what is internal and
 * undoable (UNVERIFIED_APPLIES); the rest waits. A question
 * (ask) and a reply owed tell a person something rather than change work, so
 * they keep the rules' decision whatever the setting.
 *
 * The rules, in order:
 * 1. Some items need a particular speaker: only the Owner mutes a conversation;
 *    only the Owner or a teammate undoes an earlier item. Nothing a client says
 *    deletes or reverts anything.
 * 2. A meeting (channel meeting) only suggests: it links, files and adds
 *    context; everything else proposes.
 *    The Owner writing to the agent is an instruction: allowed. Their own mail copied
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
 * 7. Each type's own rule: facts, mappings, leads and contacts propose; field
 *    changes are allowed when the agent set the old value, proposed when a
 *    person did.
 * 8. Low confidence, or work aimed at someone other than the Owner or the
 *    company, is allowed with a reason saying so.
 * A reminder with no date says so in its reason, whoever asked for it.
 *
 * Older plans stored a fourth decision, apply_unsure (applied, shown as
 * unsure). decideItem never returns it now; stored rows keep it and read as
 * applied, with Undo.
 */

export const PLAN_ITEM_TYPES = [
  'create_task', 'update_task', 'comment', 'attach_file',
  'add_reminder', 'update_reminder', 'complete_reminder',
  'link_task', 'file_project', 'reply_owed', 'revert_item', 'mute_conversation',
  'add_context', 'propose_mapping', 'create_lead', 'create_contact', 'log_interaction', 'ask',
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
/** A decision as stored on plan_items: apply_unsure is only on older rows (read as applied). */
export type Decision = 'apply' | 'apply_unsure' | 'propose' | 'reject';
/** What decideItem returns. */
export type PolicyOutcome = Exclude<Decision, 'apply_unsure'>;

/** The message's standing, or for an older caller its trust read as one. */
export function standingFor(message: Pick<PolicyMessage, 'trust' | 'standing'>): SenderStanding {
  if (message.standing) return message.standing;
  return message.trust === 'trusted' ? 'verified' : message.trust === 'untrusted' ? 'suspicious' : 'unverified';
}

/**
 * What an item can do beyond the team's own work. Every type says, so a new
 * one must choose: internal (tasks, comments, reminders, filing, notes),
 * outward (reaches someone outside the team) or destructive (deletes or
 * undoes work). Outside content (anyone but a verified Owner or teammate)
 * never authorizes an outward or destructive item by itself, as nothing in
 * mail authorizes money or access (alwaysWaits): those wait for a person.
 */
export const ITEM_REACH: Record<PlanItemType, 'internal' | 'outward' | 'destructive'> = {
  create_task: 'internal', update_task: 'internal', comment: 'internal', attach_file: 'internal',
  add_reminder: 'internal', update_reminder: 'internal', complete_reminder: 'internal',
  link_task: 'internal', file_project: 'internal', reply_owed: 'internal', revert_item: 'destructive', mute_conversation: 'internal',
  add_context: 'internal', propose_mapping: 'internal', create_lead: 'internal', create_contact: 'internal', log_interaction: 'internal', ask: 'internal',
};

/**
 * What an unverified sender's email may still apply on its own (with Apply
 * automatically on): internal, undoable work with no effect a client sees. A
 * task, a reminder, filing on a project, a comment on a task. Everything
 * else waits, and on a project with a guest member (guests may be the
 * client's people) a task or comment waits too.
 */
export const UNVERIFIED_APPLIES: readonly PlanItemType[] = ['create_task', 'add_reminder', 'file_project', 'comment'];
/** What a project's guests see: on a project with a guest, these wait too when the sender is unverified. */
const GUEST_VISIBLE: readonly PlanItemType[] = ['create_task', 'comment'];

export interface PolicyMessage {
  speaker: Speaker;
  trust: Trust;
  /**
   * Who the sender is to us (sender-standing.ts). Left out by older callers:
   * then read from trust (trusted verified, untrusted suspicious, unknown
   * unverified), exactly as before standings.
   */
  standing?: SenderStanding;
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
  /**
   * The speaker is a personal inbox's own person, not the workspace Owner: they
   * instruct their agent as the Owner does, but only within their own reach and
   * the message's scope (speakerReach, projectSource), like their own Add.
   */
  inboxPerson?: boolean;
  /** The inbox's "Apply automatically, I can undo" setting (inboxes.auto_apply). Off or left out: everything is a suggestion. */
  autoApply?: boolean;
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
  /** The item's project has a guest member: guests may be the client's own people, who would see its tasks and comments. */
  projectHasGuests?: boolean;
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
  /** inboxPerson only: false when that person could not do it themselves (a project or task they cannot open). */
  speakerReach?: boolean;
}

export interface PolicyDecision {
  decision: PolicyOutcome;
  reason: string;
}

/** The rules' own answer, before suggestions first: apply_unsure is "allowed, but say why it may be off". */
interface RuleDecision {
  decision: Decision;
  reason: string;
}

/** Why an allowed item waits when Apply automatically is off. The thread leaves this reason out: every suggestion has it. */
export const ASK_FIRST_REASON = 'A suggestion: nothing happens until you add it.';
const SUSPICIOUS_SENDER_REASON = 'This email may not be from who it says, so nothing happens without your OK.';
const MEETING_REASON = 'A meeting suggests; you add what you want.';
const MAILED_NOTES_REASON = 'Meeting notes suggest; you add what you want.';
/** Reasons that only say "this is a suggestion": the card leaves them out, since every suggestion row is one. */
export const PLAIN_SUGGESTION_REASONS: readonly string[] = [ASK_FIRST_REASON, MEETING_REASON, MAILED_NOTES_REASON];
const UNSURE_REASON = 'The agent is not sure of this one: check it.';
const UNDATED_REASON = 'No date, so check when it should remind you.';

/**
 * What to check on a meeting's suggestion, when there is something: an
 * unsure one, or a reminder with no date. Kept instead of the plain
 * "a meeting suggests", which the card leaves out.
 */
function meetingCheck(item: PolicyItem): string | null {
  if (item.confidence === 'unsure') return UNSURE_REASON;
  if (item.type === 'add_reminder' && item.undated) return UNDATED_REASON;
  return null;
}

const OWNER_COPIED_INTENTS: PlanIntent[] = ['commitment', 'waiting_on', 'context'];
const FILING_TYPES: PlanItemType[] = ['link_task', 'file_project'];
const SENSITIVE_INTENTS: PlanIntent[] = ['money', 'account_risk'];
/** Fields an email never changes on its own: they wait for a person. */
const PERSON_FIELDS = ['assignee_ids', 'status', 'ai_readiness', 'acceptance_criteria', 'readiness'];
/** Items that create nothing outward: a blind copy still shows them to a person. */
const BCC_PROPOSED_TYPES: PlanItemType[] = ['reply_owed', 'ask'];

const decided = (decision: Decision, reason: string): RuleDecision => ({ decision, reason });

/**
 * A personal inbox's person speaks with the Owner's voice to their own agent,
 * but not with the Owner's reach: what they could not do themselves, what is
 * outside the message's scope, and a field another person set wait.
 */
function inboxPersonWaits(message: PolicyMessage, item: PolicyItem): RuleDecision | null {
  if (!message.inboxPerson) return null;
  if (item.speakerReach === false) return decided('propose', 'You cannot open what this would change, so it waits for someone who can.');
  if (item.hasProject && item.projectSource === null && !['reply_owed', 'ask'].includes(item.type)) {
    return decided('propose', 'This message is not tied to that project, so it waits for your OK.');
  }
  if (item.type === 'update_task' && item.changesPersonSet) return decided('propose', 'A person set this, so the change waits for your OK.');
  return null;
}
const outcome = (decision: PolicyOutcome, reason: string): PolicyDecision => ({ decision, reason });

/** Items that tell a person something rather than change work: they keep the rules' decision. */
const NOTICE_TYPES: PlanItemType[] = ['ask', 'reply_owed'];

/**
 * Why an item always waits for a person, whatever the setting; null when it
 * may apply. A suspicious sender makes everything wait; an unverified one
 * everything but internal, undoable work (UNVERIFIED_APPLIES).
 */
function alwaysWaits(message: PolicyMessage, item: PolicyItem): string | null {
  if (message.suspicious) return 'This message looks suspicious, so nothing happens without your OK.';
  if (message.speaker === 'stranger') return 'From someone you have not worked with, so it waits for your OK.';
  if (message.speaker === 'prospect') return 'From a prospect, not a client yet, so it waits for your OK.';
  if (standingFor(message) === 'suspicious') return SUSPICIOUS_SENDER_REASON;
  // The Owner and teammates are known by a passing check: one that did not pass is not them speaking.
  if ((message.speaker === 'owner' || message.speaker === 'teammate') && !['verified', 'known'].includes(standingFor(message))) {
    return 'The sender could not be verified, so it waits for your OK.';
  }
  if (item.intent === 'money') return 'Money always waits for your OK.';
  if (item.intent === 'account_risk') return 'Account and access matters always wait for your OK.';
  // The Owner or a teammate (verified above) instructing the agent follows the rules; outside content does not reach this far.
  const insider = message.speaker === 'owner' || message.speaker === 'teammate';
  if (!insider && ITEM_REACH[item.type] === 'destructive') return 'Undoing or deleting work from an email always waits for your OK.';
  if (!insider && ITEM_REACH[item.type] === 'outward') return 'Anything that reaches outside the team from an email waits for your OK.';
  if (standingFor(message) === 'unverified' && !UNVERIFIED_APPLIES.includes(item.type)) {
    return 'We could not check who sent this, so only tasks, reminders, filing and comments apply on their own: this waits for your OK.';
  }
  if (standingFor(message) === 'unverified' && item.projectHasGuests && GUEST_VISIBLE.includes(item.type)) {
    return 'We could not check who sent this, and guests on this project would see it, so it waits for your OK.';
  }
  return null;
}


export function decideItem(message: PolicyMessage, item: PolicyItem): PolicyDecision {
  let ruled = decideByRules(message, item);
  // A reminder with no date cannot remind on its own: a person checks when it should.
  if (ruled.decision === 'apply' && item.type === 'add_reminder' && item.undated) {
    ruled = decided('apply_unsure', UNDATED_REASON);
  }
  if (ruled.decision === 'reject' || ruled.decision === 'propose') return outcome(ruled.decision, ruled.reason);
  // A question or a reply owed reaches a person either way.
  if (NOTICE_TYPES.includes(item.type)) return outcome('apply', ruled.reason);
  const waits = alwaysWaits(message, item);
  if (waits) return outcome('propose', waits);
  // The person telling the agent to do it is the approval: it applies whatever the setting.
  const instructed = message.speaker === 'owner' && message.addressedToAgent && !message.ownerForwardWithoutNote && item.intent === 'owner_instruction';
  if (instructed) return outcome('apply', ruled.reason);
  // Waiting for a person: an unsure one keeps what to check, the rest only say they are suggestions.
  if (!message.autoApply) return outcome('propose', ruled.decision === 'apply_unsure' ? ruled.reason : ASK_FIRST_REASON);
  // Applied automatically, with Undo; an unsure one keeps the reason it may be off.
  return outcome('apply', ruled.decision === 'apply_unsure' ? ruled.reason : 'Applied automatically. You can undo it.');
}

function decideByRules(message: PolicyMessage, item: PolicyItem): RuleDecision {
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
      : decided('propose', meetingCheck(item) ?? MEETING_REASON);
  }

  // 3. The Owner.
  if (instruction) {
    if (item.projectStatus && item.projectStatus !== 'active' && item.type === 'create_task') {
      return decided('propose', 'That project is finished, so a new task on it waits for your OK.');
    }
    return inboxPersonWaits(message, item) ?? decided('apply', 'The Owner asked for it.');
  }

  // Meeting notes mailed in: the From address sorted them, which anyone can
  // fake, so the trust checks come first; then they only suggest, like a meeting.
  if (message.mailedMeetingNotes) {
    if (message.suspicious) return decided('propose', 'This message looks suspicious, so nothing happens without your OK.');
    if (standingFor(message) === 'suspicious') return decided('propose', SUSPICIOUS_SENDER_REASON);
    return FILING_TYPES.includes(item.type)
      ? decided('apply', 'The meeting notes are linked and filed.')
      : decided('propose', meetingCheck(item) ?? MAILED_NOTES_REASON);
  }

  if (message.speaker === 'owner') {
    const waits = (FILING_TYPES.includes(item.type) || item.type === 'add_context' || OWNER_COPIED_INTENTS.includes(item.intent)) ? inboxPersonWaits(message, item) : null;
    if (waits) return waits;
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
  if (standingFor(message) === 'suspicious') return decided('propose', SUSPICIOUS_SENDER_REASON);
  if (standingFor(message) === 'unverified' && SENSITIVE_INTENTS.includes(item.intent) && message.speaker !== 'machine') {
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
  if (message.speaker === 'stranger' && !['ask', 'propose_mapping', 'create_lead', 'create_contact', 'reply_owed'].includes(item.type)) {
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
  let decision: RuleDecision;
  switch (item.type) {
    case 'add_context':
    case 'propose_mapping':
    case 'create_lead':
    case 'create_contact':
      decision = decided('propose', 'Notes, sender mappings, new leads and contacts wait for your OK.');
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
    return decided('apply_unsure', item.confidence === 'unsure' ? UNSURE_REASON : 'It is aimed at someone other than you: check it.');
  }
  return decision;
}
