import type { DecisionPick } from '@/lib/communications/inbox-decisions';
import type { InboxHabitQuestion, InboxPlanItem, InboxThreadDetail, PlanLineEdits, StartedWork } from '@/lib/communications/inbox-types';
import type { LivePlan, PlanLine } from '@/lib/communications/live-plan';

export type { LivePlan, PlanLine, PlanLineEdits };

/**
 * Everything a person does to a conversation's plan, once, for the card under
 * the email and the peek in the list. Both read the same ticks and edits
 * (kept per conversation while the app is open), so they always agree.
 */
export interface PlanActions {
  /** The conversation these act on; null while it loads. */
  threadId: string | null;
  /** The one plan, from the conversation as it shows now. */
  plan: LivePlan | null;
  /** This person may act here. Without it the plan shows with no ticks and no buttons. */
  canAct: boolean;

  /** The unticked lines, by id. */
  off: ReadonlySet<string>;
  /** Ticks or unticks a line. Unticking a task unticks its steps; ticking a step ticks its task. */
  toggle: (id: string) => void;
  /** The dates and people changed here, by line, kept until approved. */
  edits: Readonly<Record<string, PlanLineEdits>>;
  edit: (id: string, next: PlanLineEdits) => void;
  /** The ticked lines, with those edits laid over them: what Approve sends. */
  ticked: InboxPlanItem[];

  /** Approves what is ticked and sets the rest aside. A second press while one is on its way does nothing. */
  approve: () => void;
  /** The ticks fill in before the plan folds into one line. */
  going: boolean;
  /** Undoes the last approval. Asks first when somebody already started (see `started`): then 'keep' undoes the rest, 'undo' takes everything back. */
  undoApprove: (mode?: 'keep' | 'undo') => void;
  /** Work somebody already started, while Undo waits for an answer about it. */
  started: StartedWork[] | null;
  /** Cancel, on that question. */
  leaveStarted: () => void;

  /** "I replied", from the person's own mail. */
  replied: () => void;
  /** Marked as replied here: the reply stops being something to do. */
  answered: boolean;
  /** The agent reads it now. */
  makePlan: () => void;
  /** The agent writes the reply (or the email after a meeting). */
  draft: () => void;
  /** Records that the reply was copied, so the list stops saying it is ready. */
  copied: () => void;
  /** Answers the agent's question: one pick per question it asked. */
  answer: (picks: DecisionPick[]) => void;
  /** Settles "Is it really from Crest?". */
  senderIs: (verdict: 'real' | 'fake') => void;
  /** Tries a line that failed again. */
  retry: (item: InboxPlanItem) => void;
  /** Lets a line that failed go. */
  leaveOut: (item: InboxPlanItem) => void;

  /** The habit it asks about, or the one just answered yes. */
  habit: { question: InboxHabitQuestion; answer: 'yes' | null } | null;
  answerHabit: (answer: 'yes' | 'no' | null) => void;

  /** Files the conversation on another project (the picker by the subject); the waiting plan follows it. */
  changeProject: (project: { id: string; name: string }) => void;
  /** What the card says after the project changed, with its Undo. */
  note: { text: string; undo: (() => void) | null } | null;

  /** What the agent is doing, in words: "Reading the email", "Writing a reply". */
  busy: string | null;
  /** Something a button here started is still being saved: its button waits. */
  saving: boolean;
  /** Lines the last approval could not do, by id, with why. They still wait. */
  failures: Readonly<Record<string, string>>;
  /** The team, for faces and for choosing who a new task goes to. */
  people: readonly PlanPerson[];
  /** Lines to point at for a moment. */
  lit: ReadonlySet<string>;
  light: (ids: readonly string[]) => void;
}

/** Someone on the team, as the plan shows them. */
export interface PlanPerson {
  id: string;
  name: string;
  avatar?: string;
  agent: boolean;
  /** A new task can go to them: active, and not a guest. */
  takesTasks: boolean;
}

export interface PlanActionsOptions {
  isDemo: boolean;
  canTriage: boolean;
  /** Reads the conversation again, quietly. */
  reload: () => void;
}

export interface AssistantCardProps {
  detail: InboxThreadDetail;
  actions: PlanActions;
  /** A line is pointed at: its words in the email, or null when the pointer leaves. */
  onHighlight: (words: string | null) => void;
  /** Meetings: opens the transcript where these words were said. */
  onShowInTranscript?: (words: string) => void;
  /** Opens the one chat with this conversation as its context. */
  onAsk: () => void;
  /** An agent can write a reply here. */
  canDraft: boolean;
}

export interface PlanListProps {
  lines: readonly PlanLine[];
  actions: PlanActions;
  /** The list's peek: ticks only, no editing and no details. */
  peek?: boolean;
  onHighlight?: (words: string | null) => void;
  onShowInTranscript?: (words: string) => void;
}
