import { DownloadError } from '@core/config';

export const isAbort = (error: unknown): boolean =>
  error instanceof DownloadError && error.code === 'ABORTED';

/** What happened and what to do about it, without the CLI flags of the shared messages. */
export function describeError(error: unknown): string {
  if (!(error instanceof DownloadError))
    return error instanceof Error ? error.message : String(error);
  switch (error.code) {
    case 'INVALID_SYMBOL':
      return 'Binance does not list this symbol on this market. Pick another symbol or market.';
    case 'RESTRICTED_LOCATION':
      return 'Binance refuses requests from your location on this market. Spot data stays available everywhere.';
    case 'BANNED':
      return 'Binance blocked your address for sending too many requests. Wait a few minutes, then reload the page.';
    case 'RATE_LIMITED':
      return 'Binance is limiting your requests. Wait a minute, then try again.';
    case 'NETWORK_ERROR':
      // A refusal without CORS headers looks exactly like a lost connection to a browser.
      if (error.status === undefined)
        return navigator.onLine === false
          ? 'You are offline. Reconnect, then try again.'
          : 'Binance did not answer. Check your connection; futures are also blocked in some countries, and too many requests cause a short pause.';
      return `Binance answered with an error (HTTP ${error.status}). Try again in a moment.`;
    default:
      return error.message;
  }
}
