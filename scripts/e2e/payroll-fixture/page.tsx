import { createRoot } from 'react-dom/client';
import { PayrollPanel } from '@/components/finances/PayrollPanel';
import { ToastContainer } from '@/components/ui/Toast';
import { projects, team } from './providers';

createRoot(document.querySelector('main')!).render(
  <><div className="mx-auto max-w-6xl p-4 lg:p-6"><PayrollPanel team={team} projects={projects} /></div><ToastContainer /></>,
);
