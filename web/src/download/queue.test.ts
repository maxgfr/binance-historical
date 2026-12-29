import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportKlines } from '@core/export';
import type { KlineKind, Market, OutputFormat } from '@core/types';
import { MarketClient } from '../data/client';
import { networkError, respond } from '../test/exchange';
import type { FakeExchange } from '../test/exchange';
import { ExportQueue } from './queue';
import type { Job } from './queue';
import type { Sink } from './sink';

vi.mock('axios', () => ({ default: { get: vi.fn() } }));
const NOW = Date.UTC(2024, 5, 15, 12, 30);
let exchange: FakeExchange;

beforeEach(() => {
  vi.useFakeTimers({
    now: NOW,
    toFake: ['Date', 'setTimeout', 'clearTimeout'],
    shouldAdvanceTime: true,
    advanceTimeDelta: 100,
  });
  exchange = { now: NOW, listedAt: Date.UTC(2020, 0, 1), calls: [] };
  vi.mocked(axios.get).mockImplementation(async (url, config) => ({
    status: 200,
    headers: {},
    data: respond(exchange, url, config?.params as Record<string, number>),
  }));
});
afterEach(() => vi.useRealTimers());

function memorySink() {
  const state = { text: '', finished: false, discarded: false };
  const sink: Sink = {
    write: async (text) => void (state.text += text),
    finish: async () => void (state.finished = true),
    discard: async () => void (state.discarded = true),
  };
  return { sink, state };
}
const request = (change: Partial<Job['request']> = {}): Job['request'] => ({
  market: 'spot',
  kind: 'trade',
  pair: 'BTCUSDT',
  interval: '1h',
  start: Date.UTC(2024, 0, 1),
  end: Date.UTC(2024, 5, 16),
  format: 'json',
  ...change,
});
const newQueue = () => {
  const clients = new Map<Market, MarketClient>();
  return new ExportQueue((market) => {
    if (!clients.has(market)) clients.set(market, new MarketClient(market));
    return clients.get(market)!;
  });
};
const settle = (queue: ExportQueue, status: Job['status']) =>
  vi.waitFor(
    () => expect(queue.getSnapshot().map((j) => j.status)).toContain(status),
    { timeout: 30000, interval: 100 },
  );

describe('ExportQueue', () => {
  it.each<[OutputFormat, Market, KlineKind]>([
    ['json', 'spot', 'trade'],
    ['csv', 'spot', 'trade'],
    ['jsonl', 'spot', 'trade'],
    ['csv', 'coin-m', 'trade'],
    ['csv', 'usd-m', 'mark'],
  ])(
    'writes the same %s bytes as the CLI (%s, %s)',
    async (format, market, kind) => {
      const { sink, state } = memorySink();
      const queue = newQueue();
      queue.add(request({ format, market, kind }), 'file', sink);
      await settle(queue, 'done');
      const folder = await mkdtemp(join(tmpdir(), 'binance-web-'));
      try {
        const outputPath = join(folder, 'cli');
        const result = await exportKlines({
          ...request(),
          market,
          kind,
          format,
          startDate: new Date(request().start),
          endDate: new Date(request().end),
          referenceTime: NOW,
          outputPath,
        });
        expect(result.count).toBeGreaterThan(3000);
        expect(state.text).toBe(await readFile(outputPath, 'utf8'));
        expect(queue.getSnapshot()[0].count).toBe(result.count);
        expect(state.finished).toBe(true);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  );

  it('resumes after a failure without repeating or skipping a candle', async () => {
    let broken = true;
    exchange.intercept = (_, call) => {
      if (broken && call > 3) throw networkError();
    };
    const { sink, state } = memorySink();
    const queue = newQueue();
    queue.add(request({ format: 'jsonl' }), 'file', sink);
    await settle(queue, 'failed');
    const [failed] = queue.getSnapshot();
    expect(failed.count).toBe(2000);
    expect(failed.error).toMatch(/did not answer/);
    expect(state.finished).toBe(false);
    broken = false;
    queue.resume(failed.id);
    await settle(queue, 'done');
    const times = state.text
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line).openTime as number);
    expect(times[0]).toBe(request().start);
    times.forEach((time, i) => expect(time).toBe(times[0] + i * 3600000));
    // 12:00 is still forming at 12:30.
    expect(times.at(-1)).toBe(Date.UTC(2024, 5, 15, 11));
  });

  it('discards a cancelled export and starts the next one', async () => {
    const queue = newQueue();
    const sinks = [memorySink(), memorySink(), memorySink()];
    sinks.forEach(({ sink }, i) =>
      queue.add(request({ pair: `PAIR${i}` }), `file${i}`, sink),
    );
    expect(queue.getSnapshot().map((j) => j.status)).toEqual([
      'running',
      'running',
      'queued',
    ]);
    queue.remove(queue.getSnapshot()[0].id);
    await vi.waitFor(
      () =>
        expect(queue.getSnapshot().map((j) => j.status)).toEqual([
          'done',
          'done',
        ]),
      { timeout: 30000, interval: 100 },
    );
    expect(sinks[0].state).toMatchObject({ finished: false, discarded: true });
    expect(sinks[2].state.finished).toBe(true);
  });
});
