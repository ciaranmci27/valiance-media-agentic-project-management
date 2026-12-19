/** Exercise the actual wizard, owner setup, and personal controls in isolation.
 * The outer shell, navigation and synthetic API responses belong to the test. */
import { QuestionCard } from '@/components/questions/QuestionCard';
import { startOutbox } from '@/lib/action-outbox';
import { photoQuestion } from './photo';
import { createRoot } from 'react-dom/client';
import { MyInboxSetup } from '@/components/settings/email/MyInboxSetup';
import { ASSISTANT_SETUP_RETURN } from '@/components/settings/email/email-links';
import { WelcomeWizard } from '@/components/welcome/WelcomeWizard';
import { SetupTab } from '@/components/ai/SetupTab';
import { AssistantSetupWizard } from '@/components/ai/assistant/AssistantSetupWizard';
import { AssistantAccessCard } from '@/components/ai/assistant/AssistantAccessCard';
import { AssistantInboxes } from '@/components/ai/assistant/AssistantInboxes';
import { AssistantRoutines } from '@/components/ai/assistant/AssistantRoutines';
import { DEMO_MY_ASSISTANT } from '@/lib/assistant-demo';
import { setupProgress, EMPTY_SETUP } from '@/lib/assistant-setup';

const url = new URL(location.href);
const mail = url.searchParams.has('mail');
const assistant = { ...DEMO_MY_ASSISTANT.assistant!, setup: EMPTY_SETUP, has_personal_inbox: mail };
const view = { ...DEMO_MY_ASSISTANT, assistant, connections: [],
  capabilities: { configurable: [], enabled: [], revocable: [], actions: [], inboxSetup: mail } };
const progress = setupProgress(EMPTY_SETUP, { hasInbox: mail, inboxAvailable: mail, chatLinked: false, chatAvailable: false });
const page = () => {
  if (url.pathname === '/welcome') {
    localStorage.setItem('welcome-step:owner', url.searchParams.get('step') ?? 'ai');
    return <WelcomeWizard />;
  }
  if (url.pathname !== '/ai') return null;
  if (url.searchParams.get('view') === 'photo') {
    startOutbox('member');
    const question = url.searchParams.has('other') ? { ...photoQuestion, asked_to: 'other' } : photoQuestion;
    return <QuestionCard question={question} />;
  }
  if (url.searchParams.get('view') === 'drafts') return <AssistantRoutines assistant={assistant} triageOnly />;
  if (url.searchParams.get('view') === 'receive') return <MyInboxSetup returnTo={ASSISTANT_SETUP_RETURN} />;
  if (url.searchParams.get('tab') === 'setup') return <SetupTab />;
  if (url.searchParams.get('view') === 'settings') return <>
    <AssistantAccessCard assistant={assistant} />
    <AssistantInboxes assistant={assistant} />
    <AssistantRoutines assistant={assistant} />
  </>;
  return <AssistantSetupWizard view={view} assistant={assistant} progress={progress} label="Assistant" isDemo={false} />;
};
createRoot(document.querySelector('main')!).render(page());
