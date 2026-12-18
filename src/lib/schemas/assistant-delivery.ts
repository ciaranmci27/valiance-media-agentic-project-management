import { z } from 'zod';
import { createPortalUpdateSchema } from './portal';
import { uuid } from './shared';

// A review must show every character and never include a private portal URL.
const link = /(?:https?:|mailto:|javascript:|data:text|www\.|\/\/|\/portal\/|\/p\/|[\p{L}\p{N}]\.\p{L}{2,}|\]\()/iu;
const plain = (text: string) => !link.test(text.normalize('NFKC')) && !/[\u202A-\u202E\u2066-\u2069]/.test(text);
export const ASSISTANT_UPDATE_SUBJECT = 'Project update';
export const assistantClientUpdate = z.object({
  type: z.literal('project_summary'),
  contact_id: uuid,
  recipient: z.string().email().max(254),
  summary: z.string().max(2000).refine(text => !!text.trim() && plain(text)),
}).strict();

export const assistantPortalUpdate = createPortalUpdateSchema.strict()
  .refine(update => plain(update.title) && plain(update.content) && update.content.length <= 2000);
