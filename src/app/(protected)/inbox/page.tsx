'use client';

import { Header } from '@/components/layout/Header';
import { InboxView } from '@/components/inbox/InboxView';

/** Who may open it is the segment's layout's call (module on, an inbox to read). */
export default function InboxPage() {
  return (
    // A full-height column: the inbox fills what the header leaves, with the
    // same gap below it as at its sides. Below lg an open email takes the
    // whole page (InboxView marks its card with data-email-open).
    <div className="group/inbox animate-fadeIn flex h-dvh flex-col">
      <div className="max-lg:group-has-data-email-open/inbox:hidden">
        <Header title="Inbox" subtitle="Review incoming mail and see which messages need a reply." />
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-4 pb-4 pt-4 max-lg:group-has-data-email-open/inbox:p-0 lg:px-6 lg:pb-6">
        <InboxView />
      </div>
    </div>
  );
}
