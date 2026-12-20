'use client';

import { EmailSubpage } from '@/components/settings/email/EmailSubpage';
import { ReceivingSetup } from '@/components/settings/email/ReceivingSetup';

export default function EmailReceivingPage() {
  return (
    <EmailSubpage need="receiving">
      <div id="receiving" className="scroll-mt-6">
        <ReceivingSetup />
      </div>
    </EmailSubpage>
  );
}
