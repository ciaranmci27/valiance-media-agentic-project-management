'use client';

import { EmailSubpage } from '@/components/settings/email/EmailSubpage';
import { YourAddressesSection } from '@/components/settings/email/YourAddressesSection';

export default function EmailAddressesPage() {
  return (
    <EmailSubpage title="Addresses and projects" need="inbox">
      <YourAddressesSection />
    </EmailSubpage>
  );
}
