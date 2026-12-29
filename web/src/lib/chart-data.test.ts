import { describe, expect, it } from 'vitest';
import type { Candle } from '@core/klines';
import {
  indexToTime,
  movingAverage,
  pricePrecision,
  summarize,
  summaryDays,
  timeToIndex,
} from './chart-data';

const HOUR = 3600000;
const candle = (openTime: number, open: string, close = open): Candle => ({
  openTime,
  open,
  close,
  high: String(Number(open) + 5),
  low: String(Number(open) - 5),
  volume: '2',
  closeTime: openTime + HOUR - 1,
  quoteAssetVolume: '0',
  trades: 1,
  takerBaseAssetVolume: '0',
  takerQuoteAssetVolume: '0',
  ignored: '0',
});
// A two-hour outage follows the second candle.
const candles = [0, 1, 4, 5].map((h) => candle(h * HOUR, String(10 + h)));

describe('chart data', () => {
  it.each([
    [-2, -2],
    [0, 0],
    [1, 1],
    [2.5, 1.5],
    [4, 2],
    [7, 5],
  ])('places hour %d at index %d, and back', (hour, index) => {
    expect(timeToIndex(candles, '1h', hour * HOUR)).toBeCloseTo(index);
    expect(indexToTime(candles, '1h', index)).toBeCloseTo(hour * HOUR);
  });

  it('summarizes the visible candles only', () => {
    expect(summarize(candles, 0.4, 2.9)).toEqual({
      from: HOUR,
      to: 4 * HOUR,
      change: (14 - 11) / 11,
      high: 19,
      low: 6,
      volume: 4,
    });
    expect(summarize(candles, 8, 12)).toBeUndefined();
    expect(summaryDays(summarize(candles, 0, 3)!)).toEqual({
      start: 0,
      end: 24 * HOUR,
    });
  });

  it('keeps the sign of a change between negative prices', () => {
    const premium = [candle(0, '-2'), candle(HOUR, '-1')];
    expect(summarize(premium, 0, 1)?.change).toBe(0.5);
  });

  it('reads the precision and averages closes', () => {
    expect(pricePrecision([candle(0, '0.03207000')])).toBe(5);
    expect(pricePrecision([candle(0, '48330.11152174')])).toBe(2);
    expect(movingAverage(candles, 2)).toEqual([
      { index: 1, value: 10.5 },
      { index: 2, value: 12.5 },
      { index: 3, value: 14.5 },
    ]);
  });
});
