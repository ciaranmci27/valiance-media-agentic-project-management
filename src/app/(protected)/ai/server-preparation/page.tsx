import { ServerPreparation } from '@/components/ai/assistant/ServerHandoff';
import { Header } from '@/components/layout/Header';
import { ModulePage } from '@/components/modules/ModuleGate';

export default async function PreparationPage({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const { id } = await searchParams;
  return (
    <ModulePage module="agents">
      <Header title="AI server preparation" subtitle="Prepare the computer that will run your team’s agents." />
      <div className="p-4 lg:p-6">
        <ServerPreparation id={typeof id === 'string' ? id : ''} />
      </div>
    </ModulePage>
  );
}
