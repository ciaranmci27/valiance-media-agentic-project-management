import { createRoot } from 'react-dom/client';
import { InvoiceTotalsStrip } from '@/components/invoices/InvoiceTotalsStrip';
import { ProjectBillingCard } from '@/components/projects/billing/ProjectBillingCard';
import { PhoneTimer } from '@/components/time/OwnTimer';
import { TimeTrackingPanel } from '@/components/projects/TimeTrackingPanel';
import { ProjectsStep } from '@/components/welcome/steps/ProjectsStep';
import { setAppTimeZone } from '@/lib/time-zone';
import { ToastContainer } from '@/components/ui/Toast';

setAppTimeZone('America/Phoenix');
const has = (key: string) => new URLSearchParams(location.search).has(key);
const none = has('new') || has('off');
const totals = {
  received: none ? 0 : 89831, unpaid: none ? 0 : 4200, overdue: has('warn') ? 1200 : 0, drafts: has('mix') ? 1500 : 0,
  hours: { amount: none ? 0 : 5932, hours: none ? 0 : 61.8 }, fixedLeft: has('mix') ? 4000 : 0, notInvoiced: none ? 0 : has('mix') ? 11432 : 5932,
};
const budget = has('budget') && { label: 'Budget used', value: '78%', tone: 'warning' as const, context: '$15,600 of $20,000' };

const screen = location.pathname === '/welcome'
  ? <ProjectsStep onNext={() => { document.title = 'next'; }} onSkip={() => {}} onBack={() => {}} />
  : (location.pathname === '/timers' || location.pathname.startsWith('/projects/')) ? (
    <div className="-m-4 lg:m-0">
      <PhoneTimer />
    </div>
  ) : location.pathname === '/time' ? <TimeTrackingPanel projectId="sample" /> : <ProjectBillingCard projectId="sample" totals={(inCard) => (
    <InvoiceTotalsStrip flush={inCard} totals={totals} notInvoicedKnown={!has('reader')} excluded={has('foreign') ? 2 : 0} loading={has('loading')} extra={budget || null} />
  )} />;
createRoot(document.querySelector('main')!).render(
  <><div className="mx-auto max-w-6xl p-4 lg:p-6">{screen}</div><ToastContainer /></>,
);
