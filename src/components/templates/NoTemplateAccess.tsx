import { LayoutTemplate } from 'lucide-react';
import { Header } from '@/components/layout/Header';
import { EmptyState } from '@/components/ui/EmptyState';

/** The Templates pages for someone who neither uses nor writes templates; writing: the new template page, for someone who only uses them. */
export function NoTemplateAccess({ writing = false }: { writing?: boolean }) {
  return (
    <div className="min-h-screen">
      <Header title="Templates" subtitle="Work you do again and again, ready to start." />
      <div className="px-4 pt-5 lg:px-6">
        <EmptyState framed icon={<LayoutTemplate />} title={writing ? 'You can use templates, not make them' : 'Templates are not on for you'}
          description={writing ? 'Making one needs permission to manage templates or the project. Ask an admin for it.' : 'Using one needs permission to create tasks. Ask an admin for it.'} />
      </div>
    </div>
  );
}
