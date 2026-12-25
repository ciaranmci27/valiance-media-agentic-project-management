'use client';

import { useState } from 'react';
import { AssistantInboxes } from '@/components/ai/assistant/AssistantInboxes';
import { InboxSorting } from '@/components/ai/assistant/InboxSorting';
import { MyInboxSetup } from '@/components/settings/email/MyInboxSetup';
import { Button } from '@/components/ui/Button';
import { StepFrame } from '@/components/welcome/StepFrame';
import type { MyAssistantView } from '@/lib/assistant';
import { abilitiesLoaded } from '@/lib/assistant-setup';

/** Step 3, only when they want help with email: connect an inbox, then choose which ones it may read. */
export function EmailStep({ view, assistant, isDemo, onBack, onNext }: {
  view: MyAssistantView;
  assistant: NonNullable<MyAssistantView['assistant']>;
  isDemo: boolean;
  onBack: () => void;
  /** done: at least one shared inbox gets mail. Anything less can be finished later, so it counts as skipped. */
  onNext: (state: 'done' | 'skipped') => void;
}) {
  const [connecting, setConnecting] = useState(!assistant.has_personal_inbox);
  const [ready, setReady] = useState(false);

  if (isDemo) return (
    <StepFrame title="Connect your email" description="In your own workspace you forward a copy of your mail here, then choose which inboxes your assistant may read. This is off in the demo."
      onSubmit={() => onNext('skipped')} onBack={onBack} />
  );
  if (connecting) return (
    <MyInboxSetup guided={{ onBack: assistant.has_personal_inbox ? () => setConnecting(false) : onBack, onSkip: () => onNext('skipped') }}
      onDone={() => setConnecting(false)} />
  );
  const waiting = !abilitiesLoaded(view);
  return (
    <StepFrame key="share" title={`Which inboxes may ${assistant.name} read?`}
      description={waiting ? `Your inbox is connected. You can share it as soon as ${assistant.name} is online.` : 'Only the ones you turn on.'}
      onSubmit={() => onNext(ready ? 'done' : 'skipped')} onBack={onBack}>
      {!waiting && (
        <div className="space-y-6">
          <AssistantInboxes assistant={assistant} onReadyChange={setReady} onConnect={() => setConnecting(true)} />
          {view.capabilities?.configurable.includes('sort_inbox') && (
            <InboxSorting assistant={assistant} isDemo={false} anchored className="border-t border-white/[0.06] pt-6" />
          )}
        </div>
      )}
      <Button type="button" variant="ghost" size="sm" className={waiting ? '' : 'mt-6'} onClick={() => setConnecting(true)}>See forwarding steps</Button>
    </StepFrame>
  );
}
