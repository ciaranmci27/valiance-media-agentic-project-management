import type { AssistantSwitch } from './assistant';

/** All of these are display values. Opening a link never changes access. */
export type FeatureChoice = 'enable' | 'request' | 'pending' | 'connect' | 'repair';
export type FeatureMode = 'allow' | 'ask' | 'off';
export interface FeatureHelp {
  id: string;
  action: FeatureChoice;
  href: string;
}
export interface FeatureOption {
  setting: AssistantSwitch;
  actions: string[];
  includes: AssistantSwitch[];
  action: FeatureChoice;
  reason: 'choice' | 'request' | 'manual' | 'restricted' | 'waiting' | 'declined' | 'mailbox' | 'missing' | 'owner';
}
export interface PersonalOptions {
  agent_id: string;
  version: string;
  adoption: boolean;
  adopted: boolean;
  options: FeatureOption[];
}
type FeaturePreview = Partial<Record<AssistantSwitch, 'enable' | 'request'>>;
export interface DelegationSummary {
  preview: { member: FeaturePreview; limited: FeaturePreview };
  defaults: { setting: AssistantSwitch; mode: FeatureMode }[];
  requests: {
    id: string; agent: string; person: string; setting: AssistantSwitch; includes: AssistantSwitch[];
    state: 'pending' | 'approved' | 'enabled';
  }[];
}

export function featureHref(actionId: string) {
  return '/ai?tab=assistant&view=settings&action=' + encodeURIComponent(actionId);
}
