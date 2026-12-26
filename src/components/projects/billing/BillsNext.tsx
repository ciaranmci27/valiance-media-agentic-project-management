'use client';

import { useEffect, useMemo, useState } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore } from '@/components/ui/ShowMore';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { createClient } from '@/lib/supabase/client';
import { fetchBillingForecast } from '@/lib/supabase/queries';
import { useRead } from '@/lib/query-cache';
import { projectForecastYearRead } from '@/lib/reads';
import type { BillingForecastItem, Project } from '@/lib/types';
import type { PlanDraft } from './billing-setup';
import { BillingForecastList } from './BillingForecastList';

const FIRST = 3;

/** What the window holds, saved or not: the forecast then answers for it rather than for the saved project. */
export type BillingPreview = Partial<PlanDraft> & Pick<Project, 'bills_client' | 'client_time_billing'>;

/** What bills next: the saved forecast, or a preview of the edits on screen. */
export function BillsNext({ projectId, today, preview, continues, currency }: {
  projectId: string;
  today: string;
  /** The choices as edited, while they differ from the saved ones. */
  preview: BillingPreview | null;
  /** Something bills with no end date. */
  continues: boolean;
  currency?: string;
}) {
  const saved = useRead(projectForecastYearRead(projectId, today));
  const [shown, setShown] = useState(FIRST);

  // Only a preview of the exact settings on screen shows.
  const [attempt, setAttempt] = useState(0);
  const key = preview ? JSON.stringify(preview) : null;
  const request = useMemo(() => ({ key, attempt }), [key, attempt]);
  const [answer, setAnswer] = useState<{ request: typeof request; items: BillingForecastItem[] | null }>();
  useEffect(() => {
    if (!request.key) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const until = new Date(`${today}T12:00:00`);
      until.setMonth(until.getMonth() + 12);
      fetchBillingForecast(createClient(), projectId, { until: until.toISOString().slice(0, 10), previewPlan: JSON.parse(request.key!) })
        .then((items) => { if (!cancelled) setAnswer({ request, items }); })
        .catch(() => { if (!cancelled) setAnswer({ request, items: null }); });
    }, 400);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [projectId, request, today]);

  const previewed = answer?.request === request ? answer.items : undefined;
  const items = preview ? previewed : saved.data;
  const failed = preview ? previewed === null : saved.failed || saved.refreshFailed;
  if (failed) {
    return (
      <EmptyState compact variant="error" title="Could not load what bills next"
        onRetry={preview ? () => setAttempt((n) => n + 1) : saved.reload} />
    );
  }
  if (!items) return <SkeletonRows label="Loading what bills next" rows={2} action />;
  return (
    <>
      <BillingForecastList
        items={items.slice(0, shown)}
        continues={continues && items.length > 0 && items.length <= shown}
        emptyText="Nothing is drafted in the next 12 months."
        currency={currency}
      />
      <ShowMore shown={Math.min(shown, items.length)} total={items.length} step={9} noun="drafts" onMore={() => setShown((n) => n + 9)} />
    </>
  );
}
