'use client';

import { useEffect, useState } from 'react';
import { useDemo } from '@/lib/demo-context';
import { PROJECT_SECTION_LABEL } from '@/lib/project-sections';
import { toast } from '@/components/ui/Toast';
import { clearTrashNotice, peekTrashNotice, restoreProjectSection, writeError } from './project-section-actions';

/** A section just moved to Trash from its page: one line with Undo. */
export function SectionTrashNotice({ projectId }: { projectId: string }) {
  const { isDemoMode } = useDemo();
  const [trashed, setTrashed] = useState(() => peekTrashNotice(projectId));
  const [undoing, setUndoing] = useState(false);
  useEffect(() => { if (trashed) clearTrashNotice(trashed.id); }, [trashed]);
  if (!trashed) return null;

  const undo = async () => {
    setUndoing(true);
    try {
      await restoreProjectSection(projectId, trashed.id, isDemoMode);
      setTrashed(null);
    } catch (error) {
      toast('error', writeError(error, `Couldn't restore the ${PROJECT_SECTION_LABEL.lower}`));
    } finally {
      setUndoing(false);
    }
  };

  return (
    <p role="status" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-white/[0.04] px-4 py-2.5 text-sm text-zinc-300">
      <span className="min-w-0 break-words">Moved {trashed.name} to Trash.</span>
      <button
        type="button"
        onClick={() => void undo()}
        disabled={undoing}
        className="font-medium text-brand-300 hover:text-brand-200 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 rounded"
      >
        {undoing ? 'Restoring' : 'Undo'}
      </button>
    </p>
  );
}
