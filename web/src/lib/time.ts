import { intervalMilliseconds } from '@core/config';
import type { BinanceInterval } from '@core/types';

export const DAY = 86400000;

/** Months are averaged: use it for sizes and estimates, never for boundaries. */
export const approximateMs = (interval: BinanceInterval): number =>
  interval === '1M' ? 30.4375 * DAY : intervalMilliseconds(interval);

export const startOfDay = (time: number): number => time - (time % DAY);

/** YYYY-MM-DD, in UTC like every date of the app and the CLI. */
export const toDay = (time: number): string =>
  new Date(time).toISOString().slice(0, 10);

const pad = (value: number) => String(value).padStart(2, '0');
/** Candle time in UTC, with the precision its interval needs. */
export function formatTime(time: number, interval: BinanceInterval): string {
  const day = toDay(time);
  if (approximateMs(interval) >= DAY) return day;
  const date = new Date(time);
  const minutes = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  return interval === '1s'
    ? `${day} ${minutes}:${pad(date.getUTCSeconds())}`
    : `${day} ${minutes}`;
}

export const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
/** Monday first, like the insights. */
export const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];
