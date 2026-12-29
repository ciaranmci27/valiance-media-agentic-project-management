import type { Viewport } from 'next';
import { BrowserBars } from '@/components/layout/BrowserBars';
import { ProtectedShell } from './shell';

// The workspace paints behind the cutout. Leave public pages and the portal
// on the browser's default inset viewport.
export const viewport: Viewport = { viewportFit: 'cover' };

export const dynamic = 'force-dynamic';

export default function ProtectedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <ProtectedShell>{children}</ProtectedShell>
      {/* The page's colour at the status bar, through boot and navigation. A tablet's open drawer puts its own there (Sidebar). */}
      <div className="app-top-edge lg:hidden" aria-hidden="true" />
      <BrowserBars />
    </>
  );
}
