import type {
  BinanceInterval,
  DownloadOptions,
  KlineKind,
  Market,
} from './types';

export class DownloadError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly retryable = false,
    public readonly status?: number,
    public readonly binanceCode?: number,
  ) {
    super(message);
    this.name = 'DownloadError';
  }
}
export const INTERVALS: BinanceInterval[] = [
  '1s',
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '6h',
  '8h',
  '12h',
  '1d',
  '3d',
  '1w',
  '1M',
];
export const KINDS: Record<
  KlineKind,
  { endpoint: string; param: 'symbol' | 'pair' }
> = {
  trade: { endpoint: 'klines', param: 'symbol' },
  mark: { endpoint: 'markPriceKlines', param: 'symbol' },
  index: { endpoint: 'indexPriceKlines', param: 'pair' },
  premium: { endpoint: 'premiumIndexKlines', param: 'symbol' },
};
const FUTURES_KINDS = Object.keys(KINDS) as KlineKind[];
export const MARKETS: Record<
  Market,
  {
    baseUrl: string;
    maxLimit: number;
    /** REQUEST_WEIGHT per minute, from exchangeInfo rateLimits. */
    weightLimit: number;
    windowMs: number;
    /** Results ascend from startTime, so an empty range can be skipped with one probe. */
    seekable: boolean;
    intervals: BinanceInterval[];
    kinds: KlineKind[];
  }
> = {
  spot: {
    baseUrl: 'https://api.binance.com/api/v3',
    maxLimit: 1000,
    weightLimit: 6000,
    windowMs: Infinity,
    seekable: true,
    intervals: INTERVALS,
    kinds: ['trade'],
  },
  'usd-m': {
    baseUrl: 'https://fapi.binance.com/fapi/v1',
    maxLimit: 1500,
    weightLimit: 2400,
    windowMs: Infinity,
    seekable: true,
    intervals: INTERVALS.filter((i) => i !== '1s'),
    kinds: FUTURES_KINDS,
  },
  'coin-m': {
    baseUrl: 'https://dapi.binance.com/dapi/v1',
    maxLimit: 1500,
    weightLimit: 2400,
    windowMs: 200 * 86400000,
    // DAPI can return the latest rows of a range, which a probe could skip past.
    seekable: false,
    intervals: INTERVALS.filter((i) => i !== '1s'),
    kinds: FUTURES_KINDS,
  },
};
export function invalid(message: string): never {
  throw new DownloadError(message, 'INVALID_ARGUMENT');
}

export function normalizePair(pair: string): string {
  // Letters of any script: Binance lists 币安人生USDT.
  if (typeof pair !== 'string' || !/^[\p{L}\p{N}_]{1,64}$/u.test(pair.trim()))
    invalid('Pair must contain only letters, digits or underscores');
  return pair.trim().toUpperCase();
}

export function normalizeBaseUrl(value: string): string {
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    // Reported below with the other invalid values.
  }
  // The value is not repeated: it can hold credentials, even when it is not a URL.
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:'))
    invalid(
      'Base URL must be an http(s) URL, such as https://api.binance.us/api/v3',
    );
  // A loop, not /\/+$/, which backtracks quadratically on runs of slashes.
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end--;
  return value.slice(0, end);
}

/** A strict calendar parser: date-only is UTC; timestamps require Z or an offset. */
export function parseDate(value: string): Date {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2}))?$/.exec(
      value,
    );
  if (!match)
    invalid(
      `Invalid date "${value}". Use YYYY-MM-DD or ISO 8601 with timezone`,
    );
  const [, y, m, d, h, min, sec] = match;
  const days = new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate();
  if (
    +m < 1 ||
    +m > 12 ||
    +d < 1 ||
    +d > days ||
    +(h || 0) > 23 ||
    +(min || 0) > 59 ||
    +(sec || 0) > 59
  )
    invalid(`Invalid calendar date "${value}"`);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) invalid(`Invalid date "${value}"`);
  return date;
}
export function validateDownload<M extends Market>(
  options: DownloadOptions<M, KlineKind>,
) {
  const market: Market = options.market ?? 'spot';
  if (!Object.prototype.hasOwnProperty.call(MARKETS, market))
    invalid(`Unknown market "${market}"`);
  const adapter = MARKETS[market];
  if (!adapter.intervals.includes(options.interval))
    invalid(
      `Invalid interval "${options.interval}" for ${market}; use ${adapter.intervals.join(', ')}`,
    );
  const kind: KlineKind = options.kind ?? 'trade';
  if (
    !Object.prototype.hasOwnProperty.call(KINDS, kind) ||
    !adapter.kinds.includes(kind)
  )
    invalid(
      `Invalid kind "${kind}" for ${market}; use ${adapter.kinds.join(', ')}`,
    );
  const pair = normalizePair(options.pair);
  const start =
    options.startDate instanceof Date ? options.startDate.getTime() : NaN;
  const end = options.endDate instanceof Date ? options.endDate.getTime() : NaN;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < 0 ||
    start >= end
  )
    invalid('Start and end must be valid dates, with start before end');
  const limit = options.limit ?? 1000;
  if (!Number.isInteger(limit) || limit < 1 || limit > adapter.maxLimit)
    invalid(`Limit must be between 1 and ${adapter.maxLimit}`);
  const referenceTime = options.referenceTime ?? Date.now();
  if (!Number.isSafeInteger(referenceTime) || referenceTime < 0)
    invalid('Invalid referenceTime');
  for (const [name, value, minimum] of [
    ['timeoutMs', options.timeoutMs ?? 30000, 1],
    ['maxRetries', options.maxRetries ?? 3, 0],
    ['requestDelayMs', options.requestDelayMs ?? 100, 0],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < minimum)
      invalid(`Invalid ${name}`);
  }
  const baseUrl =
    options.baseUrl === undefined
      ? adapter.baseUrl
      : normalizeBaseUrl(options.baseUrl);
  return {
    ...options,
    market,
    adapter,
    kind,
    baseUrl,
    pair,
    start,
    end,
    limit,
    referenceTime,
  };
}

export function intervalMilliseconds(interval: BinanceInterval): number {
  const unit = interval.slice(-1);
  const scale = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
  return Number(interval.slice(0, -1)) * scale[unit as keyof typeof scale];
}

/** At most limit opens fit in this half-open window, even for unaligned starts. */
export function windowEnd(
  start: number,
  interval: BinanceInterval,
  limit: number,
): number {
  if (interval === '1M') {
    const date = new Date(start);
    const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    return Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() + limit + (start > monthStart ? 1 : 0),
      1,
    );
  }
  return start + intervalMilliseconds(interval) * limit;
}
