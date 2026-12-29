import type { KlineKind, Market } from '@core/types';
import { clientFor } from './client';

export interface SymbolInfo {
  symbol: string;
  base: string;
  quote: string;
  /** Underlying pair, the identifier of index candles. */
  pair: string;
  active: boolean;
  /** Set on dated futures. */
  delivery?: number;
  /** 24 h turnover converted to US dollars; 0 when unknown. */
  turnover: number;
  last?: string;
  /** 24 h change, as a ratio. */
  change?: number;
}
interface RawSymbol {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  status?: string;
  contractStatus?: string;
  contractType?: string;
  pair?: string;
  deliveryDate?: number;
}
interface RawTicker {
  symbol: string;
  openPrice: string;
  lastPrice: string;
  quoteVolume?: string;
  /** COIN-M only: turnover in the base asset. */
  baseVolume?: string;
}

const DOLLARS = ['USDT', 'USDC', 'FDUSD', 'USD', 'BUSD', 'TUSD', 'USD1'];
/** Dollar value of one unit of an asset, from the tickers themselves; 0 when unknown. */
function dollarRate(asset: string, prices: Map<string, number>): number {
  if (DOLLARS.includes(asset)) return 1;
  const direct = prices.get(`${asset}USDT`);
  if (direct) return direct;
  const inverse = prices.get(`USDT${asset}`);
  return inverse ? 1 / inverse : 0;
}

export function mergeSymbols(
  symbols: RawSymbol[],
  tickers: RawTicker[],
): SymbolInfo[] {
  const bySymbol = new Map(tickers.map((t) => [t.symbol, t]));
  const prices = new Map(tickers.map((t) => [t.symbol, Number(t.lastPrice)]));
  return symbols
    .map((raw): SymbolInfo => {
      const ticker = bySymbol.get(raw.symbol);
      const last = Number(ticker?.lastPrice);
      const open = Number(ticker?.openPrice);
      const turnover = ticker?.baseVolume
        ? Number(ticker.baseVolume) * last
        : Number(ticker?.quoteVolume ?? 0) * dollarRate(raw.quoteAsset, prices);
      return {
        symbol: raw.symbol,
        base: raw.baseAsset,
        quote: raw.quoteAsset,
        pair: raw.pair ?? raw.symbol,
        active: (raw.status ?? raw.contractStatus) === 'TRADING',
        delivery: raw.contractType?.includes('QUARTER')
          ? raw.deliveryDate
          : undefined,
        turnover: Number.isFinite(turnover) ? turnover : 0,
        last: last > 0 ? ticker?.lastPrice : undefined,
        change: last > 0 && open > 0 ? last / open - 1 : undefined,
      };
    })
    .sort(
      (a, b) =>
        Number(b.active) - Number(a.active) ||
        b.turnover - a.turnover ||
        (a.symbol < b.symbol ? -1 : 1),
    );
}

const loaded = new Map<Market, Promise<SymbolInfo[]>>();
export function loadSymbols(market: Market): Promise<SymbolInfo[]> {
  let result = loaded.get(market);
  if (!result) {
    const client = clientFor(market);
    result = Promise.all([
      client.get('exchangeInfo', {
        ...(market === 'spot' && { showPermissionSets: 'false' }),
      }),
      // The list stays usable without prices.
      client
        .get('ticker/24hr', { ...(market === 'spot' && { type: 'MINI' }) })
        .catch(() => []),
    ]).then(([info, tickers]) =>
      mergeSymbols(
        (info as { symbols: RawSymbol[] }).symbols,
        tickers as RawTicker[],
      ),
    );
    result.catch(() => loaded.delete(market));
    loaded.set(market, result);
  }
  return result;
}

/** Index candles belong to the underlying pair: contracts of one pair collapse into one entry. */
export function symbolsForKind(
  symbols: SymbolInfo[],
  kind: KlineKind,
): SymbolInfo[] {
  if (kind !== 'index') return symbols;
  const pairs = new Map<string, SymbolInfo>();
  for (const info of symbols)
    if (!pairs.has(info.pair))
      pairs.set(info.pair, {
        ...info,
        symbol: info.pair,
        delivery: undefined,
      });
  return [...pairs.values()];
}

/** Prefix matches first, each group keeping the turnover order of the list. */
export function searchSymbols(
  symbols: SymbolInfo[],
  query: string,
): SymbolInfo[] {
  const text = query.toUpperCase().replace(/[\s/-]/g, '');
  if (!text) return symbols;
  const rank = ({ symbol, base }: SymbolInfo) =>
    symbol === text || base === text
      ? 0
      : symbol.startsWith(text)
        ? 1
        : symbol.includes(text)
          ? 2
          : 3;
  return symbols
    .map((info) => ({ info, rank: rank(info) }))
    .filter((entry) => entry.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.info);
}
