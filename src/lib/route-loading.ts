import { resolveExperience, type ExperienceData } from './project-experience';
import { peekReadBase, readSettled, warmRead, type Read } from './query-cache';

// Only verified independent routes can open during the invoice sync. A new
// extension or a record detail stays behind its data until explicitly checked.
const independent = new Set([
  '/ai', '/dashboard', '/my-tasks', '/projects', '/inbox', '/notifications',
  '/team', '/contacts', '/leads', '/guides', '/templates',
  // Finances gates its invoice-dependent overview inside the tab panel.
  '/finances', '/time',
]);

export function requiresInvoiceData(path: string) {
  return !independent.has(path) && !path.startsWith('/ai/') && !path.startsWith('/templates/') && !path.startsWith('/guides/');
}

/** A personal or project start view overrides the workspace default. Join
 * the real page's read, and drop late answers after navigation or sign-out. */
export async function afterProjectIntent(read: Read<ExperienceData>, created: string, warmOverview: () => void) {
  const settings = await warmRead(read);
  if (!settings || !readSettled(read) || peekReadBase(read) !== settings) return;
  if (resolveExperience(settings, created).landing === 'overview') warmOverview();
}
