import axios from 'axios';
import { RequestContext } from '../network';

jest.mock('axios');
const http = axios as jest.Mocked<typeof axios>;
describe('request resilience', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());
  it('retries transient failures and preserves the request parameters', async () => {
    http.get
      .mockRejectedValueOnce({ code: 'ECONNRESET' })
      .mockResolvedValueOnce({ data: [] });
    const retry = jest.fn();
    const promise = new RequestContext().get(
      'https://example.com',
      { symbol: 'BTCUSDT' },
      { onRetry: retry },
    );
    await jest.advanceTimersByTimeAsync(1000);
    expect(await promise).toEqual([]);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(http.get.mock.calls[0]).toEqual(http.get.mock.calls[1]);
  });
  it('honors Retry-After', async () => {
    http.get
      .mockRejectedValueOnce({
        response: {
          status: 429,
          headers: { 'retry-after': '3' },
          data: { msg: 'slow down' },
        },
      })
      .mockResolvedValueOnce({ data: [] });
    const promise = new RequestContext().get('https://example.com', {}, {});
    await jest.advanceTimersByTimeAsync(2999);
    expect(http.get).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await promise;
    expect(http.get).toHaveBeenCalledTimes(2);
  });
  it('exhausts retries and retains the Binance error', async () => {
    http.get.mockRejectedValue({
      response: { status: 503, data: { code: -1000, msg: 'Unavailable' } },
    });
    const promise = new RequestContext().get('https://example.com', {}, {});
    const assertion = expect(promise).rejects.toMatchObject({
      status: 503,
      binanceCode: -1000,
      message: 'Unavailable',
      retryable: true,
    });
    await jest.advanceTimersByTimeAsync(7000);
    await assertion;
    expect(http.get).toHaveBeenCalledTimes(4);
  });
  it('does not retry invalid symbols or bans', async () => {
    const context = new RequestContext();
    http.get.mockRejectedValue({
      response: { status: 418, data: { msg: 'Banned' } },
    });
    await expect(
      context.get('https://example.com', {}, {}),
    ).rejects.toMatchObject({ code: 'BANNED' });
    await expect(
      context.get('https://example.com', {}, {}),
    ).rejects.toMatchObject({ code: 'BANNED' });
    expect(http.get).toHaveBeenCalledTimes(1);
    http.get.mockRejectedValue({
      response: { status: 400, data: { code: -1121, msg: 'Invalid symbol' } },
    });
    await expect(
      new RequestContext().get('https://example.com', {}, {}),
    ).rejects.toMatchObject({ binanceCode: -1121, retryable: false });
    expect(http.get).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['a futures backend timeout', { response: { status: 408 } }],
    ['a refused connection', { code: 'ECONNREFUSED' }],
    ['a lost network', { code: 'ENETUNREACH' }],
    ['a broken pipe', { code: 'EPIPE' }],
  ])('retries %s', async (_name, failure) => {
    http.get.mockRejectedValueOnce(failure).mockResolvedValueOnce({ data: [] });
    const promise = new RequestContext().get('https://example.com', {}, {});
    await Promise.all([
      jest.advanceTimersByTimeAsync(1000),
      expect(promise).resolves.toEqual([]),
    ]);
  });
  it.each([
    ['symbol', { symbol: 'NOPEUSDT' }, 'NOPEUSDT', 400],
    ['index pair', { pair: 'NOPEUSD' }, 'NOPEUSD', 400],
    ['symbol behind a retryable status', { symbol: 'NOPE' }, 'NOPE', 500],
  ])(
    'names an invalid %s and does not retry it',
    async (_name, params, name, status) => {
      http.get.mockRejectedValue({
        code: 'ERR_BAD_REQUEST',
        response: { status, data: { code: -1121, msg: 'Invalid symbol.' } },
      });
      await expect(
        new RequestContext().get('https://example.com', params, {}),
      ).rejects.toMatchObject({
        code: 'INVALID_SYMBOL',
        message: `Invalid symbol: Binance does not list ${name} on this market`,
        retryable: false,
        status,
        binanceCode: -1121,
      });
      expect(http.get).toHaveBeenCalledTimes(1);
    },
  );
  it('keeps the code and message of the other rejected requests', async () => {
    http.get.mockRejectedValue({
      code: 'ERR_BAD_REQUEST',
      response: {
        status: 400,
        data: { code: -1100, msg: 'Illegal characters found in parameter' },
      },
    });
    await expect(
      new RequestContext().get('https://example.com', { symbol: 'BTC' }, {}),
    ).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      message: 'Illegal characters found in parameter',
      binanceCode: -1100,
    });
  });
  it('does not retry other client errors', async () => {
    http.get.mockRejectedValue({
      code: 'ERR_BAD_REQUEST',
      response: { status: 404 },
    });
    await expect(
      new RequestContext().get('https://example.com', {}, {}),
    ).rejects.toMatchObject({ retryable: false, status: 404 });
    expect(http.get).toHaveBeenCalledTimes(1);
  });
  it('cancels during backoff', async () => {
    http.get.mockRejectedValue({ code: 'ETIMEDOUT' });
    const controller = new AbortController();
    const promise = new RequestContext().get(
      'https://example.com',
      {},
      { signal: controller.signal },
    );
    const assertion = expect(promise).rejects.toMatchObject({
      code: 'ABORTED',
    });
    await jest.advanceTimersByTimeAsync(1);
    controller.abort();
    await assertion;
    expect(http.get).toHaveBeenCalledTimes(1);
  });
});

describe('shared rate limits', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());
  it('preserves request spacing after a shared 429 cooldown', async () => {
    const times: number[] = [];
    http.get.mockImplementation(async () => {
      times.push(Date.now());
      if (times.length === 1)
        throw { response: { status: 429, headers: { 'retry-after': '3' } } };
      return { data: [] };
    });
    const context = new RequestContext();
    const work = Promise.all([
      context.get('https://example.com', {}, {}),
      context.get('https://example.com', {}, {}),
    ]);
    await jest.advanceTimersByTimeAsync(4000);
    await work;
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(3000);
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(100);
  });
  const weighted = async (used: string, weightLimit?: number) => {
    const base = Date.UTC(2024, 0, 1, 0, 0, 30);
    jest.setSystemTime(base);
    const times: number[] = [];
    http.get.mockImplementation(async () => {
      times.push(Date.now() - base);
      return {
        data: [],
        headers: { 'x-mbx-used-weight-1m': times.length === 1 ? used : '10' },
      };
    });
    const context = new RequestContext();
    const work = Promise.all(
      [0, 1, 2].map(() =>
        context.get('https://example.com', {}, { weightLimit }),
      ),
    );
    await jest.advanceTimersByTimeAsync(40000);
    await work;
    return times;
  };
  it('pauses every worker until the next minute when the used weight nears the budget', async () => {
    const times = await weighted('2200', 2400);
    expect(times[0]).toBe(0);
    expect(times.slice(1)).toHaveLength(2);
    for (const time of times.slice(1))
      expect(time).toBeGreaterThanOrEqual(31000);
  });
  it.each([
    ['2000', 2400],
    ['2200', undefined],
  ])(
    'does not pause below the threshold or without a known budget (%s/%s)',
    async (used, limit) => {
      const times = await weighted(used, limit);
      expect(times.at(-1)).toBeLessThan(1000);
    },
  );
  it('reports restricted locations without retrying', async () => {
    http.get.mockRejectedValue({
      response: { status: 451, data: { code: 0, msg: 'restricted location' } },
    });
    await expect(
      new RequestContext().get('https://example.com', {}, {}),
    ).rejects.toMatchObject({
      code: 'RESTRICTED_LOCATION',
      retryable: false,
      status: 451,
      message: expect.stringContaining('--base-url'),
    });
    expect(http.get).toHaveBeenCalledTimes(1);
  });
});
