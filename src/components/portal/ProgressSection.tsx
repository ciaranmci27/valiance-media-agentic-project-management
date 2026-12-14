'use client';

import { useId, type CSSProperties } from 'react';
import type { PortalData } from '@/lib/types';
import { SectionCard, SectionHeader } from './SectionHeader';
import { formatDay } from './format';

const RING = 112;
const STROKE = 6;
const RADIUS = (RING - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function ProgressRing({ percent }: { percent: number }) {
  // useId can contain characters SVG url() references choke on.
  const gradientId = `vm-ring-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const clamped = Math.max(0, Math.min(100, percent));
  const offset = CIRCUMFERENCE - (clamped / 100) * CIRCUMFERENCE;

  return (
    <div className="relative h-28 w-28 shrink-0">
      <svg width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} className="-rotate-90" aria-hidden="true">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--vm-teal-300)" />
            <stop offset="100%" stopColor="var(--vm-teal-200)" />
          </linearGradient>
        </defs>
        <circle cx={RING / 2} cy={RING / 2} r={RADIUS} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={STROKE} />
        <circle
          cx={RING / 2}
          cy={RING / 2}
          r={RADIUS}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          className="vm-ring-fill"
          style={{ '--vm-ring-c': CIRCUMFERENCE, strokeDashoffset: offset } as CSSProperties}
        />
      </svg>
      <span
        role="img"
        aria-label={`${clamped} percent of schedule elapsed`}
        className="vm-stat absolute inset-0 flex items-center justify-center text-2xl"
      >
        {clamped}%
      </span>
    </div>
  );
}

function ScheduleDate({ label, date }: { label: string; date: string | null }) {
  return (
    <li className="vm-row flex items-center gap-3.5 py-3.5 first:pt-0 last:pb-0">
      <span className="min-w-0 flex-1 text-sm">{label}</span>
      <span className="vm-mono vm-soft shrink-0 text-sm">{date ? formatDay(date) : 'Unknown'}</span>
    </li>
  );
}

export function ProgressSection({
  project,
  progress,
}: {
  project: PortalData['project'];
  progress: PortalData['progress'];
}) {
  const completed = project.status === 'completed';
  const remaining = progress.days_remaining;
  const absDays = remaining == null ? 0 : Math.abs(remaining);
  const dayWord = absDays === 1 ? 'day' : 'days';

  return (
    <SectionCard sectionKey="show_progress">
      <SectionHeader
        title="Schedule elapsed"
        right={completed ? <span className="vm-chip vm-chip-teal">Completed</span> : undefined}
      />

      {/* A main-column card, so the ring and the dates sit side by side on a wide
          screen instead of leaving a long list stretched across it. */}
      <div className="flex flex-col gap-8 lg:flex-row lg:items-center lg:gap-12">
        <div className="flex items-center gap-6 lg:shrink-0">
          {progress.percent == null
            ? <span className="vm-stat text-lg">Unknown</span>
            : <ProgressRing percent={progress.percent} />}
          <div className="min-w-0 flex-1">
            {!completed && (progress.is_overdue ? (
              <>
                <span className="vm-chip vm-chip-error">Overdue</span>
                <p className="vm-faint mt-2 text-xs">{absDays} {dayWord} past the due date</p>
              </>
            ) : remaining != null ? (
              <p className="vm-mono text-base text-(--vm-copper-300)">
                {remaining === 0 ? 'Due today' : `${remaining} ${dayWord} left`}
              </p>
            ) : null)}
          </div>
        </div>

        <ul className="lg:ml-auto lg:w-[24rem]">
          <ScheduleDate label="Start date" date={project.start_date} />
          <ScheduleDate label="Due date" date={project.due_date} />
        </ul>
      </div>
    </SectionCard>
  );
}
