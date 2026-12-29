import { MARKETS } from '@core/config';
import { outputName } from '@core/format';
import type {
  BinanceInterval,
  KlineKind,
  Market,
  OutputFormat,
} from '@core/types';
import { REQUEST_SPACING_MS } from '../data/client';
import { approximateMs, toDay } from '../lib/time';

export interface ExportRequest {
  market: Market;
  kind: KlineKind;
  interval: BinanceInterval;
  pairs: string[];
  /** Inclusive, in milliseconds. */
  start: number;
  /** Exclusive, in milliseconds. */
  end: number;
  format: OutputFormat;
}
export interface Estimate {
  candles: number;
  requests: number;
  bytes: number;
  seconds: number;
}

/** Average line sizes measured on BTCUSDT; the estimate is shown as approximate. */
const BYTES: Record<'trade' | 'price', Record<OutputFormat, number>> = {
  trade: { csv: 150, json: 290, jsonl: 290 },
  price: { csv: 80, json: 145, jsonl: 145 },
};
const PAGE = 1000;
/** Files are requested two at a time, each waiting for its previous page. */
const ROUND_TRIP_MS = 250;

/** `availableFrom` holds the first candle of each pair, when it is known. */
export function estimateExport(
  request: ExportRequest,
  now: number,
  availableFrom: ReadonlyMap<string, number> = new Map(),
): Estimate {
  const step = approximateMs(request.interval);
  const windowMs = Math.min(step * PAGE, MARKETS[request.market].windowMs);
  const end = Math.min(request.end, now);
  let candles = 0;
  let requests = 0;
  for (const pair of request.pairs) {
    const start = Math.max(request.start, availableFrom.get(pair) ?? 0);
    const span = Math.max(0, end - start);
    candles += Math.ceil(span / step);
    requests += Math.ceil(span / windowMs);
  }
  const size = BYTES[request.kind === 'trade' ? 'trade' : 'price'];
  const parallel = Math.min(2, request.pairs.length || 1);
  const perRequest = Math.max(
    REQUEST_SPACING_MS[request.market],
    ROUND_TRIP_MS / parallel,
  );
  return {
    candles,
    requests,
    bytes: candles * size[request.format],
    seconds: (requests * perRequest) / 1000,
  };
}

export const fileName = (
  request: Omit<ExportRequest, 'pairs'>,
  pair: string,
): string =>
  outputName(
    request.market,
    pair,
    request.interval,
    new Date(request.start),
    new Date(request.end),
    request.format,
    request.kind,
  );

/** The CLI invocation that writes the same files. */
export function cliCommand(request: ExportRequest): string {
  const { pairs, market, kind } = request;
  const words = [
    'npx binance-historical download',
    `${pairs.length > 1 ? '--pairs' : '--pair'} ${pairs.join(',')}`,
    ...(market === 'spot' ? [] : [`--market ${market}`]),
    ...(kind === 'trade' ? [] : [`--kind ${kind}`]),
    `--interval ${request.interval}`,
    `--start ${toDay(request.start)}`,
    `--end ${toDay(request.end)}`,
    `--format ${request.format}`,
    '--output .',
  ];
  return words.join(' ');
}
