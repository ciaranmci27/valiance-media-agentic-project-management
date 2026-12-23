'use client';

import { useInstantSave } from '@/components/ui/useInstantSave';
import { useState } from 'react';
import { Globe } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { TimeZoneSelect } from '@/components/ui/TimeZoneSelect';
import { Button } from '@/components/ui/Button';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { browserTimeZone, profileTimeZone } from '@/lib/time-zone';
import { timeZoneChoice } from '@/lib/time-zone-labels';

/**
 * The member's time zone, shown as a city and its offset ("Phoenix, UTC-7")
 * and searched by city, region, the zone's long name or the offset: the one
 * the app shows times in and saves repeats and schedules in (lib/time-zone).
 * Picking one saves it at once. Until it is set, the browser's zone stands
 * in, and the first sign-in saves it.
 */
export function TimezoneSection() {
  const { team, updateTeamMember } = useApp();
  const { teamMemberId } = useAuth();
  const currentMember = team.find((m) => m.id === teamMemberId);

  const choices = useInstantSave<string>('my-profile');
  const timezone = choices.value('timezone', currentMember?.timezone || 'UTC');
  const [now] = useState(() => Date.now());
  const [retry, setRetry] = useState<string | null>(null);

  // Not chosen yet: the app uses the browser's zone meanwhile (profileTimeZone).
  const unset = !!currentMember && !choices.saving('timezone') && profileTimeZone(currentMember) !== currentMember.timezone;

  const choose = async (zone: string) => {
    if (!teamMemberId || (zone === timezone && !unset)) return;
    setRetry(null);
    if (!await choices.save('timezone', zone, () => updateTeamMember(teamMemberId, { timezone: zone, timezone_set: true }))) setRetry(zone);
  };

  const browser = timeZoneChoice(browserTimeZone(), now);

  return (
    <section id="timezone" className="glass-card h-full rounded-xl p-4 lg:p-5 scroll-mt-6">
      <SettingsSectionHeader
        icon={Globe}
        title="Time zone"
        description="Times across the app show in this zone, and repeats and schedules you set run in it."
      />
      <div>
        <TimeZoneSelect
          ariaLabel="Time zone"
          disabled={!currentMember}
          value={unset ? undefined : timezone}
          onChange={choose}
          placeholder="Search a city or offset, like UTC-7"
          emptyText="No time zone matches. Try a city or an offset like UTC+2."
        />
        {retry && retry !== timezone && (
          <Button className="mt-2" size="sm" variant="secondary" onClick={() => void choose(retry)}>
            Retry {timeZoneChoice(retry, now).label}
          </Button>
        )}
        {unset && (
          <p role="status" className="mt-2 text-xs text-amber-300">
            Not set yet, so times show in your browser&apos;s zone, {browser.label}. Pick yours to keep it on every device.
          </p>
        )}
      </div>
    </section>
  );
}
