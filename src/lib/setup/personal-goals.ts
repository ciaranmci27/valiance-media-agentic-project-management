import { hasPermission, isModuleEnabled, KEY_ONLY_PERMISSIONS, PERMISSION_IMPLIED_BY, type AccessContext } from '@/lib/access-control';
import { SWITCH_WORDS, type AssistantSwitch, type MyAssistantView } from '@/lib/assistant';
import { actionInWorkspace, actionRules } from '@/lib/assistant-actions';
import type { FeatureOption, PersonalOptions } from '@/lib/assistant-management';
import { abilitiesLoaded, emailInWorkspace, wantsEmail } from '@/lib/assistant-setup';

/**
 * What a person can turn on while setting up their assistant: a short list
 * of real abilities, the everyday ones first. Everything else is on its
 * Abilities tab. The server decides what each one may do; this only leaves
 * out what the workspace or the person has no use for.
 */

/** One row per ability; where two are listed, the first one on offer stands for both. */
const EVERYDAY: readonly (readonly AssistantSwitch[])[] = [
  ['read_work'], ['create_tasks'], ['remind_me'], ['remember'], ['track_time'], ['read_clients'], ['draft_invoices', 'read_billing'],
];

/**
 * - on, off: its switch, saved at once;
 * - grant: off, and turning it on adds the access it needs;
 * - ask: an Owner allows it first; declined says they said no before;
 * - waiting: asked, no Owner has decided yet;
 * - later: its abilities have not loaded, so nothing can be saved yet.
 */
export type HelpState = 'on' | 'off' | 'grant' | 'ask' | 'waiting' | 'later';

export interface HelpItem {
  /** The switch it saves; email covers sorting and drafts, and is set up in its own step. */
  key: AssistantSwitch | 'email';
  label: string;
  help: string;
  state: HelpState;
  declined: boolean;
  /** Email only: an Owner has to allow sorting, or it needs a grant first. */
  option?: FeatureOption;
}

export const EMAIL_HELP = {
  label: 'Help with my email',
  help: 'Sorts new mail and drafts replies for you to send. You connect your inbox next.',
};

/** The person holds what the ability needs, in the app and for their assistant. */
function permitted(access: AccessContext, id: string): boolean {
  const { any } = actionRules[id];
  // Memory needs no permission: it is the person's own.
  if (!any.length) return true;
  if (id === 'invoices.draft') return hasPermission(access, 'invoices.manage') && hasPermission(access, 'invoices.manage', 'api');
  return any.some(permission => [permission, ...(PERMISSION_IMPLIED_BY[permission] ?? [])].some(p =>
    (KEY_ONLY_PERMISSIONS.has(p) || hasPermission(access, p)) && hasPermission(access, p, 'api')));
}

function visible(access: AccessContext, setting: AssistantSwitch): boolean {
  return Object.keys(actionRules).some(id => actionRules[id].setting === setting && permitted(access, id)
    && (!actionRules[id].any.length || actionInWorkspace(access, id)));
}

export function canChooseHelp(access: AccessContext | null): access is AccessContext {
  return !!access && access.status === 'active' && isModuleEnabled(access, 'agents') && access.role !== 'agent' && access.role !== 'guest';
}

/** An offer that can still lead somewhere from here. Restricted and manual ones are explained on Abilities. */
function offerState(option: FeatureOption | undefined): HelpState | null {
  if (!option || option.reason === 'manual' || option.reason === 'restricted') return null;
  return option.action === 'enable' ? 'grant' : option.action === 'request' ? 'ask' : option.action === 'pending' ? 'waiting' : null;
}

/** The list for this person, now. `options` is what the server offers beyond the switches (undefined while loading). */
export function helpItems(access: AccessContext | null, view: Pick<MyAssistantView, 'assistant' | 'capabilities'>, options?: PersonalOptions): HelpItem[] {
  const { assistant, capabilities } = view;
  if (!canChooseHelp(access) || !assistant) return [];
  const loaded = abilitiesLoaded(view);
  const offers = options?.agent_id === assistant.id ? options.options : [];
  const { switches } = assistant.preferences;

  const item = (setting: AssistantSwitch): HelpItem | null => {
    if (!visible(access, setting)) return null;
    const row = { key: setting, ...SWITCH_WORDS[setting], declined: false };
    if (!loaded) return { ...row, state: 'later' };
    if (capabilities?.configurable.includes(setting)) return { ...row, state: switches[setting] ? 'on' : 'off' };
    const option = offers.find(offer => offer.setting === setting);
    const state = offerState(option);
    return state && { ...row, state, declined: option?.reason === 'declined', option };
  };

  const items = EVERYDAY.flatMap(choices => {
    const found = choices.map(item).find(row => row);
    return found ? [found] : [];
  });

  if (emailInWorkspace(access)) {
    const wanted = wantsEmail(view);
    const option = offers.find(offer => offer.setting === 'sort_inbox');
    const usable = !loaded || !!capabilities && (capabilities.inboxSetup
      || capabilities.configurable.includes('sort_inbox') || capabilities.configurable.includes('draft_replies'));
    // An inbox can be connected before the assistant is ready, so this one never waits for it.
    const state = usable ? wanted ? 'on' as const : 'off' as const : option?.reason === 'mailbox' ? wanted ? 'on' as const : 'off' as const : offerState(option);
    if (state) items.splice(Math.min(items.length, 4), 0, { key: 'email', ...EMAIL_HELP, state, declined: option?.reason === 'declined', option });
  }
  return items;
}
