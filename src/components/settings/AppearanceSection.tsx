'use client';

import { useInstantSave } from '@/components/ui/useInstantSave';
import { useRef } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { applySystemTheme, applyTheme } from '@/lib/theme';
import { SubNav } from '@/components/ui/Tabs';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';

/** The account's theme: system, light or dark, synced across devices. */
export function AppearanceSection() {
  const { team, updateTeamMember } = useApp();
  const { teamMemberId } = useAuth();
  const currentMember = team.find((m) => m.id === teamMemberId);

  const savedTheme = currentMember?.theme_preference ?? 'system';
  const choices = useInstantSave<'system' | 'light' | 'dark'>('my-profile');
  const themeChoice = choices.value('theme', savedTheme);
  const latest = useRef(savedTheme);

  const handleThemeChange = async (choice: 'system' | 'light' | 'dark') => {
    if (!teamMemberId || choice === themeChoice) return;
    latest.current = choice;
    if (choice === 'system') applySystemTheme();
    else applyTheme(choice);
    const saved = await choices.save('theme', choice, () => updateTeamMember(teamMemberId, { theme_preference: choice === 'system' ? null : choice }));
    if (saved || latest.current !== choice) return;
    if (themeChoice === 'system') applySystemTheme();
    else applyTheme(themeChoice);
  };

  return (
    <section id="appearance" className="glass-card h-full rounded-xl p-4 lg:p-5 scroll-mt-6">
      <SettingsSectionHeader icon={Sun} title="Appearance" description="How the app looks for you, on every device you sign in on." />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-zinc-200">Theme</p>
          <p className="mt-0.5 text-xs text-zinc-400">System follows your device&apos;s light or dark setting.</p>
        </div>
        <fieldset disabled={!currentMember} className="min-w-0">
          <SubNav
            label="Theme"
            active={themeChoice}
            onChange={handleThemeChange}
            items={[
              { key: 'system', label: 'System', icon: Monitor },
              { key: 'light', label: 'Light', icon: Sun },
              { key: 'dark', label: 'Dark', icon: Moon },
            ]}
          />
        </fieldset>
      </div>
    </section>
  );
}
