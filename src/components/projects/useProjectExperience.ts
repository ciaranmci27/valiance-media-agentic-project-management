'use client';

import { useRef, useState } from 'react';
import type { Project } from '@/lib/types';
import { projectAccessTables } from '@/lib/agent-read-scope';
import { afterProjectIntent } from '@/lib/route-loading';
import { projectOverviewReads, useIntent, useProjectReadAccess } from '@/lib/reads';
import { workspaceApi } from '@/lib/agent-workspace';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { presets, emptyExperience, experienceWriteSchema, publishExperience, type ExperienceData, type ExperienceWrite } from '@/lib/project-experience';
import { invalidateTables, setReadData, useRead, warmReads, type Read } from '@/lib/query-cache';
import { toast } from '@/components/ui/Toast';

const url = '/api/workspace/project-experience';
const tables = ['project_experience'];

// The demo is isolated in memory and resets on reload, like its tasks.
const demo = new Map<string, ExperienceData>();
function sample(member: string, project?: string): ExperienceData {
  // The sample team has chosen sections. Unconfigured installations keep their own opening behavior.
  const root = demo.get(member) ?? publishExperience(emptyExperience(),
    { scope: 'workspace', revision: 0, defaults: presets.list, apply: 'all' }, '2026-01-01T00:00:00Z');
  const result = (project && demo.get(member + '/' + project)) || emptyExperience();
  const overrides = [...demo].filter(([key, data]) => key.startsWith(member + '/') && data.project.settings.start)
    .map(([key]) => key.slice(member.length + 1));
  return { ...result, workspace: root.workspace, overrides };
}

function experienceRead(isDemoMode: boolean, member: string, role: string | undefined, projectId?: string | null): Read<ExperienceData> {
  return {
    key: JSON.stringify(['project-experience', isDemoMode, member, role, projectId]),
    tables, discardOn: projectAccessTables,
    load: () => isDemoMode ? Promise.resolve(sample(member, projectId ?? undefined))
      : workspaceApi<ExperienceData>(projectId ? url + '?projectId=' + encodeURIComponent(projectId) : url),
  };
}

// Warm one intended destination. Scanning a list or opening an unrelated
// page should never start the whole workspace's project reports.
export function useProjectIntent() {
  const { teamMemberId, access } = useAuth();
  const can = useProjectReadAccess();
  const intent = useIntent(access);
  return (project: Pick<Project, 'id' | 'created_at' | 'is_home'>) => intent(() => {
    if (!teamMemberId || access?.status !== 'active' || document.hidden) return;
    const read = experienceRead(can.isDemo, teamMemberId, access.role, project.id);
    void afterProjectIntent(read, project.created_at ?? '', () => {
      warmReads(projectOverviewReads(project.id, { ...can, invoices: can.invoices && !project.is_home }));
    });
  });
}

export function useProjectExperience(projectId?: string | null) {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const member = teamMemberId ?? '';
  const read = experienceRead(isDemoMode, member, access?.role, projectId);
  const state = useRead(member && projectId !== null ? read : null);

  /** The saved answer, or false when it was not saved. */
  async function save(write: ExperienceWrite): Promise<ExperienceData | false> {
    if (!state.data?.ready || pending.current) return false;
    const parsed = experienceWriteSchema.safeParse(write);
    if (!parsed.success || (write.scope === 'workspace' ? projectId : projectId !== write.projectId)) {
      toast('error', 'Check the view settings and try again.');
      return false;
    }
    pending.current = true;
    setSaving(true);
    try {
      let next: ExperienceData;
      if (isDemoMode) {
        const result = publishExperience(sample(member, projectId ?? undefined), parsed.data, new Date().toISOString());
        demo.set(projectId ? member + '/' + projectId : member, result);
        next = sample(member, projectId ?? undefined);
      } else {
        next = await workspaceApi<ExperienceData>(url, { method: 'PUT', body: parsed.data });
      }
      invalidateTables(tables);
      setReadData(read, () => next);
      return next;
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save the project view.');
      state.reload();
      return false;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return { ...state, saving, save };
}
