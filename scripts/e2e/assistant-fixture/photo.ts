import type { QuestionView } from '@/lib/questions';

const summary = 'share a private chat photo';
const now = new Date().toISOString();
export const photoQuestion: QuestionView = {
  id: 'share', kind: 'approval', status: 'open', question: summary, choices: null, allow_other: false,
  asked_by: 'agent', asked_by_name: 'Sage', asked_to: 'member', asked_to_name: 'Alex',
  project_id: null, project_name: null, task_id: null, task_title: null,
  answer_choice: null, answer_text: null, answered_by: null, answered_by_name: null, answered_at: null,
  cancelled_by: null, cancelled_at: null, expires_at: null, created_at: now, updated_at: now,
  can_answer: true, can_cancel: false,
  action: { type: 'agent.write', summary, details: { personal_delivery: true, risk_class: 3 } },
  write_review: { action: summary, hidden: [], photo: { message: 'private-message', index: 1 }, rows: [
    { label: 'Task', value: 'Review packaging' },
    { label: 'Project', value: 'Spring launch' },
    { label: 'Who can see it', value: 'People and agents with file access to this project, now or later. The photo stays off the client portal.' },
  ] },
};
