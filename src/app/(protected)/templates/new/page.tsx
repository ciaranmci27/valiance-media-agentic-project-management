'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { canWriteSomeTemplate } from '@/lib/template-ui';
import { NoTemplateAccess } from '@/components/templates/NoTemplateAccess';
import { STARTERS } from '@/components/templates/starters';
import { NewTemplatePage } from '@/components/templates/editor/TemplatePage';
import { NewFromSection } from '@/components/templates/editor/NewFromSection';

export default function Page() {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  if (!isDemoMode && !canWriteSomeTemplate(access)) return <NoTemplateAccess writing />;
  return <Suspense fallback={null}><New /></Suspense>;
}

/** Blank, from a starter (?starter=) or from a section (?project= and ?section=). */
function New() {
  const params = useSearchParams();
  const project = params.get('project');
  const section = params.get('section');
  const starter = params.get('starter');
  if (project && section) return <NewFromSection key={section} projectId={project} sectionId={section} />;
  return <NewTemplatePage key={starter ?? 'blank'} starter={STARTERS.find((s) => s.id === starter)?.draft ?? null} projectId={project} />;
}
