import { DownloadError, MARKETS } from '@core/config';
import { iteratePages } from '@core/klines';
import type { Page } from '@core/klines';
import { RequestContext } from '@core/network';
import type { BinanceInterval, KlineKind, Market, Progress } from '@core/types';

/** Serves the same Spot candles, without the regional restrictions of api.binance.com. */
const SPOT_FALLBACK = 'https://data-api.binance.vision/api/v3';

/**
 * Browsers cannot read Binance's weight headers, so the automatic cooldown never triggers there.
 * This spacing keeps full pages (weight 2 on Spot, 5 on futures) under the per-minute budgets.
 */
export const REQUEST_SPACING_MS: Record<Market, number> = {
  spot: 100,
  'usd-m': 200,
  'coin-m': 200,
};
const CONNECTION_TTL_MS = 10 * 60000;

export interface Series {
  market: Market;
  kind: KlineKind;
  pair: string;
  interval: BinanceInterval;
}
export interface PageRequest extends Series {
  /** Inclusive, in milliseconds. */
  start: number;
  /** Exclusive, in milliseconds. */
  end: number;
  includeOpen?: boolean;
  limit?: number;
  /** Instant that decides which candles are closed; defaults to the exchange clock. */
  referenceTime?: number;
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
}
interface Connection {
  baseUrl: string;
  /** Exchange clock minus local clock. */
  clockOffset: number;
  at: number;
}

/** One per market: the chart and the exports share its request spacing. */
export class MarketClient {
  private readonly context = new RequestContext();
  private connection?: Promise<Connection>;

  constructor(readonly market: Market) {}

  /** Finds a host that answers, and reads the exchange clock from its body. */
  private connect(): Promise<Connection> {
    this.connection ??= this.open().catch((error) => {
      this.connection = undefined;
      throw error;
    });
    return this.connection;
  }
  private async open(): Promise<Connection> {
    const roots = [MARKETS[this.market].baseUrl];
    if (this.market === 'spot') roots.push(SPOT_FALLBACK);
    let failure: unknown;
    for (const baseUrl of roots) {
      try {
        const before = Date.now();
        const data = (await this.context.get(
          `${baseUrl}/time`,
          {},
          {
            timeoutMs: 8000,
            maxRetries: 0,
            requestDelayMs: REQUEST_SPACING_MS[this.market],
          },
        )) as { serverTime?: unknown } | null;
        const serverTime = data?.serverTime;
        if (!Number.isSafeInteger(serverTime))
          throw new DownloadError(
            'Binance returned no exchange time',
            'INVALID_RESPONSE',
          );
        const at = Date.now();
        return {
          baseUrl,
          clockOffset: (serverTime as number) - (before + at) / 2,
          at,
        };
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }
  private async current(): Promise<Connection> {
    const connection = await this.connect();
    if (Date.now() - connection.at < CONNECTION_TTL_MS) return connection;
    this.connection = undefined;
    return this.connect();
  }

  /** Current instant on the exchange, whatever the local clock says. */
  async now(): Promise<number> {
    const { clockOffset } = await this.current();
    return Math.floor(Date.now() + clockOffset);
  }

  async get(
    path: string,
    params: Record<string, string | number> = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    const { baseUrl } = await this.current();
    return this.context.get(`${baseUrl}/${path}`, params, {
      requestDelayMs: REQUEST_SPACING_MS[this.market],
      signal,
    });
  }

  async *pages(request: PageRequest): AsyncGenerator<Page> {
    const { baseUrl } = await this.current();
    const referenceTime = request.referenceTime ?? (await this.now());
    yield* iteratePages(
      {
        pair: request.pair,
        market: this.market,
        kind: request.kind,
        interval: request.interval,
        startDate: new Date(request.start),
        endDate: new Date(request.end),
        includeOpen: request.includeOpen,
        limit: request.limit,
        referenceTime,
        baseUrl,
        requestDelayMs: REQUEST_SPACING_MS[this.market],
        signal: request.signal,
        onProgress: request.onProgress,
      },
      this.context,
      referenceTime,
    );
  }
}

const clients = new Map<Market, MarketClient>();
export function clientFor(market: Market): MarketClient {
  let client = clients.get(market);
  if (!client) clients.set(market, (client = new MarketClient(market)));
  return client;
}
