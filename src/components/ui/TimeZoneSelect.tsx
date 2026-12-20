'use client';

import { useMemo, useState } from 'react';
import { timeZoneChoice, timeZoneChoices, timeZoneKeywords, type TimeZoneChoice } from '@/lib/time-zone-labels';
import { Select, type SelectProps } from './inputs/Select';

function option(choice: TimeZoneChoice) {
  return {
    value: choice.id,
    label: choice.label,
    detail: [choice.longName, choice.region].filter(Boolean).join(' · ') || undefined,
    keywords: timeZoneKeywords(choice),
  };
}

/** Only format the saved zone on mount. Build the searchable directory once, on open. */
export function TimeZoneSelect(props: Omit<SelectProps, 'options' | 'searchable' | 'onOpen'>) {
  const [now] = useState(Date.now);
  const [ready, setReady] = useState(false);
  const directory = useMemo(() => ready ? timeZoneChoices(now).map(option) : [], [now, ready]);
  const { value } = props;
  const choices = useMemo(() => {
    if (!value || directory.some(item => item.value === value)) return directory;
    // Keep saved aliases and zones unknown to this browser.
    return [option(timeZoneChoice(value, now)), ...directory];
  }, [now, directory, value]);
  return <Select {...props} className={`min-w-0 ${props.className ?? ''}`} searchable options={choices} onOpen={() => setReady(true)} />;
}
