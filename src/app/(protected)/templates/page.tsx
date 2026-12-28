'use client';

import { Suspense } from 'react';
import { useAuth } from '@/lib/auth-context';
import { canSeeTemplates } from '@/lib/template-ui';
import { TemplatesPage } from '@/components/templates/TemplatesPage';
import { NoTemplateAccess } from '@/components/templates/NoTemplateAccess';

export default function Page() {
  const { access } = useAuth();
  if (!canSeeTemplates(access)) return <NoTemplateAccess />;
  // The filters and a linked schedule come from the address.
  return <Suspense fallback={null}><TemplatesPage /></Suspense>;
}
