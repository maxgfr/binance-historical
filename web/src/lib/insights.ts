import type { Candle } from '@core/klines';
import { DAY } from './time';

export interface Point {
  time: number;
  value: number;
}
export interface YearReturns {
  year: number;
  /** January first; undefined for the months without candles. */
  months: (number | undefined)[];
  total: number;
}

/** Close to close; the first month counts from the first open. */
export function monthlyReturns(days: Candle[]): YearReturns[] {
  const years: YearReturns[] = [];
  let reference = Number(days[0]?.open);
  let yearReference = reference;
  days.forEach((day, i) => {
    const date = new Date(day.openTime);
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const next = days[i + 1] && new Date(days[i + 1].openTime);
    const close = Number(day.close);
    let row = years.at(-1);
    if (row?.year !== year) {
      row = { year, months: Array(12).fill(undefined), total: 0 };
      years.push(row);
    }
    if (next?.getUTCMonth() === month && next.getUTCFullYear() === year) return;
    row.months[month] = close / reference - 1;
    row.total = close / yearReference - 1;
    reference = close;
    if (next?.getUTCFullYear() !== year) yearReference = close;
  });
  return years;
}

export interface Drawdown {
  points: Point[];
  /** Deepest fall between two closes, as a negative ratio. */
  worst: { value: number; peak: number; bottom: number };
}
/** Distance of each close from the highest close before it. */
export function drawdown(days: Candle[]): Drawdown {
  let highest = 0;
  let peak = days[0]?.openTime ?? 0;
  let worst = { value: 0, peak, bottom: peak };
  const points = days.map((day) => {
    const close = Number(day.close);
    if (close >= highest) {
      highest = close;
      peak = day.openTime;
    }
    const value = close / highest - 1;
    if (value < worst.value) worst = { value, peak, bottom: day.openTime };
    return { time: day.openTime, value };
  });
  return { points, worst };
}

/** Close-to-close change of each day that follows another; trading halts are left out. */
export function dailyReturns(days: Candle[]): Point[] {
  const returns: Point[] = [];
  for (let i = 1; i < days.length; i++)
    if (days[i].openTime - days[i - 1].openTime === DAY)
      returns.push({
        time: days[i].openTime,
        value: Number(days[i].close) / Number(days[i - 1].close) - 1,
      });
  return returns;
}

export interface Bin {
  /** Bounds as ratios; the outer bins are open-ended. */
  from: number;
  to: number;
  count: number;
}
/** One bin per percent up to `limit` percent, and one more on each side for the rest. */
export function histogram(values: number[], limit = 10): Bin[] {
  const bins: Bin[] = [];
  for (let percent = -limit - 1; percent <= limit; percent++)
    bins.push({
      from: percent < -limit ? -Infinity : percent / 100,
      to: percent === limit ? Infinity : (percent + 1) / 100,
      count: 0,
    });
  for (const value of values) {
    // 0.07 * 100 is 7.000000000000001: rounding keeps a value in its own bin.
    const percent = Math.floor(Number((value * 100).toFixed(8)));
    bins[Math.min(Math.max(percent, -limit - 1), limit) + limit + 1].count++;
  }
  return bins;
}

export function quantile(values: number[], ratio: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * ratio;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

export interface Activity {
  /** Average per hour: Monday first, then midnight to 23:00 UTC. */
  cells: number[][];
  highest: { day: number; hour: number; value: number };
  lowest: { day: number; hour: number; value: number };
}
/** Average volume by hour of the week, or average price range when there is no volume. */
export function weeklyActivity(hours: Candle[]): Activity | undefined {
  const sums = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const counts = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const candle of hours) {
    const date = new Date(candle.openTime);
    const day = (date.getUTCDay() + 6) % 7;
    const hour = date.getUTCHours();
    sums[day][hour] +=
      'volume' in candle
        ? Number(candle.volume)
        : Number(candle.high) / Number(candle.low) - 1;
    counts[day][hour]++;
  }
  // A young symbol has not lived a whole week yet.
  if (counts.some((row) => row.includes(0))) return undefined;
  const cells = sums.map((row, day) =>
    row.map((sum, hour) => sum / counts[day][hour]),
  );
  const flat = cells.flatMap((row, day) =>
    row.map((value, hour) => ({ day, hour, value })),
  );
  return {
    cells,
    highest: flat.reduce((a, b) => (b.value > a.value ? b : a)),
    lowest: flat.reduce((a, b) => (b.value < a.value ? b : a)),
  };
}

export interface Comparison {
  /** First day on which every symbol has a candle. */
  start: number;
  lines: Point[][];
}
/** Change of each history since the first day they all share, at `from` or later. */
export function rebase(
  histories: Candle[][],
  from: number,
): Comparison | undefined {
  if (!histories.length || histories.some((days) => !days.length)) return;
  const start = Math.max(from, ...histories.map((days) => days[0].openTime));
  const lines = histories.map((days) => {
    const kept = days.filter((day) => day.openTime >= start);
    const base = Number(kept[0]?.open);
    return kept.map((day) => ({
      time: day.openTime,
      value: Number(day.close) / base - 1,
    }));
  });
  return lines.some((line) => !line.length) ? undefined : { start, lines };
}
