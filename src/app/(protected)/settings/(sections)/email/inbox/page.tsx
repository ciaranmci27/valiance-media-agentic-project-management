'use client';

import { EmailSubpage } from '@/components/settings/email/EmailSubpage';
import { MyInboxPage } from '@/components/settings/email/MyInboxPage';

export default function YourInboxPage() {
  return (
    <EmailSubpage title="Your inbox" need="mine">
      <MyInboxPage />
    </EmailSubpage>
  );
}
