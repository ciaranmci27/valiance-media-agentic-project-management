'use client';

import { Suspense } from 'react';
import { ModulePage } from '@/components/modules/ModuleGate';
import { ChatsPage } from '@/components/chat/ChatsPage';

/** AI > Chats: every conversation with your assistant and company agents (lib/chat/app.ts). */
export default function AiChatPage() {
  // The open chat is the URL's ?agent=, which needs a Suspense boundary.
  return (
    <ModulePage module="agents">
      <Suspense fallback={null}>
        <ChatsPage />
      </Suspense>
    </ModulePage>
  );
}
