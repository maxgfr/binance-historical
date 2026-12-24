import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getKlines } from '../klines';

/** Real sockets: the error codes come from axios itself, not from a mock. */
const start = Date.UTC(2024, 0, 1);
const body = JSON.stringify([
  [start, '1', '2', '0.5', '1.5', '10', start + 59999, '15', 2, '5', '7', '0'],
]);
const truncate = (response: ServerResponse) => {
  response.writeHead(200, {
    'content-type': 'application/json',
    'content-length': body.length,
  });
  response.write(body.slice(0, 40));
  setTimeout(() => response.destroy(), 20);
};

describe('responses over a real socket', () => {
  let server: Server;
  let requests = 0;
  let truncated = 0;
  let status = 200;
  let requested: string | null = null;
  beforeEach(async () => {
    requests = 0;
    truncated = 0;
    status = 200;
    server = createServer((request, response) => {
      requested = new URL(request.url!, 'http://localhost').searchParams.get(
        'symbol',
      );
      if (requests++ < truncated) return truncate(response);
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(body);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  });
  afterEach(() => new Promise((done) => server.close(done)));
  const load = (maxRetries: number, pair = 'BTCUSDT') =>
    getKlines({
      pair,
      interval: '1m',
      startDate: new Date(start),
      endDate: new Date(start + 60000),
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      maxRetries,
    });
  it('retries a page whose connection dropped halfway', async () => {
    truncated = 1;
    expect(await load(1)).toHaveLength(1);
    expect(requests).toBe(2);
  });
  it('asks for a symbol written in another script', async () => {
    expect(await load(0, '币安人生usdt')).toHaveLength(1);
    expect(requested).toBe('币安人生USDT');
  });
  it('fails instead of returning a partial page once retries are exhausted', async () => {
    truncated = 9;
    await expect(load(0)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      retryable: true,
    });
  });
  it.each([202, 203, 206])(
    'fails on HTTP %i instead of taking it for a complete page',
    async (code) => {
      status = code;
      await expect(load(3)).rejects.toMatchObject({
        code: 'INVALID_RESPONSE',
        status: code,
      });
      expect(requests).toBe(1);
    },
  );
});
