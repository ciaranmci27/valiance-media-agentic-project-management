import type { AgentTrouble } from '@/lib/agent-trouble';
import type { AiBudgetUsage } from '@/lib/ai-budgets';
import type { AgentNeedsYou } from '@/lib/agents-tab';
import type { NeedsYouItem } from '@/lib/autonomy';
import { needsYouWithoutSnoozed } from '@/lib/notifications';
import { compareReminders, reminderGroup } from '@/lib/reminders';
import type { Reminder } from '@/lib/types';

/** Both My Tasks bands and the sidebar count, from the same live candidates. */
export function myAttention({ all, agents, oversight, me, hidden, now, reminders }: {
  all: NeedsYouItem[];
  agents: AgentNeedsYou;
  oversight: boolean;
  me: string | null;
  hidden: ReadonlySet<string>;
  now: Date;
  reminders: Reminder[];
}) {
  const mine = reminders.filter(r => me && r.owner_id === me).sort(compareReminders);
  const dueReminders = mine.filter(r => ['overdue', 'today'].includes(reminderGroup(r, now)));
  const laterReminders = mine.filter(r => ['upcoming', 'no_date'].includes(reminderGroup(r, now)));
  const doneReminders = mine.filter(r => r.status === 'done');
  const items: NeedsYouItem[] = [];
  const review: NeedsYouItem[] = [];
  const listed = new Set<string>();
  for (const item of needsYouWithoutSnoozed(all, hidden)) {
    if (item.kind === 'suggestions') continue;
    if (item.task) {
      // Blocked work takes precedence over a deadline or review on that task.
      if (listed.has(item.task.id)) continue;
      listed.add(item.task.id);
    }
    if (item.kind === 'review' || item.kind === 'merge' || (item.kind === 'question' && !item.blocking)) {
      review.push(item);
    } else {
      items.push(item);
    }
  }
  // Finished agent work includes tasks without a merge gate.
  if (oversight && me) {
    for (const { task } of agents.inReview) {
      if (!listed.has(task.id) && !hidden.has('task:' + task.id)) review.push({ kind: 'review', task });
    }
  }
  return { items, count: items.length + dueReminders.length, review, dueReminders, laterReminders, doneReminders };
}

export type AttentionRow = { key: string; at: string; agentId: string | null } & (
  | { kind: 'approval' | 'question'; payload: { question: AgentNeedsYou['questions'][number] } }
  | { kind: 'blocked'; payload: { blocked: AgentNeedsYou['blocked'][number] } }
  | { kind: 'merge' | 'review'; payload: { review: AgentNeedsYou['inReview'][number] } }
  | { kind: 'ai_server'; payload: { since: string; account?: AgentTrouble } }
  | { kind: 'budget'; payload: { budget: AiBudgetUsage } }
);

const priority: Record<AttentionRow['kind'], number> = {
  ai_server: -1, blocked: 0, budget: 1, approval: 1, question: 1, merge: 2, review: 2,
};

/** Attach the counted record to its actions. Due dates and manual reviews use the ordinary task row. */
export function attentionRows(items: NeedsYouItem[], agents: Pick<AgentNeedsYou, 'blocked' | 'inReview'>): AttentionRow[] {
  const blocks = new Map(agents.blocked.map(row => [row.task.id, row]));
  const reviews = new Map(agents.inReview.map(row => [row.task.id, row]));
  const rows: AttentionRow[] = [];
  for (const { kind, openQuestion: question, since, budget, account, task } of items) {
    if (kind === 'question' && question) {
      rows.push({ key: `q:${question.id}`, kind: question.kind === 'approval' ? 'approval' : 'question',
        at: question.created_at, agentId: question.asked_by, payload: { question } });
    } else if (kind === 'ai_server' && since) {
      rows.push({ key: 'a:server', kind, at: since, agentId: null, payload: { since, account } });
    } else if (kind === 'budget' && budget) {
      rows.push({ key: `g:${budget.subject.id}`, kind, at: since ?? budget.period_start,
        agentId: budget.subject.kind === 'agent' ? budget.subject.id : null, payload: { budget } });
    } else if (kind === 'blocked' && task) {
      const blocked = blocks.get(task.id);
      if (blocked) rows.push({ key: `b:${task.id}`, kind, at: blocked.since ?? task.updated_at,
        agentId: blocked.agentId, payload: { blocked } });
    } else if ((kind === 'merge' || kind === 'review') && task) {
      const review = reviews.get(task.id);
      if (review) rows.push({ key: `r:${task.id}`, kind, at: task.updated_at,
        agentId: review.agentId || null, payload: { review } });
    }
  }
  return rows.sort((a, b) => priority[a.kind] - priority[b.kind] || a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
}
