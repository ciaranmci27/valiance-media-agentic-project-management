import { redirect } from 'next/navigation';

/**
 * The old per-project agent page. Old links land on the project, whose
 * Overview names its agents and opens each one's setup.
 */
export default async function AgentProjectRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/projects/${encodeURIComponent(id)}?tab=overview`);
}
