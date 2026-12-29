import type { Candle } from '@core/klines';
import { approximateMs, DAY, startOfDay } from './time';
import type { BinanceInterval } from '@core/types';
import { decimals } from './number';

/** Positions on the time axis are candle indices, extended past both ends at the interval's pace. */
export function timeToIndex(
  candles: Candle[],
  interval: BinanceInterval,
  time: number,
): number {
  if (!candles.length) return 0;
  const step = approximateMs(interval);
  const first = candles[0].openTime;
  const last = candles[candles.length - 1].openTime;
  if (time <= first) return (time - first) / step;
  if (time >= last) return candles.length - 1 + (time - last) / step;
  let low = 0;
  let high = candles.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (candles[middle].openTime <= time) low = middle;
    else high = middle;
  }
  const from = candles[low].openTime;
  return low + (time - from) / (candles[high].openTime - from);
}
export function indexToTime(
  candles: Candle[],
  interval: BinanceInterval,
  index: number,
): number {
  if (!candles.length) return 0;
  const step = approximateMs(interval);
  const lastIndex = candles.length - 1;
  if (index <= 0) return candles[0].openTime + index * step;
  if (index >= lastIndex)
    return candles[lastIndex].openTime + (index - lastIndex) * step;
  const low = Math.floor(index);
  const from = candles[low].openTime;
  return from + (index - low) * (candles[low + 1].openTime - from);
}

export interface RangeSummary {
  from: number;
  to: number;
  change: number;
  high: number;
  low: number;
  volume?: number;
}
/** Summary of the candles whose indices fall in [from, to]. */
export function summarize(
  candles: Candle[],
  from: number,
  to: number,
): RangeSummary | undefined {
  const start = Math.max(0, Math.ceil(from));
  const end = Math.min(candles.length - 1, Math.floor(to));
  if (start > end) return undefined;
  let high = -Infinity;
  let low = Infinity;
  let volume: number | undefined;
  for (let i = start; i <= end; i++) {
    const candle = candles[i];
    high = Math.max(high, Number(candle.high));
    low = Math.min(low, Number(candle.low));
    if ('volume' in candle) volume = (volume ?? 0) + Number(candle.volume);
  }
  const open = Number(candles[start].open);
  return {
    from: candles[start].openTime,
    to: candles[end].openTime,
    // Relative to the size of the open: premium prices can be negative.
    change: open ? (Number(candles[end].close) - open) / Math.abs(open) : 0,
    high,
    low,
    volume,
  };
}

/** Whole UTC days that contain every candle of a summary. */
export const summaryDays = ({ from, to }: RangeSummary) => ({
  start: startOfDay(from),
  end: startOfDay(to) + DAY,
});

/** Decimals to display: index prices come with eight, noise on anything above a dollar. */
export function pricePrecision(candles: Candle[]): number {
  let precision = 0;
  let highest = 0;
  for (const candle of candles.slice(-300)) {
    highest = Math.max(highest, Math.abs(Number(candle.high)));
    for (const value of [candle.open, candle.high, candle.low, candle.close])
      precision = Math.max(precision, decimals(value));
  }
  const digits = Math.floor(highest).toString().length;
  return Math.min(precision, highest >= 1 ? Math.max(2, 6 - digits) : 8);
}

export function movingAverage(
  candles: Candle[],
  length: number,
): { index: number; value: number }[] {
  const points = [];
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += Number(candles[i].close);
    if (i >= length) sum -= Number(candles[i - length].close);
    if (i >= length - 1) points.push({ index: i, value: sum / length });
  }
  return points;
}
