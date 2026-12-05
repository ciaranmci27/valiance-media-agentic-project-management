'use client';

import { EmailSubpage } from '@/components/settings/email/EmailSubpage';
import { EmailHandlerSection } from '@/components/settings/email/EmailHandlerSection';

export default function EmailHandlerPage() {
  return (
    <EmailSubpage title="Team inboxes" need="inbox">
      <EmailHandlerSection />
    </EmailSubpage>
  );
}
