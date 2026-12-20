'use client';

import { useEffect, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import { Header } from '@/components/layout/Header';
import { useAuth } from '@/lib/auth-context';
import {
  DEFAULT_SETTINGS_HREF,
  SETTINGS_GROUPS,
  SETTINGS_SUBTITLE,
  movedSectionHref,
  settingsHrefForSection,
  useSettingsAccess,
} from '@/components/settings/settings-groups';
import { useOwnerUpdateSignal } from '@/components/settings/updates/use-owner-updates';
import { UpdateIndicator } from '@/components/settings/updates/UpdateIndicator';

/** Below lg the Settings menu is this page; from lg it sits beside every Settings page. */
const WIDE = '(min-width: 1024px)';

/**
 * /settings. On phones: the list of Settings pages, one row each, so no tab
 * row ever slides off the screen. On wider screens it opens Account, with the
 * menu beside it. Old links still land: /settings#<section> (email-inboxes,
 * say) opens the page that holds that section with the hash kept, so the page
 * scrolls to it. Done on the client because the hash never reaches the server.
 */
function watchDestination(notify: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener('change', notify);
  window.addEventListener('hashchange', notify);
  window.addEventListener('popstate', notify);
  return () => {
    query.removeEventListener('change', notify);
    window.removeEventListener('hashchange', notify);
    window.removeEventListener('popstate', notify);
  };
}

export default function SettingsIndexPage() {
  const router = useRouter();
  const { loading } = useAuth();
  const { movedSections } = useSettingsAccess();

  // Resolve old section links before showing the menu. Recheck on rotation
  // without an extra render or a flash of the phone menu on wider screens.
  const destination = useSyncExternalStore(watchDestination, () => {
    if (loading) return null;
    const { hash, search } = window.location;
    const id = hash.slice(1);
    const target = movedSectionHref('/settings', id, movedSections) ?? settingsHrefForSection(id);
    if (target) return target.includes('#') ? target : `${target}${search}${hash}`;
    return window.matchMedia(WIDE).matches ? `${DEFAULT_SETTINGS_HREF}${search}` : '';
  }, () => null);

  useEffect(() => {
    if (destination) router.replace(destination);
  }, [router, destination]);

  return destination === '' ? <SettingsList /> : null;
}

function SettingsList() {
  const { visibleGroups } = useSettingsAccess();
  const updateSignal = useOwnerUpdateSignal();
  const groups = SETTINGS_GROUPS.filter((g) => visibleGroups[g.key]);
  return (
    <div className="animate-fadeIn min-h-screen">
      <Header title="Settings" subtitle={SETTINGS_SUBTITLE} />
      <div className="p-4">
        <nav aria-label="Settings" className="glass-card rounded-xl">
          <ul className="divide-y divide-white/[0.06]">
            {groups.map((group) => (
              <li key={group.key}>
                <Link
                  href={group.href}
                  className="flex min-h-12 items-center gap-3 px-4 py-3 text-zinc-200 transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 first:rounded-t-xl last:rounded-b-xl"
                >
                  <group.icon size={18} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{group.label}</span>
                  {group.key === 'updates' && updateSignal && <UpdateIndicator signal={updateSignal} size={14} />}
                  <ChevronRight size={16} className="flex-shrink-0 text-zinc-500" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}
