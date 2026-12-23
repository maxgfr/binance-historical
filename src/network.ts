import axios from 'axios';
import { DownloadError } from './config';

export function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new DownloadError('Download interrupted', 'ABORTED');
}
async function wait(ms: number, signal?: AbortSignal): Promise<void> {
  checkAbort(signal);
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(new DownloadError('Download interrupted', 'ABORTED'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/** Failures below HTTP: the same request can succeed once the connection is back. */
const TRANSIENT_CODES = [
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'ENETDOWN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ERR_NETWORK',
];

/** BAD_SYMBOL in the exchange's error body: the market does not list the requested symbol. */
const INVALID_SYMBOL = -1121;

/** Shared by the workers of one batch, including all cooldowns. */
export class RequestContext {
  private nextAt = 0;
  private cooldown = 0;
  private banned?: DownloadError;
  /** Exchange clock at the first response, to the second; undefined without a Date header. */
  serverTime?: number;

  async get(
    url: string,
    params: Record<string, string | number>,
    options: {
      timeoutMs?: number;
      maxRetries?: number;
      requestDelayMs?: number;
      /** Per-minute request weight budget; unknown budgets rely on 429s. */
      weightLimit?: number;
      signal?: AbortSignal;
      onRetry?: () => void;
      /** Called when a cache answered, with the instant the exchange generated the response. */
      onCached?: (generatedAt: number) => void;
    },
  ): Promise<unknown> {
    const { signal } = options;
    for (let attempt = 0; ; attempt++) {
      checkAbort(signal);
      if (this.banned) throw this.banned;
      for (;;) {
        const slot = Math.max(Date.now(), this.nextAt, this.cooldown);
        this.nextAt = slot + (options.requestDelayMs ?? 100);
        await wait(slot - Date.now(), signal);
        if (this.banned) throw this.banned;
        // Rebook slots invalidated by a concurrent rate-limit response.
        if (this.cooldown <= slot) break;
      }
      try {
        const response = await axios.get(url, {
          params,
          signal,
          timeout: options.timeoutMs ?? 30000,
        });
        // Any other success, such as 206, carries something else than the requested page.
        const { status = 200 } = response;
        if (status !== 200)
          throw new DownloadError(
            `Binance answered with HTTP ${status} instead of a complete page`,
            'INVALID_RESPONSE',
            false,
            status,
          );
        const date = Date.parse(String(response.headers?.['date']));
        if (Number.isFinite(date)) {
          // Date is when the exchange generated the response, Age how long a cache kept it.
          const age = Number(response.headers?.['age'] ?? 0);
          const cachedFor = Number.isSafeInteger(age) && age > 0 ? age : 0;
          this.serverTime ??= date + cachedFor * 1000;
          if (cachedFor) options.onCached?.(date);
        }
        const used = Number(response.headers?.['x-mbx-used-weight-1m']);
        if (options.weightLimit && used >= options.weightLimit * 0.9) {
          // Pause every worker until the weight window resets, before a 429.
          const now = Date.now();
          this.cooldown = Math.max(this.cooldown, now - (now % 60000) + 61000);
        }
        return response.data;
      } catch (error) {
        checkAbort(signal);
        if (error instanceof DownloadError) throw error;
        const e = error as {
          message?: string;
          code?: string;
          response?: {
            status: number;
            data?: { msg?: string; code?: number };
            headers?: Record<string, unknown>;
          };
        };
        const status = e.response?.status;
        const binanceCode = e.response?.data?.code;
        // The same request fails until the symbol changes, whatever the HTTP status.
        if (binanceCode === INVALID_SYMBOL)
          throw new DownloadError(
            `Invalid symbol: Binance does not list ${params.symbol ?? params.pair} on this market`,
            'INVALID_SYMBOL',
            false,
            status,
            binanceCode,
          );
        const retryable =
          status === 429 ||
          // Futures answer 408 when their backend times out.
          status === 408 ||
          (status !== undefined && status >= 500) ||
          // The connection dropped in the middle of a successful response.
          (status === 200 && e.code === 'ERR_BAD_RESPONSE') ||
          TRANSIENT_CODES.includes(e.code ?? '');
        const message =
          e.response?.data?.msg || e.message || 'Binance request failed';
        const failure = new DownloadError(
          status === 451
            ? `${message}. Binance refuses requests from this location; use --base-url with an endpoint available to you`
            : message,
          status === 418
            ? 'BANNED'
            : status === 429
              ? 'RATE_LIMITED'
              : status === 451
                ? 'RESTRICTED_LOCATION'
                : 'NETWORK_ERROR',
          retryable,
          status,
          binanceCode,
        );
        if (status === 418) {
          this.banned = failure;
          throw failure;
        }
        const retryAfter = e.response?.headers?.['retry-after'];
        let waitMs = Math.min(30000, 1000 * 2 ** attempt);
        if (retryAfter !== undefined) {
          const seconds = Number(retryAfter);
          const headerMs = Number.isFinite(seconds)
            ? seconds * 1000
            : Date.parse(String(retryAfter)) - Date.now();
          if (Number.isFinite(headerMs)) waitMs = Math.max(waitMs, headerMs);
        }
        if (status === 429)
          this.cooldown = Math.max(this.cooldown, Date.now() + waitMs);
        if (!retryable || attempt >= (options.maxRetries ?? 3)) throw failure;
        options.onRetry?.();
        await wait(waitMs, signal);
      }
    }
  }
}
