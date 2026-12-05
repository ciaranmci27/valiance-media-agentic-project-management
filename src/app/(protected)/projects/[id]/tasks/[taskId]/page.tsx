import { permanentRedirect } from 'next/navigation';
import { taskPath } from '@/lib/task-path';

/**
 * The old task page address (/projects/<pid>/tasks/<id>): a task's page is
 * /tasks/<id> now, whatever project it is in, so this moves there for good.
 */
export default async function OldTaskPage({ params }: { params: Promise<{ id: string; taskId: string }> }) {
  const { taskId } = await params;
  permanentRedirect(taskPath(encodeURIComponent(taskId)));
}
