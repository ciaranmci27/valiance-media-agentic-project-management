'use client';

import { EmailSubpage } from '@/components/settings/email/EmailSubpage';
import { MyInboxPage } from '@/components/settings/email/MyInboxPage';

export default function YourInboxPage() {
  return (
    <EmailSubpage title="My inbox" need="mine">
      <MyInboxPage />
    </EmailSubpage>
  );
}
