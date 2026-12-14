import { z } from 'zod';

/** The heading must still have this name in this project when the worker reads it. */
export const sectionMappings = z.array(z.object({
  project_id: z.string().regex(/^\d{1,40}$/),
  section_id: z.string().regex(/^\d{1,40}$/),
  name: z.string().min(1).max(500),
}).strict()).max(500);

export type SectionMapping = z.infer<typeof sectionMappings>[number];
