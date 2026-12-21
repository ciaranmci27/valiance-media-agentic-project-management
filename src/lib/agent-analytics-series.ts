import { costLabel, type MetricKey, type Sums, type TileState } from './agent-analytics-model';
import { toDateKey } from './finance/vesting';
import { startOfWeek } from './region';

export type Granularity = 'day' | 'week' | 'month';

/** Compare the same visible calendar days. Usage has no one-to-one link to a run or a chat. */
export function usageDaysWithoutRuns(daily: ReadonlyMap<MetricKey, number[]> | null, incomplete = false): number {
  if (incomplete) return 0;
  const tokens = daily?.get('tokens');
  const runs = daily?.get('runs');
  const replies = daily?.get('replies');
  if (!tokens || !runs || tokens.length !== runs.length || (replies && replies.length !== runs.length)) return 0;
  return tokens.reduce((days, value, i) => days + (value > 0 && runs[i] === 0 && !replies?.[i] ? 1 : 0), 0);
}

// Only usage and delivery events carry labels. A filter cannot turn an
// unlabelled run, task, question or time entry into a measured zero.
const LABELLED: readonly MetricKey[] = ['prs', 'tokens', 'cost', 'incidents', 'blocked'];
export function reportMetrics(tiles: TileState[], underLabel: boolean): TileState[] {
  return underLabel ? tiles.filter(tile => LABELLED.includes(tile.key)) : tiles;
}

/** Both the percentage and the chart must be able to compare the same measure. */
export function canCompareMetric(key: MetricKey, comparable: readonly MetricKey[], current: Sums, previous?: Sums) {
  if (!previous || !comparable.includes(key)) return false;
  return key !== 'cost' || (costLabel(current).kind === 'priced' && costLabel(previous).kind === 'priced');
}

function bucketOf(day: string, granularity: Granularity) {
  if (granularity === 'day') return day;
  if (granularity === 'month') return day.slice(0, 7);
  const [y, m, d] = day.split('-').map(Number);
  return toDateKey(startOfWeek(new Date(y, m - 1, d)));
}

interface Bucket {
  start: string;
  end: string;
  value: number | null;
  partial: boolean;
  previous?: { start: string; end: string; value: number };
}

/**
 * Pair calendar days before grouping. A clipped week or month compares with
 * the same number of days, including across leap years and clock changes.
 * A day with only unpriced usage is a gap. A quiet day is a measured zero.
 */
export function periodBuckets(
  granularity: Granularity,
  days: string[],
  values: number[],
  previous?: { days: string[]; values: number[] },
  unpriced?: ReadonlySet<string>,
): Bucket[] {
  if (values.length !== days.length) return [];
  const prior = previous?.days.length === days.length && previous.values.length === days.length ? previous : undefined;
  const result: Bucket[] = [];
  for (let i = 0; i < days.length;) {
    const key = bucketOf(days[i], granularity);
    const first = i;
    let sum = 0;
    let reference = 0;
    let partial = false;
    do {
      sum += values[i];
      if (prior) reference += prior.values[i];
      if (unpriced?.has(days[i])) partial = true;
      i++;
    } while (i < days.length && bucketOf(days[i], granularity) === key);
    result.push({
      start: days[first], end: days[i - 1], value: partial && sum === 0 ? null : sum, partial,
      previous: prior && { start: prior.days[first], end: prior.days[i - 1], value: reference },
    });
  }
  return result;
}
