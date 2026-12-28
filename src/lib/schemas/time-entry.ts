import { z } from 'zod';
import { instanceIdSchema } from '@/lib/agent-runs';

// A single worked interval within a time entry.
export const timeSegmentSchema = z.object({
  start: z.string().min(1, 'Segment start is required'),
  end: z.string().nullable(),
});

// Start a live timer (end_time will be null)
export const startTimerSchema = z.object({
  member_id: z.string().uuid('Invalid member'),
  description: z.string().default(''),
  // Left out: the project's default_work_type while it bills a client, else internal.
  work_type: z.enum(['client', 'internal']).optional(),
  task_ids: z.array(z.string().uuid('Invalid task')).optional(),
  // The copy of an agent whose timer this is (its instance_id): each copy keeps its own.
  instance_id: instanceIdSchema.optional(),
  // Kept only so the route can refuse one time sent alone (a timer starts now).
  start_time: z.string().nullable().optional(),
  end_time: z.string().nullable().optional(),
});

// Manual entry: log a past time range
export const createTimeEntrySchema = z.object({
  member_id: z.string().uuid('Invalid member'),
  start_time: z.string().min(1, 'Start time is required'),
  end_time: z.string().min(1, 'End time is required'),
  description: z.string().default(''),
  work_type: z.enum(['client', 'internal']).optional(),
  timezone: z.string().optional(), // e.g. 'America/Phoenix'
  task_ids: z.array(z.string().uuid('Invalid task')).optional(),
  instance_id: instanceIdSchema.optional(),
});

// Update an existing entry
export const updateTimeEntrySchema = z.object({
  member_id: z.string().uuid('Invalid member').optional(),
  start_time: z.string().optional(),
  end_time: z.string().nullable().optional(),
  segments: z.array(timeSegmentSchema).optional(),
  description: z.string().optional(),
  work_type: z.enum(['client', 'internal']).optional(),
  // Full replace of the linked-task list.
  task_ids: z.array(z.string().uuid('Invalid task')).optional(),
});
