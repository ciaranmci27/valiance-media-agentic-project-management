'use client';

import { useMemo, useState } from 'react';
import Modal from '@/components/ui/Modal';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { toast } from '@/components/ui/Toast';
import { useDemo } from '@/lib/demo-context';
import { inboxClient } from '@/lib/communications/inbox-client';
import { domainOf, organizationalDomain } from '@/lib/communications/email/addresses';
import { isPublicEmailDomain } from '@/lib/communications/email/public-domains';
import { TOPIC_PLURALS } from '@/lib/communications/sender-rules';
import type { InboxMessage } from '@/lib/communications/inbox-types';

type Action = 'ignore' | 'fyi' | 'always';

/** What a rule can do, worded for people; shared with the add form in Settings > Email > Mail rules. */
export const SENDER_RULE_ACTIONS: { value: Action; label: string; description: string }[] = [
  { value: 'ignore', label: 'Filter it', description: 'Goes straight to Filtered. Nobody reads it.' },
  { value: 'fyi', label: 'FYI only', description: 'The agent reads it and mentions it, but never flags you.' },
  { value: 'always', label: 'Always read', description: 'The agent reads it fully, even when it looks like noise.' },
];

/**
 * A sender rule from an email: this address or its whole domain, all its
 * mail or only this topic, and what to do with it. Filtering can also clear
 * this thread's open mail from the sender now.
 */
export function SenderRuleDialog({ isOpen, onClose, threadId, inboxId, inboxName, canEveryInbox = false, message, agentName, onSaved }: {
  isOpen: boolean;
  onClose: () => void;
  threadId: string;
  /** The thread's inbox: a rule for it alone is anyone's who may make rules. */
  inboxId: string;
  inboxName: string;
  /** inbound_email.setup: a rule for every inbox is offered too. */
  canEveryInbox?: boolean;
  message: InboxMessage;
  agentName: string;
  onSaved: () => Promise<void> | void;
}) {
  const { isDemoMode } = useDemo();
  const sender = (message.original_sender ?? message.from)?.address ?? '';
  const domain = sender ? organizationalDomain(domainOf(sender)) : '';
  const domainAllowed = !!domain && !isPublicEmailDomain(domain);
  const topic = message.sorting?.topic ?? null;
  const [scope, setScope] = useState<'address' | 'domain'>('address');
  const [topicOnly, setTopicOnly] = useState<'topic' | 'all'>(topic ? 'topic' : 'all');
  const [action, setAction] = useState<Action>('ignore');
  // Without receiving setup, only this inbox; with it, every inbox stays the default, as before.
  const [where, setWhere] = useState<'inbox' | 'workspace'>(canEveryInbox ? 'workspace' : 'inbox');
  const [filterNow, setFilterNow] = useState(true);
  const [saving, setSaving] = useState(false);

  const actions = useMemo(() => SENDER_RULE_ACTIONS.map((option) => ({
    value: option.value,
    label: option.label,
    description: option.description.replace('The agent', agentName),
  })), [agentName]);

  const save = async () => {
    if (saving) return;
    if (!sender) return;
    setSaving(true);
    try {
      const result = await inboxClient(isDemoMode).createSenderRule({
        match_kind: scope,
        match_value: scope === 'address' ? sender : domain,
        topic: topic && topicOnly === 'topic' ? topic : null,
        action,
        thread_id: action === 'ignore' && filterNow ? threadId : null,
        ...(where === 'inbox' ? { scope: 'inbox' as const, inbox_id: inboxId } : { scope: 'workspace' as const }),
      });
      toast('success', result.filtered > 0 ? `Rule saved. ${result.filtered} open ${result.filtered === 1 ? 'email' : 'emails'} filtered.` : 'Rule saved. It applies to mail from now on.');
      await onSaved();
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not save the rule');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} preventDismiss={saving} title="Filter mail like this"
      size="lg"
      primaryAction={{ label: 'Save rule', onClick: () => void save(), disabled: !sender, busy: saving }}
    >
      <div className="space-y-5" inert={saving} aria-busy={saving}>
        <p className="sr-only">Choose which mail from this sender the rule covers and what happens to it.</p>
        <RadioGroup
          label="From"
          value={scope}
          onChange={setScope}
          options={[
            { value: 'address', label: sender || 'This sender', description: 'Only this address.' },
            {
              value: 'domain',
              label: domain ? `Anyone at ${domain}` : 'Their domain',
              description: domainAllowed ? 'Every address at this domain, and its subdomains.' : `${domain || 'This'} is a public email service, so only the exact address can have a rule.`,
              disabled: !domainAllowed,
            },
          ]}
        />
        {topic && (
          <RadioGroup
            label="Which mail"
            value={topicOnly}
            onChange={setTopicOnly}
            options={[
              { value: 'topic', label: TOPIC_PLURALS[topic], description: 'Only mail about this, like this email.' },
              { value: 'all', label: 'All of it', description: 'Everything this sender sends, whatever it is about.' },
            ]}
          />
        )}
        <RadioGroup label="What happens" value={action} onChange={setAction} options={actions} />
        {canEveryInbox ? (
          <RadioGroup
            label="Where"
            value={where}
            onChange={setWhere}
            options={[
              { value: 'inbox', label: 'This inbox only', description: `Only mail that reaches ${inboxName}.` },
              { value: 'workspace', label: 'Every inbox', description: 'Mail from them anywhere in the workspace.' },
            ]}
          />
        ) : (
          <p className="text-xs text-zinc-400">This rule is for {inboxName} only.</p>
        )}
        {action === 'ignore' && (
          <Checkbox checked={filterNow} onChange={setFilterNow} label="Filter this thread's open mail from them now" />
        )}
      </div>
    </Modal>
  );
}
