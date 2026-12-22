#!/usr/bin/env node
export type {
  Kline,
  CoinMKline,
  AnyKline,
  Market,
  MarketKline,
  KlineKind,
  KlineFor,
  PriceKline,
  BinanceInterval,
  DownloadOptions,
  Progress,
  OutputFormat,
} from './types';
export { getKline, getKlines, iterateKlines } from './klines';
export { exportKlines } from './export';
export type { ExportOptions, ExportResult } from './export';
export { DownloadError } from './config';

if (require.main === module) {
  // A reader such as `head` may close the pipe before the end
  for (const stream of [process.stdout, process.stderr])
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') throw error;
    });
  import('./cli')
    .then(({ runCommand }) => runCommand())
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
