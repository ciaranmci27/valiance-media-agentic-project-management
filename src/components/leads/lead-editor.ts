import type { Lead } from '@/lib/types';

/** Conversion owns the Won transition. The editor saves all other changes first. */
export async function saveLeadEdit(
  lead: Lead,
  changes: Partial<Lead>,
  update: (id: string, changes: Partial<Lead>) => Promise<boolean>,
  close: () => void,
  onConvert?: (lead: Lead) => void,
): Promise<boolean> {
  const convert = changes.status === 'won' && lead.status !== 'won' && onConvert;
  const updates = convert ? { ...changes, status: lead.status } : changes;
  const saved = await update(lead.id, updates);
  if (!saved) return false;
  close();
  if (convert) convert({ ...lead, ...updates });
  return true;
}
