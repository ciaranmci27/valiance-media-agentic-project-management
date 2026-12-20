'use client';

import { TimeSeriesChart, type TimePoint } from './TimeSeriesChart';

export interface LinePoint extends TimePoint {
  value: number;
}

/** Single-series trend. Bar and line reports share an axis, tooltip and keyboard controls. */
export function LineChart(props: {
  points: LinePoint[];
  format: (value: number) => string;
  unit: string;
  label: string;
  empty?: string;
  loading?: boolean;
}) {
  return <TimeSeriesChart {...props} />;
}
