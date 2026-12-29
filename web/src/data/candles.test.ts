import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Candle } from '@core/klines';
import { respond } from '../test/exchange';
import type { FakeExchange } from '../test/exchange';
import {
  loadAvailability,
  loadBefore,
  loadLatest,
  mergeCandles,
} from './candles';
import type { Series } from './client';

vi.mock('axios', () => ({ default: { get: vi.fn() } }));
const NOW = Date.UTC(2024, 5, 15, 12, 30);
let exchange: FakeExchange;
let id = 0;
/** A new symbol each time: availability is cached per symbol. */
const series = (interval: Series['interval']): Series => ({
  market: 'spot',
  kind: 'trade',
  pair: `TEST${id}`,
  interval,
});

beforeEach(() => {
  id++;
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true, advanceTimeDelta: 50 });
  exchange = { now: NOW, listedAt: Date.UTC(2022, 2, 10), calls: [] };
  vi.mocked(axios.get).mockImplementation(async (url, config) => ({
    status: 200,
    headers: {},
    data: respond(exchange, url, config?.params as Record<string, number>),
  }));
});
afterEach(() => vi.useRealTimers());

const candle = (openTime: number, close = '1') =>
  ({ openTime, close }) as Candle;

describe('candles', () => {
  it('loads the latest candles, the forming one included', async () => {
    const candles = await loadLatest(series('1h'));
    expect(candles.length).toBeGreaterThan(990);
    expect(candles.at(-1)?.openTime).toBe(Date.UTC(2024, 5, 15, 12));
  });

  it('finds the last candles of a delisted symbol', async () => {
    exchange.delistedAt = Date.UTC(2023, 3, 20, 7, 45);
    const candles = await loadLatest(series('1m'));
    expect(candles.length).toBeGreaterThan(900);
    expect(candles.at(-1)?.openTime).toBe(exchange.delistedAt);
  });

  it('returns nothing before the listing', async () => {
    const candles = await loadBefore(series('1h'), exchange.listedAt);
    expect(candles).toEqual([]);
  });

  it('reads the months a symbol was listed', async () => {
    exchange.delistedAt = Date.UTC(2022, 5, 10);
    await expect(loadAvailability(series('1h'))).resolves.toMatchObject({
      first: Date.UTC(2022, 2, 1),
      last: Date.UTC(2022, 5, 1),
    });
  });

  it('replaces the candles that a refresh covers again', () => {
    const merged = mergeCandles(
      [candle(1), candle(2), candle(3)],
      [candle(3, '9'), candle(4)],
    );
    expect(merged).toEqual([candle(1), candle(2), candle(3, '9'), candle(4)]);
    const current = [candle(1)];
    expect(mergeCandles(current, [])).toBe(current);
  });
});
