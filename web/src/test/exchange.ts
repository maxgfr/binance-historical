import { approximateMs } from '../lib/time';
import type { BinanceInterval } from '@core/types';

/** A deterministic exchange: continuous candles between two instants. */
export interface FakeExchange {
  now: number;
  listedAt: number;
  delistedAt?: number;
  calls: { url: string; params: Record<string, string | number>; at: number }[];
  /** Throws to simulate a failure. */
  intercept?: (url: string, call: number) => void;
}

const nextOpen = (time: number, interval: BinanceInterval): number => {
  const date = new Date(time);
  return interval === '1M'
    ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
    : time + approximateMs(interval);
};
export const candleRow = (time: number, interval: BinanceInterval) => {
  const price = 100 + ((time / 60000) % 97);
  return [
    time,
    price.toFixed(2),
    (price + 2).toFixed(2),
    (price - 2).toFixed(2),
    (price + 1).toFixed(2),
    '12.50000000',
    nextOpen(time, interval) - 1,
    '1250.10000000',
    42,
    '6.20000000',
    '620.00000000',
    '0',
  ];
};
export const networkError = () =>
  Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });

export function respond(
  exchange: FakeExchange,
  url: string,
  params: Record<string, string | number>,
): unknown {
  exchange.calls.push({ url, params, at: Date.now() });
  exchange.intercept?.(url, exchange.calls.length);
  if (url.endsWith('/time')) return { serverTime: exchange.now };
  const interval = params.interval as BinanceInterval;
  const step = approximateMs(interval);
  const from = Math.max(Number(params.startTime), exchange.listedAt);
  const to = Math.min(
    Number(params.endTime ?? Infinity),
    exchange.now,
    exchange.delistedAt ?? Infinity,
  );
  const rows = [];
  let time =
    interval === '1M'
      ? Date.UTC(new Date(from).getUTCFullYear(), new Date(from).getUTCMonth())
      : Math.floor(from / step) * step;
  if (time < Number(params.startTime)) time = nextOpen(time, interval);
  while (time <= to && rows.length < Number(params.limit)) {
    rows.push(candleRow(time, interval));
    time = nextOpen(time, interval);
  }
  return rows;
}
