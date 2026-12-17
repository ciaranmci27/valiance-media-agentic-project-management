import type { Viewport } from 'next';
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
      {/* Keep the same status bar surface through boot, navigation and drawer transitions. */}
      <div className="app-top-edge lg:hidden" aria-hidden="true" />
    </>
  );
}
