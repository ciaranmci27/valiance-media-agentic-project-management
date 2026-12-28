'use client';

import { Suspense } from 'react';
import { useParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { canSeeTemplates } from '@/lib/template-ui';
import { NoTemplateAccess } from '@/components/templates/NoTemplateAccess';
import { TemplatePage } from '@/components/templates/editor/TemplatePage';

export default function Page() {
  const { access } = useAuth();
  const { id } = useParams<{ id: string }>();
  if (!canSeeTemplates(access)) return <NoTemplateAccess />;
  return <Suspense fallback={null}><TemplatePage templateId={id} /></Suspense>;
}
