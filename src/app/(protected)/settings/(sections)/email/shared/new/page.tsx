'use client';

import { Suspense } from 'react';
import { EmailSubpage } from '@/components/settings/email/EmailSubpage';
import { NewSharedInboxWizard } from '@/components/settings/email/NewSharedInboxWizard';

export default function NewSharedInboxPage() {
  return (
    <EmailSubpage title="New shared inbox" need="inbox">
      {/* The wizard keeps its inbox and step in the URL (?inbox=&step=), which needs a Suspense boundary. */}
      <Suspense fallback={null}>
        <NewSharedInboxWizard />
      </Suspense>
    </EmailSubpage>
  );
}
