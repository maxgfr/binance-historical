import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { checkValues, downloadOptions } from '@core/cli-input';
import { cliCommand, estimateExport, fileName } from './plan';
import type { ExportRequest } from './plan';

const request: ExportRequest = {
  market: 'spot',
  kind: 'trade',
  interval: '1h',
  pairs: ['BTCUSDT'],
  start: Date.UTC(2024, 0, 1),
  end: Date.UTC(2025, 0, 1),
  format: 'csv',
};
const LATER = Date.UTC(2026, 0, 1);

describe('estimateExport', () => {
  it('counts candles and pages', () => {
    expect(estimateExport(request, LATER)).toMatchObject({
      candles: 366 * 24,
      requests: 9,
    });
  });
  it('ignores the future and the time before the listing', () => {
    const now = Date.UTC(2024, 11, 31);
    const listed = new Map([['BTCUSDT', Date.UTC(2024, 11, 30)]]);
    expect(estimateExport(request, now, listed).candles).toBe(24);
    expect(estimateExport(request, Date.UTC(2023, 0, 1)).candles).toBe(0);
  });
  it('follows the 200-day windows of COIN-M', () => {
    const daily = { ...request, market: 'coin-m', interval: '1d' } as const;
    expect(estimateExport(daily, LATER).requests).toBe(2);
  });
});

describe('cliCommand', () => {
  it.each<[Partial<ExportRequest>, Record<string, string>]>([
    [{}, { pair: 'BTCUSDT', market: 'spot', kind: 'trade' }],
    [
      { pairs: ['BTCUSDT', 'ETHUSDT'], market: 'usd-m', kind: 'mark' },
      { pairs: 'BTCUSDT,ETHUSDT', market: 'usd-m', kind: 'mark' },
    ],
  ])('is accepted by the CLI parser: %j', (change, expected) => {
    const command = cliCommand({ ...request, ...change });
    const argv = command
      .replace('npx binance-historical download ', '')
      .split(' ');
    checkValues(argv);
    const parsed = downloadOptions(new Command().exitOverride())
      .parse(argv, { from: 'user' })
      .opts();
    expect(parsed).toMatchObject({
      ...expected,
      interval: '1h',
      start: '2024-01-01',
      end: '2025-01-01',
      format: 'csv',
      output: '.',
    });
  });
  it('names files like the CLI', () => {
    expect(fileName(request, 'BTCUSDT')).toBe(
      'spot_BTCUSDT_1h_2024-01-01T00-00-00.000Z_2025-01-01T00-00-00.000Z.csv',
    );
  });
});
