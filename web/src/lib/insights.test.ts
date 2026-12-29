import { describe, expect, it } from 'vitest';
import type { Candle } from '@core/klines';
import {
  dailyReturns,
  drawdown,
  histogram,
  monthlyReturns,
  quantile,
  rebase,
  weeklyActivity,
} from './insights';
import { DAY } from './time';

const candle = (openTime: number, open: number, close: number, volume = 1) =>
  ({
    openTime,
    open: String(open),
    close: String(close),
    high: '0',
    low: '0',
    volume: String(volume),
  }) as Candle;
const day = (year: number, month: number, date: number) =>
  Date.UTC(year, month - 1, date);

describe('insights', () => {
  it('chains monthly returns across years and skips months without candles', () => {
    const years = monthlyReturns([
      candle(day(2023, 11, 29), 100, 90),
      candle(day(2023, 11, 30), 90, 110),
      candle(day(2023, 12, 31), 110, 55),
      candle(day(2024, 2, 1), 55, 66),
      candle(day(2024, 2, 2), 66, 110),
    ]);
    expect(years.map((y) => y.year)).toEqual([2023, 2024]);
    expect(years[0].months[10]).toBeCloseTo(0.1);
    expect(years[0].months[11]).toBeCloseTo(-0.5);
    expect(years[0].total).toBeCloseTo(-0.45);
    expect(years[1].months[0]).toBeUndefined();
    expect(years[1].months[1]).toBeCloseTo(1);
    expect(years[1].total).toBeCloseTo(1);
  });

  it('keeps the same month of two years apart', () => {
    const years = monthlyReturns([
      candle(day(2022, 5, 1), 100, 200),
      candle(day(2023, 5, 1), 200, 100),
    ]);
    expect(years.map((y) => y.months[4])).toEqual([1, -0.5]);
  });

  it('measures falls from the highest close so far', () => {
    const { points, worst } = drawdown(
      [100, 200, 50, 150, 300, 240].map((c, i) => candle(i * DAY, c, c)),
    );
    expect(points.map((p) => p.value)).toEqual([
      0,
      0,
      -0.75,
      -0.25,
      0,
      expect.closeTo(-0.2),
    ]);
    expect(worst).toEqual({ value: -0.75, peak: DAY, bottom: 2 * DAY });
  });

  it('leaves trading halts out of daily returns', () => {
    const returns = dailyReturns([
      candle(0, 1, 100),
      candle(DAY, 1, 107),
      candle(5 * DAY, 1, 500),
    ]);
    expect(returns).toEqual([{ time: DAY, value: expect.closeTo(0.07) }]);
  });

  it('counts every value once, at the right place', () => {
    const values = [-0.5, -0.1, -0.001, 0, 0.07, 0.0999, 0.1, 3];
    const bins = histogram(values);
    expect(bins).toHaveLength(22);
    const at = (from: number) => bins.find((bin) => bin.from === from)?.count;
    expect(at(-Infinity)).toBe(1);
    expect(at(-0.1)).toBe(1);
    expect(at(-0.01)).toBe(1);
    expect(at(0)).toBe(1);
    expect(at(0.07)).toBe(1);
    expect(at(0.09)).toBe(1);
    expect(at(0.1)).toBe(2);
    expect(quantile([4, 1, 3, 2], 0.5)).toBe(2.5);
  });

  it('averages the hours of the week, Monday first', () => {
    const monday = day(2024, 1, 1);
    const hours = Array.from({ length: 14 * 24 }, (_, i) =>
      candle(monday + i * 3600000, 1, 1, i === 25 ? 101 : 1),
    );
    const activity = weeklyActivity(hours)!;
    expect(activity.highest).toEqual({ day: 1, hour: 1, value: 51 });
    expect(activity.cells[0][0]).toBe(1);
    expect(weeklyActivity(hours.slice(0, 100))).toBeUndefined();
  });

  it('compares from the first day that every symbol shares', () => {
    const old = [0, 1, 2, 3].map((i) => candle(i * DAY, 100 + i, 101 + i));
    const young = [2, 3].map((i) => candle(i * DAY, 10, 10 * i));
    const { start, lines } = rebase([old, young], DAY)!;
    expect(start).toBe(2 * DAY);
    expect(lines[0][0].value).toBeCloseTo(103 / 102 - 1);
    expect(lines[1].map((p) => p.value)).toEqual([1, 2]);
    expect(rebase([old, []], 0)).toBeUndefined();
    expect(rebase([old], 9 * DAY)).toBeUndefined();
  });
});
