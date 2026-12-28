'use client';

import { useEffect, useMemo, useState } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore } from '@/components/ui/ShowMore';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { createClient } from '@/lib/supabase/client';
import { fetchBillingForecast } from '@/lib/supabase/queries';
import { forecastKey } from '@/lib/finance/billing-forecast';
import { useRead } from '@/lib/query-cache';
import { projectForecastYearRead } from '@/lib/reads';
import { appLocale } from '@/lib/region';
import type { BillingForecastItem, Project } from '@/lib/types';
import type { PlanDraft } from './billing-setup';
import { ForecastStatus, money } from './BillingForecastList';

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
  if (items.length === 0) return <p className="text-sm text-zinc-400">Nothing is drafted in the next 12 months.</p>;
  return (
    <div>
      <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
        {items.slice(0, shown).map((item, index) => <Draft key={`${forecastKey(item)}:${index}`} item={item} currency={item.currency || currency} />)}
      </ul>
      {continues && items.length <= shown && (
        <p className="border-t border-white/[0.06] pt-2.5 text-xs text-zinc-400">Continues with no end date.</p>
      )}
      <ShowMore shown={Math.min(shown, items.length)} total={items.length} step={9} noun="drafts"
        onMore={() => setShown((n) => n + 9)} divider className="-mb-2 px-0 pb-0 pt-2" />
    </div>
  );
}

/** One draft ahead: its date and total, then what it is made of. A status only when it is not simply upcoming. */
function Draft({ item, currency }: { item: BillingForecastItem; currency?: string | null }) {
  const [year, month, day] = item.date.split('-').map(Number);
  const date = new Date(year, month - 1, day).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric', year: 'numeric' });
  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm tabular-nums">
        <span className="font-medium text-white">{date}</span>
        {item.status !== 'upcoming' && <ForecastStatus status={item.status} />}
        {item.invoice_number && <span className="text-xs text-zinc-400">{item.invoice_number}</span>}
        <span className="ml-auto font-semibold text-white">
          {money(item.exact + item.estimated, currency)}
          {item.estimated > 0 && <span className="ml-1 text-xs font-normal text-zinc-400">est.</span>}
        </span>
      </div>
      <ul className="mt-1 space-y-0.5 text-xs text-zinc-400">
        {item.lines.map((line, index) => (
          <li key={index} className="flex items-start justify-between gap-3">
            <span className="min-w-0 break-words">{line.label}{line.note && <span className="block">{line.note}</span>}</span>
            {/* One line is the whole draft: its amount is the total above. */}
            {item.lines.length > 1 && <span className="shrink-0 tabular-nums">{line.estimated ? '~' : ''}{money(line.amount, currency)}</span>}
          </li>
        ))}
      </ul>
      {item.status === 'paused' && <p className="mt-1 text-xs text-zinc-400">Nothing is drafted until billing resumes.</p>}
    </li>
  );
}
