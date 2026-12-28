import '@/instrumentation-client';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { NewTemplatePage, TemplatePage } from '@/components/templates/editor/TemplatePage';
import { TemplateGroupPage } from '@/components/templates/TemplateGroupPage';
import { guardHistory, leaveHistory } from '@/lib/history-guard';
import { setAppTimeZone } from '@/lib/time-zone';
import { PanelRoot } from '@/components/ui/panel-stack';
import { ToastContainer } from '@/components/ui/Toast';

setAppTimeZone('America/Phoenix');
// The app follows Back as Next does: from a listener added when it starts, before any page's own.
const followed: string[] = [];
// A second form with edits, on top of the page's own.
const asked: number[] = [];
Object.assign(window, { followed, asked, formOnTop: (address?: boolean) => { guardHistory('top', (by) => asked.push(by), address); }, discardOnTop: () => leaveHistory('top', asked.at(-1)!) });
window.addEventListener('popstate', () => followed.push(location.pathname));
const id = location.pathname.split('/').at(-1)!;
// A link away, as the sidebar and the page's own back link are.
createRoot(document.querySelector('main')!).render(
  <>
    <nav className="px-6 pt-2 text-xs text-zinc-400"><a href="/projects">Projects</a></nav>
    {location.pathname.startsWith('/templates/groups/') ? <TemplateGroupPage groupId={id} /> : id === 'new' ? <NewTemplatePage starter={null} projectId={null} /> : <TemplatePage templateId={id} />}
    <ToastContainer />{createPortal(<PanelRoot />, document.body)}
  </>,
);
