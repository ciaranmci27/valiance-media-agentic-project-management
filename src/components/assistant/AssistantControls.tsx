'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Briefcase, Clock, Contact, FolderKanban, Globe, Inbox, MessageCircle, Receipt, SlidersHorizontal, User } from 'lucide-react';
import { Card, CardHeader } from '@/components/ui/Card';
import { useSearchParams } from 'next/navigation';
import { AssistantInboxes } from '@/components/ai/assistant/AssistantInboxes';
import { ExamplePrompts } from '@/components/ai/HowToUseMe';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { actionRules } from '@/lib/assistant-actions';
import { assistantExamples } from '@/lib/assistant-setup';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { InboxSorting } from '@/components/ai/assistant/InboxSorting';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { Button } from '@/components/ui/Button';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { toast } from '@/components/ui/Toast';
import { SWITCH_GROUPS, SWITCH_WORDS, type AssistantSwitch, type AssistantSwitches, type MyAssistantView } from '@/lib/assistant';
import { saveMyAssistant } from './assistant-api';

const groupIcons: Record<string, typeof User> = {
  'Projects and tasks': FolderKanban, 'Personal assistance': User, Inbox, 'Client updates': MessageCircle,
  'Client portal': Globe, Contacts: Contact, Sales: Briefcase, Time: Clock, Billing: Receipt,
};

/** Both setup and settings use the same list. Saved preferences are never evidence of access. */
export function AssistantControls({ assistant, capabilities, isDemo, setup = false, extras, grants, granting, onTurnOff, refresh }: {
  assistant: NonNullable<MyAssistantView['assistant']>;
  capabilities: MyAssistantView['capabilities'];
  isDemo: boolean;
  setup?: boolean;
  extras?: ReadonlyMap<AssistantSwitch, ReactNode>;
  /** Switches that need more access to turn on fully: turning one on asks for it first. */
  grants?: ReadonlyMap<AssistantSwitch, { note?: string; choose: () => void }>;
  /** Being granted now, so already shown on. Turning one off waits for its access, then removes it. */
  granting?: ReadonlySet<AssistantSwitch>;
  onTurnOff?: (key: AssistantSwitch) => void;
  refresh?: ReactNode;
}) {
  const params = useSearchParams();
  const [example, setExample] = useState<AssistantSwitch>();
  const id = !setup && params.get('tab') === 'assistant' && params.get('view') === 'settings' ? params.get('action') : null;
  const setting = id && Object.hasOwn(actionRules, id) ? actionRules[id].setting : null;
  const target = setting && capabilities?.configurable.includes(setting) ? setting : null;
  useEffect(() => {
    if (!target) return;
    const el = document.getElementById('assistant-action-' + id) ?? document.getElementById('assistant-switch-' + target);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'center' });
  }, [target, id]);
  const { configurable = [], revocable = [], inboxSetup } = capabilities ?? {};

  const { access } = useAuth();
  const mail = !setup && !isDemo && isModuleEnabled(access, 'inbox') && hasPermission(access, 'inbound_email.personal');
  const choices = mail && !!capabilities && assistant.has_personal_inbox;
  const connect = mail && inboxSetup && !choices;
  const save = async (switches: Partial<AssistantSwitches>) => {
    if (isDemo) return;
    // With the tap, never after the save: a line arriving late would move the next switch.
    setExample((Object.keys(switches) as AssistantSwitch[]).find(key => switches[key]));
    try {
      await saveMyAssistant(false, { switches });
    } catch (failure) {
      toast('error', failure instanceof Error ? failure.message : 'Could not save. Try again.');
    }
  };

  // Keep projects and mail together. Explicit stacks keep the shorter cards
  // in order even when adding inboxes changes the height of the first column.
  const work: ReactNode[] = [];
  const groups: ReactNode[] = [];
  for (const group of SWITCH_GROUPS) {
    const available = group.switches.filter(key => configurable.includes(key) || extras?.has(key));
    const inbox = group.switches.includes('sort_inbox') && (choices || connect);
    if (!available.length && !inbox) continue;
    const Icon = groupIcons[group.label] ?? SlidersHorizontal;
    const switches = (
      <ul className="divide-y divide-white/[0.06]">
        {available.map(key => (
          <li key={key} id={setup ? undefined : 'assistant-switch-' + key} tabIndex={setup ? undefined : -1}
            className="scroll-mt-24 space-y-2 py-3 last:pb-0 focus:outline-none focus:ring-2 focus:ring-brand-500">
            {configurable.includes(key) && (key === 'sort_inbox' ? (
              <InboxSorting anchored assistant={assistant} isDemo={isDemo}
                onChoose={enabled => setExample(enabled ? key : undefined)} />
            ) : (
              <div id={!setup && key === 'draft_replies' ? 'draft-replies' : undefined} className="scroll-mt-24">
                <Toggle
                  checked={assistant.preferences.switches[key] || !!granting?.has(key)}
                  onChange={(value) => {
                    const grant = value && grants?.get(key);
                    if (grant) grant.choose();
                    else if (!value && granting?.has(key)) onTurnOff?.(key);
                    else void save({ [key]: value });
                  }}
                  disabled={isDemo}
                  label={SWITCH_WORDS[key].label}
                  description={[SWITCH_WORDS[key].help, !assistant.preferences.switches[key] && grants?.get(key)?.note].filter(Boolean).join(' ')}
                />
              </div>
            ))}
            {extras?.get(key)}
            {capabilities && example === key && assistant.state === 'working' &&
              <ExamplePrompts agentId={assistant.id} examples={assistantExamples(capabilities, key)} chatWorks={!isDemo} />}
          </li>
        ))}
      </ul>
    );
    if (setup) {
      groups.push(
        <div className="min-w-0 only:col-span-full" key={group.label}>
          <GroupLabel as="h4">{group.label}</GroupLabel>
          {switches}
        </div>
      );
      continue;
    }
    const stack = group.switches.includes('read_work') || group.switches.includes('sort_inbox') ? work : groups;
    stack.push(
      <Card className="break-inside-avoid" key={group.label} title={group.label} as="h3" icon={<Icon />} action={inbox && connect && (
        <Button id="sort-inbox" size="sm" variant="secondary" href={EMAIL_PAGES.mine}>Connect your inbox</Button>
      )}>
        {inbox && choices && (
          <div id="sort-inbox" tabIndex={-1} className="scroll-mt-24 border-b border-white/[0.06] pb-3 last:border-0 last:pb-0">
            <AssistantInboxes assistant={assistant} />
          </div>
        )}
        {inbox && connect && <p className="text-xs text-zinc-400">Connect a personal inbox, then choose what to share.</p>}
        {!!available.length && switches}
      </Card>
    );
  }
  const remove = !!revocable.length && (
    <RemoveSavedAccess
      key={[assistant.id, ...revocable].join('/')}
      count={revocable.length}
      disabled={isDemo}
      onRemove={() => void save(Object.fromEntries(revocable.map(key => [key, false])))}
    />
  );
  if (setup) return (
    <div className="space-y-4">
      {!!groups.length && <div className="grid gap-6 lg:grid-cols-2">{groups}</div>}
      {remove}
    </div>
  );
  const total = work.length + groups.length;
  if (!total && !revocable.length && !refresh) return null;

  return (
    <div className="@container space-y-3">
      <CardHeader title="What it does for you" icon={<SlidersHorizontal />} action={refresh} className="-mx-4 lg:-mx-5 py-0!" />
      {work.length === 2 && groups.length > 1 ? (
        <div className="grid items-start gap-6 @3xl:grid-cols-2">
          <div className="min-w-0 space-y-6">{work}</div>
          <div className="min-w-0 space-y-6">{groups}</div>
        </div>
      ) : total > 0 && (
        <div className={total > 1 ? 'space-y-6 gap-6 @3xl:columns-2' : undefined}>{work}{groups}</div>
      )}
      {remove && <Card>{remove}</Card>}
    </div>
  );
}

// A change to the affected choices remounts this row and closes any stale confirmation.
function RemoveSavedAccess({ count, disabled, onRemove }: {
  count: number;
  disabled: boolean;
  onRemove: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs text-zinc-400">
        {count === 1 ? 'One option you allowed is unavailable.' : `${count} options you allowed are unavailable.`}
      </p>
      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => setConfirming(true)}>
        Remove saved access
      </Button>
      <ConfirmDialog
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={onRemove}
        title="Remove saved access?"
        message={`${count === 1
          ? 'This clears 1 previously allowed option. It will stay off if it returns.'
          : `This clears ${count} previously allowed options. They will stay off if they return.`} Your currently available choices stay as they are.`}
        confirmLabel="Remove access"
      />
    </div>
  );
}
