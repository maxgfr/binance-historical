import { MARKETS } from '@core/config';
import type { Candle } from '@core/klines';
import type { Market } from '@core/types';
import { approximateMs, DAY } from '../lib/time';
import { clientFor } from './client';
import type { PageRequest, Series } from './client';

/** First month with candles on each market. */
export const MARKET_START: Record<Market, number> = {
  spot: Date.UTC(2017, 6, 1),
  'usd-m': Date.UTC(2019, 8, 1),
  'coin-m': Date.UTC(2020, 7, 1),
};
const HOUR = 3600000;

export async function collect(request: PageRequest): Promise<Candle[]> {
  const candles: Candle[] = [];
  for await (const page of clientFor(request.market).pages(request))
    for (const candle of page.data) candles.push(candle);
  return candles;
}

/** COIN-M answers at most 200 days per request: a smaller window keeps the chart quick. */
const windowSize = (series: Series): number =>
  series.market === 'coin-m' && approximateMs(series.interval) >= DAY
    ? 400
    : 1000;

async function windowBefore(
  series: Series,
  end: number,
  signal?: AbortSignal,
): Promise<Candle[]> {
  const span = approximateMs(series.interval) * windowSize(series);
  const start = Math.max(MARKET_START[series.market], Math.floor(end - span));
  if (start >= end) return [];
  return collect({ ...series, start, end, includeOpen: true, signal });
}

export interface Availability {
  /** Opening of the first monthly candle, so the first day can be a few weeks later. */
  first: number;
  /** Opening of the last monthly candle. */
  last: number;
  /** Opening of every monthly candle: suspended symbols skip some. */
  months: number[];
}
const availabilities = new Map<string, Promise<Availability | undefined>>();
/** Reads the whole monthly history, one or two requests on most markets. */
export function loadAvailability(
  series: Omit<Series, 'interval'>,
): Promise<Availability | undefined> {
  const key = [series.market, series.kind, series.pair].join();
  let result = availabilities.get(key);
  if (!result) {
    result = clientFor(series.market)
      .now()
      .then((now) =>
        collect({
          ...series,
          interval: '1M',
          start: MARKET_START[series.market],
          end: now + 1,
          includeOpen: true,
        }),
      )
      .then((months) =>
        months.length
          ? {
              first: months[0].openTime,
              last: months[months.length - 1].openTime,
              months: months.map((month) => month.openTime),
            }
          : undefined,
      );
    result.catch(() => availabilities.delete(key));
    availabilities.set(key, result);
  }
  return result;
}

/** End of the last period with candles before `end`, for a delisted symbol or a long outage. */
async function previousActivity(
  series: Series,
  end: number,
  signal?: AbortSignal,
): Promise<number | undefined> {
  const { months = [] } = (await loadAvailability(series)) ?? {};
  // `end` can fall before the first candle of its own month: then the previous one answers.
  for (const start of months
    .filter((month) => month < end)
    .slice(-2)
    .reverse()) {
    const month = new Date(start);
    const nextMonth = Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1);
    const hours = await collect({
      ...series,
      interval: '1h',
      start,
      end: Math.min(nextMonth, end),
      includeOpen: true,
      signal,
    });
    const lastHour = hours[hours.length - 1];
    if (lastHour) return Math.min(end, lastHour.openTime + HOUR);
  }
  return undefined;
}

/** The most recent candles before `end`, however long ago they are; empty when there are none. */
export async function loadBefore(
  series: Series,
  end: number,
  signal?: AbortSignal,
): Promise<Candle[]> {
  const candles = await windowBefore(series, end, signal);
  if (candles.length) return candles;
  const resumeAt = await previousActivity(series, end, signal);
  return resumeAt === undefined || resumeAt >= end
    ? []
    : windowBefore(series, resumeAt, signal);
}

export async function loadLatest(
  series: Series,
  signal?: AbortSignal,
): Promise<Candle[]> {
  const now = await clientFor(series.market).now();
  return loadBefore(series, now + 1, signal);
}

/** Candles from the last known one, which may have changed, to the one still forming. */
export async function loadSince(
  series: Series,
  openTime: number,
  signal?: AbortSignal,
): Promise<Candle[]> {
  const now = await clientFor(series.market).now();
  return collect({
    ...series,
    start: openTime,
    end: Math.max(now, openTime) + 1,
    includeOpen: true,
    signal,
  });
}

/** Replaces the candles that `next` covers again. */
export function mergeCandles(current: Candle[], next: Candle[]): Candle[] {
  if (!next.length) return current;
  let keep = current.length;
  while (keep > 0 && current[keep - 1].openTime >= next[0].openTime) keep--;
  return [...current.slice(0, keep), ...next];
}

const HISTORY_TTL_MS = 10 * 60000;
const histories = new Map<string, { at: number; candles: Promise<Candle[]> }>();
/** Candles of a symbol since `start`, shared by the views that read long periods. */
export function loadHistory(
  series: Series,
  start = MARKET_START[series.market],
): Promise<Candle[]> {
  const key = [
    series.market,
    series.kind,
    series.pair,
    series.interval,
    start,
  ].join();
  const known = histories.get(key);
  if (known && Date.now() - known.at < HISTORY_TTL_MS) return known.candles;
  const candles = clientFor(series.market)
    .now()
    .then((now) =>
      collect({ ...series, start, end: now + 1, includeOpen: true }),
    );
  candles.catch(() => histories.delete(key));
  histories.set(key, { at: Date.now(), candles });
  return candles;
}

export const intervalsFor = (market: Market) => MARKETS[market].intervals;
