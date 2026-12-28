import { CalendarHeart, Repeat, Rocket, type LucideIcon } from 'lucide-react';
import { RUNNER } from '@/lib/task-templates';
import type { TemplateDraft } from '@/lib/template-editor';

const step = { description: '', priority: 'medium' as const, tags: [] as string[], assignee: null, due_in_days: null, subtasks: [] };

/** Starting points that show what a template can be: one repeating task, dates that follow each other, and a plan back from a launch date. */
export const STARTERS: { id: string; icon: LucideIcon; label: string; hint: string; draft: TemplateDraft }[] = [
  {
    id: 'payroll', icon: Repeat, label: 'Monthly payroll upload', hint: 'One task you do every month',
    draft: {
      name: 'Monthly payroll upload', description: 'Use it at the start of each month.', project_id: null,
      fields: [{ key: 'month', label: 'Month' }],
      items: [{ ...step, key: 'upload', title: 'Upload the {month} payroll sheet', priority: 'high', tags: ['payroll'], assignee: RUNNER, due_in_days: 3 }],
    },
  },
  {
    id: 'event', icon: CalendarHeart, label: 'Event playbook', hint: 'Each step dated from the one before',
    draft: {
      name: 'Event', description: 'From booking the venue to thanking everyone who came.', project_id: null,
      roles: [{ key: 'organizer', label: 'Organizer', required: true }, { key: 'designer', label: 'Designer' }],
      inputs: [{ key: 'printing', label: 'Printing', unit: 'weeks', default: 2 }],
      fields: [{ key: 'event', label: 'Event' }],
      items: [
        { ...step, key: 'venue', title: 'Book the venue for {event}', priority: 'high', role: 'organizer', date_rule: { from: 'start', weeks: 1 } },
        { ...step, key: 'poster', title: 'Design the poster', role: 'designer', date_rule: { from: 'venue', days: 5, work_days: 3 }, depends_on: ['venue'] },
        { ...step, key: 'print', title: 'Posters back from the printer', role: 'organizer', date_rule: { from: 'poster', input: { key: 'printing', sign: 1 } }, depends_on: ['poster'] },
        { ...step, key: 'invite', title: 'Send the invitations', role: 'organizer', date_rule: { from: 'venue', weeks: 2 }, depends_on: ['venue'] },
        { ...step, key: 'day', title: '{event} takes place', priority: 'urgent', milestone: true, role: 'organizer', date_rule: { from: 'print', weeks: 3, not_before: [{ from: 'invite', weeks: 4 }] }, depends_on: ['print', 'invite'] },
        { ...step, key: 'thanks', title: 'Thank everyone who helped', priority: 'low', role: 'organizer', date_rule: { from: 'day', days: 2 }, depends_on: ['day'] },
      ],
    },
  },
  {
    id: 'launch', icon: Rocket, label: 'Product launch playbook', hint: 'Planned back from the launch date',
    draft: {
      name: 'Product launch', description: 'Everything a new product launch needs, from brief to review.', project_id: null,
      key_dates: [{ key: 'kickoff', label: 'Kickoff' }, { key: 'launch', label: 'Launch date', main: true }],
      roles: [{ key: 'designer', label: 'Designer', required: true }, { key: 'copywriter', label: 'Copywriter' }],
      fields: [{ key: 'product', label: 'Product' }],
      items: [
        { ...step, key: 'brief', title: 'Write the {product} launch brief', description: 'Who it is for, what is new, and the launch date.', priority: 'high', tags: ['launch'], assignee: RUNNER, anchor: 'kickoff', due_in_days: 2 },
        { ...step, key: 'assets', title: 'Design the {product} launch assets', tags: ['launch'], role: 'designer', anchor: 'launch', due_in_days: -14, depends_on: ['brief'] },
        { ...step, key: 'copy', title: 'Write the {product} announcement', tags: ['launch'], role: 'copywriter', anchor: 'launch', due_in_days: -7, depends_on: ['brief'] },
        { ...step, key: 'ship', title: 'Launch {product}', priority: 'urgent', tags: ['launch'], assignee: RUNNER, anchor: 'launch', due_in_days: 0, depends_on: ['assets', 'copy'] },
        { ...step, key: 'retro', title: 'Review how the {product} launch went', priority: 'low', tags: ['launch'], assignee: RUNNER, anchor: 'launch', due_in_days: 14, depends_on: ['ship'] },
      ],
    },
  },
];
