'use client';

import { useState } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';

export function DataReadError({ title, onRetry }: { title: string; onRetry: () => Promise<void> }) {
  const [retrying, setRetrying] = useState(false);

  const retry = async () => {
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };

  return <EmptyState framed variant="error" title={title} onRetry={retry} retrying={retrying} />;
}
