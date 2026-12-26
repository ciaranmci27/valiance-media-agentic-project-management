import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import ProjectDetailPage from '@/app/(protected)/projects/[id]/page';
import AgentLayout from '@/app/(protected)/ai/agents/layout';
import { AgentProfile } from '@/components/agent/profile/AgentProfile';
import { setAppTimeZone } from '@/lib/time-zone';
import { PanelRoot } from '@/components/ui/panel-stack';
import { ToastContainer } from '@/components/ui/Toast';

setAppTimeZone('America/Phoenix');
const id = location.pathname.split('/').at(-1)!;
createRoot(document.querySelector('main')!).render(
  <>{location.pathname.startsWith('/ai/agents/') ? <AgentLayout><AgentProfile agentId={id} /></AgentLayout> : <ProjectDetailPage />}<ToastContainer />{createPortal(<PanelRoot />, document.body)}</>,
);
