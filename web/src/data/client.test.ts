import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKETS } from '@core/config';
import type { Market } from '@core/types';
import { networkError, respond } from '../test/exchange';
import type { FakeExchange } from '../test/exchange';
import { MarketClient, REQUEST_SPACING_MS } from './client';

vi.mock('axios', () => ({ default: { get: vi.fn() } }));
const NOW = Date.UTC(2024, 5, 15, 12, 30);
let exchange: FakeExchange;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true, advanceTimeDelta: 50 });
  exchange = { now: NOW, listedAt: Date.UTC(2020, 0, 1), calls: [] };
  vi.mocked(axios.get).mockImplementation(async (url, config) => ({
    status: 200,
    headers: {},
    data: respond(exchange, url, config?.params as Record<string, number>),
  }));
});
afterEach(() => vi.useRealTimers());

const series = { market: 'spot', kind: 'trade', pair: 'BTCUSDT' } as const;
async function all(client: MarketClient, start: number, end: number) {
  const times: number[] = [];
  for await (const page of client.pages({
    ...series,
    interval: '1h',
    start,
    end,
  }))
    times.push(...page.data.map((candle) => candle.openTime));
  return times;
}

describe('MarketClient', () => {
  it.each(Object.keys(MARKETS) as Market[])(
    'keeps full pages under the request budget of %s',
    (market) => {
      const weight = market === 'spot' ? 2 : 5;
      const perMinute = 60000 / REQUEST_SPACING_MS[market];
      expect(perMinute * weight).toBeLessThan(MARKETS[market].weightLimit);
    },
  );

  it('spaces the requests of concurrent readers', async () => {
    const client = new MarketClient('usd-m');
    await Promise.all(
      [1, 2, 3].map((month) =>
        all(client, Date.UTC(2024, month, 1), Date.UTC(2024, month, 2)),
      ),
    );
    const times = exchange.calls.map((call) => call.at);
    expect(times).toHaveLength(4);
    for (let i = 1; i < times.length; i++)
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(195);
  });

  it('falls back to the public data host when api.binance.com does not answer', async () => {
    exchange.intercept = (url) => {
      if (url.startsWith('https://api.binance.com/')) throw networkError();
    };
    const client = new MarketClient('spot');
    const times = await all(client, Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 2));
    expect(times).toHaveLength(24);
    expect(exchange.calls.at(-1)?.url).toMatch(
      /^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/,
    );
  });

  it('has no fallback for futures, and connects again after a failure', async () => {
    exchange.intercept = () => {
      throw networkError();
    };
    const client = new MarketClient('usd-m');
    await expect(client.now()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    exchange.intercept = undefined;
    await expect(client.now()).resolves.toBeGreaterThan(0);
  });

  it('never returns a forming candle as closed when the local clock runs ahead', async () => {
    exchange.now = NOW - 3 * 3600000;
    const times = await all(
      new MarketClient('spot'),
      Date.UTC(2024, 5, 15),
      Date.UTC(2024, 5, 16),
    );
    // The exchange says 09:30: the 09:00 candle is still forming.
    expect(times.at(-1)).toBe(Date.UTC(2024, 5, 15, 8));
  });
});
