import type { Candle } from './klines';
import type { KlineKind, Market, OutputFormat } from './types';

// File contents shared by the CLI and the web app: nothing here may depend on Node.js.

export const SPOT_FIELDS = [
  'openTime',
  'open',
  'high',
  'low',
  'close',
  'volume',
  'closeTime',
  'quoteAssetVolume',
  'trades',
  'takerBaseAssetVolume',
  'takerQuoteAssetVolume',
  'ignored',
];
export const COIN_FIELDS = [
  'openTime',
  'open',
  'high',
  'low',
  'close',
  'volume',
  'closeTime',
  'baseAssetVolume',
  'trades',
  'takerVolume',
  'takerBaseAssetVolume',
  'ignored',
];
export const PRICE_FIELDS = [
  'openTime',
  'open',
  'high',
  'low',
  'close',
  'closeTime',
];
export const fieldsFor = (
  market: Market,
  kind: KlineKind = 'trade',
): string[] =>
  kind !== 'trade'
    ? PRICE_FIELDS
    : market === 'coin-m'
      ? COIN_FIELDS
      : SPOT_FIELDS;
export function csvRow(
  candle: Candle,
  market: Market,
  kind: KlineKind = 'trade',
): string {
  return fieldsFor(market, kind)
    .map((key) => {
      const value = String(candle[key as keyof Candle]);
      return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    })
    .join(',');
}

export function fileHeader(
  format: OutputFormat,
  market: Market,
  kind: KlineKind = 'trade',
): string {
  if (format === 'json') return '[';
  return format === 'csv' ? `${fieldsFor(market, kind).join(',')}\n` : '';
}
/** One page of candles; `hasPrevious` tells whether the file already holds some. */
export function pageText(
  candles: Candle[],
  format: OutputFormat,
  market: Market,
  kind: KlineKind,
  hasPrevious: boolean,
): string {
  if (format === 'csv')
    return candles.map((c) => `${csvRow(c, market, kind)}\n`).join('');
  if (format === 'jsonl')
    return candles.map((c) => `${JSON.stringify(c)}\n`).join('');
  if (!candles.length) return '';
  return `${hasPrevious ? ',' : ''}${candles.map((c) => JSON.stringify(c)).join(',')}`;
}
export const fileFooter = (format: OutputFormat): string =>
  format === 'json' ? ']\n' : '';
export function outputName(
  market: Market,
  pair: string,
  interval: string,
  start: Date,
  end: Date,
  format: OutputFormat,
  kind: KlineKind = 'trade',
): string {
  const stamp = (date: Date) => date.toISOString().replace(/:/g, '-');
  // 1m and 1M would share a file on case-insensitive filesystems.
  const name = interval === '1M' ? '1mo' : interval;
  const prefix = kind === 'trade' ? market : `${market}-${kind}`;
  return `${prefix}_${pair}_${name}_${stamp(start)}_${stamp(end)}.${format}`;
}
