'use client';

import { useState } from 'react';
import { Server } from 'lucide-react';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { ChoiceCard, ChoiceGroup } from '@/components/ui/Stepper';
import { StepFrame } from '@/components/welcome/StepFrame';
import { RUNTIME_PROVIDERS, type RuntimeProvider } from '@/lib/ai-server';
import type { AiChoice } from './setup-memory';

const PROVIDERS = Object.keys(RUNTIME_PROVIDERS) as RuntimeProvider[];

/**
 * Step 1: which AI does the thinking. The company's own agent software is
 * the fourth choice, because it changes everything after it: a key and the
 * guide, no installation. Changing a running server offers providers only.
 */
export function PickStep({ initial, current, onPick, onBack }: {
  initial: AiChoice;
  /** The provider a connected server uses now: picking another one changes it. */
  current?: RuntimeProvider | null;
  onPick: (choice: AiChoice) => void;
  onBack?: () => void;
}) {
  const changing = current !== undefined;
  const [choice, setChoice] = useState<AiChoice>(initial);
  return (
    <StepFrame
      title={changing ? 'Change your AI' : 'Pick your AI'}
      description={changing
        ? 'Your agents, their work and the connection stay as they are.'
        : 'It powers your agents and assistants. You pay the provider directly, and can change it later.'}
      onSubmit={() => onPick(choice)}
      onBack={onBack}
      primaryDisabled={changing && choice === current}
    >
      <ChoiceGroup label="Your AI" className="grid gap-3 sm:grid-cols-2">
        {PROVIDERS.map((id) => (
          <ChoiceCard key={id} id={`ai-${id}`} selected={choice === id} focusable={choice === id} onSelect={() => setChoice(id)}
            icon={<ProviderLogo provider={RUNTIME_PROVIDERS[id].logo} size="md" decorative />}
            title={RUNTIME_PROVIDERS[id].title} description={RUNTIME_PROVIDERS[id].line} meta={current === id ? 'In use now' : undefined} />
        ))}
        {!changing && (
          <ChoiceCard id="ai-own" selected={choice === 'own'} focusable={choice === 'own'} onSelect={() => setChoice('own')}
            icon={<Server size={20} />} title="My own agent software"
            description="For developers. You get a key and the guide to connect what you built." />
        )}
      </ChoiceGroup>
    </StepFrame>
  );
}
