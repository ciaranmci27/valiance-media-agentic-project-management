'use client';

import { Suspense, lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { notFound, useParams, useSearchParams } from 'next/navigation';
import { Header, HeaderBack } from '@/components/layout/Header';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { FROM_SETUP_PARAM, GUIDES, needsGuideWorkspace, findGuide, guideBack } from '@/components/guides/registry';
import { useGuideWorkspace } from '@/components/guides/use-guide-workspace';
import { EmptyState } from '@/components/ui/EmptyState';
import { useAuth } from '@/lib/auth-context';

/** One lazy component per guide, made once at load, so a render never makes a new one. */
const BODIES: Record<string, LazyExoticComponent<ComponentType>> = Object.fromEntries(GUIDES.map((guide) => [guide.slug, lazy(guide.load)]));

/**
 * A guide (/guides/<slug>, registry.ts). A guide this person may not read,
 * or one that does not exist, is the app's not-found: the same answer, so
 * the address says nothing about what the workspace has. Its way back is the
 * page that links it (the guide's `home`, or the wizard it was opened from).
 */
export default function GuideRoute() {
  // Back reads the URL's ?from=, which needs a Suspense boundary.
  return (
    <Suspense fallback={<GuideSkeleton />}>
      <Guide />
    </Suspense>
  );
}

function Guide() {
  const params = useParams<{ slug: string }>();
  const from = useSearchParams().get(FROM_SETUP_PARAM);
  const { access, loading } = useAuth();
  const { ready, workspace, failed, reload } = useGuideWorkspace(needsGuideWorkspace(access, params.slug ?? ''));
  if (loading || !access || !ready) return <GuideSkeleton />;
  if (failed) return <EmptyState variant="error" title="Couldn’t load the guide" description="Check your connection and try again." onRetry={reload} />;
  const guide = findGuide(params.slug ?? '', access, workspace);
  if (!guide) notFound();
  const Body = BODIES[guide.slug];
  // Opened from a setup wizard's first step: Back returns there; else to the page that links it.
  const home = guideBack(guide, from);
  const back = <HeaderBack href={home.href}>{home.label}</HeaderBack>;

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header wrapTitle title={guide.title} subtitle={guide.summary} back={back} />
      <div className="p-4 lg:p-6">
        <Suspense fallback={<GuideSkeleton />}>
          <Body />
        </Suspense>
      </div>
    </div>
  );
}

function GuideSkeleton() {
  return (
    <Skeleton label="Loading the guide" className="space-y-6 lg:ml-[calc(13rem+1.5rem)] lg:max-w-[880px]">
      <Bone className="h-36 w-full rounded-xl" />
      <Bone className="h-48 w-full rounded-xl" />
    </Skeleton>
  );
}
