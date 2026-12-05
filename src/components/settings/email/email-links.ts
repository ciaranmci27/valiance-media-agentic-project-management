import { findGuide, guideHref } from '@/components/guides/registry';
import type { AccessContext } from '@/lib/access-control';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';

/**
 * The guides Settings > Email and its wizards link to. The registry decides
 * who may read each one (its `visible` rule) and only loads a guide's content
 * when that guide opens, so this import pulls in rules and addresses only.
 */
export const EMAIL_GUIDES = {
  myInbox: guideHref('my-inbox'),
  shared: guideHref('shared-inboxes'),
  /** From a wizard's first step: the guide opens in the same tab and its Back returns to the wizard. */
  myInboxFromSetup: guideHref('my-inbox', { fromSetup: true }),
  myInboxFromAssistant: guideHref('my-inbox', { fromAssistant: true }),
  sharedFromSetup: guideHref('shared-inboxes', { fromSetup: true }),
} as const;

/** The quiet link in each Settings > Email card's header: the card's own guide, and the words. */
export const EMAIL_CARD_GUIDES = {
  yourInbox: { slug: 'my-inbox', label: 'How your inbox works' },
  teamInboxes: { slug: 'shared-inboxes', label: 'How team inboxes work' },
} as const;

/** A card's guide link for this viewer, or null when they may not read that guide: then no link. */
export function emailCardGuide(card: keyof typeof EMAIL_CARD_GUIDES, access: AccessContext | null | undefined): { href: string; label: string } | null {
  const { slug, label } = EMAIL_CARD_GUIDES[card];
  return findGuide(slug, access) ? { href: guideHref(slug), label } : null;
}

/**
 * "How email works": the first email guide this viewer can actually open.
 * Whoever manages team inboxes gets that guide first, everyone else their own
 * inbox's. Null when they can read neither: then there is no link at all.
 */
export function emailGuideFor(access: AccessContext | null | undefined, managesInboxes: boolean): string | null {
  const order = managesInboxes ? ['shared-inboxes', 'my-inbox'] : ['my-inbox', 'shared-inboxes'];
  const slug = order.find((each) => findGuide(each, access));
  return slug ? guideHref(slug) : null;
}

/** The assistant setup wizard's page (AI Agents > Your AI), whose inbox step is also an inbox wizard. */
export const ASSISTANT_SETUP_RETURN = '/ai?tab=assistant';

/** The wizards the receiving setup may return to once email is on (exact paths only): an inbox needs receiving first. */
const RECEIVING_RETURNS: readonly string[] = [EMAIL_PAGES.mine, EMAIL_PAGES.newShared, ASSISTANT_SETUP_RETURN];

/** Where the receiving setup goes when it is done: one of the inbox wizards, never any other address. */
export function receivingNext(value: string | null | undefined): string | null {
  return value && RECEIVING_RETURNS.includes(value) ? value : null;
}

/** The receiving setup, as the first step of an inbox wizard: it comes back to that wizard when done. */
export const receivingHref = (next: string) => `${EMAIL_PAGES.receiving}?next=${encodeURIComponent(next)}`;
