import { KINDS, MARKETS, normalizePair, parseDate } from '@core/config';
import type { BinanceInterval, KlineKind, Market } from '@core/types';
import type { Series } from '../data/client';
import { toDay } from './time';

export const VIEWS = ['chart', 'table', 'insights', 'compare'] as const;
export type View = (typeof VIEWS)[number];
export const MAX_VERSUS = 4;

export interface ViewState extends Series {
  view: View;
  averages: boolean;
  logarithmic: boolean;
  /** Symbols of the comparison, next to `pair`; undefined until the user picks some. */
  versus?: string[];
  /** Dates of the export panel, midnight UTC. */
  start: number;
  end: number;
}

/** Reads a shared link; anything invalid falls back to its default. */
export function readState(search: string, defaults: ViewState): ViewState {
  const params = new URLSearchParams(search);
  const market = (
    Object.hasOwn(MARKETS, params.get('market') ?? '')
      ? params.get('market')
      : defaults.market
  ) as Market;
  const { intervals, kinds } = MARKETS[market];
  const kind = params.get('kind') as KlineKind;
  const interval = params.get('interval') as BinanceInterval;
  const date = (name: string): number | undefined => {
    try {
      return parseDate((params.get(name) ?? '').slice(0, 10)).getTime();
    } catch {
      return undefined;
    }
  };
  let pair = market === defaults.market ? defaults.pair : defaultPair(market);
  try {
    pair = normalizePair(params.get('symbol') ?? pair);
  } catch {
    // Keeps the default symbol.
  }
  const start = date('from') ?? defaults.start;
  const end = date('to') ?? defaults.end;
  return {
    market,
    kind:
      Object.hasOwn(KINDS, kind ?? '') && kinds.includes(kind) ? kind : 'trade',
    pair,
    interval: intervals.includes(interval) ? interval : defaults.interval,
    view: VIEWS.find((name) => name === params.get('view')) ?? 'chart',
    averages: params.get('ma') === '1',
    logarithmic: params.get('log') === '1',
    versus: readSymbols(params.get('vs')),
    ...(start < end
      ? { start, end }
      : { start: defaults.start, end: defaults.end }),
  };
}

function readSymbols(value: string | null): string[] | undefined {
  if (value === null) return undefined;
  const symbols = value.split(',').flatMap((symbol) => {
    try {
      return [normalizePair(symbol)];
    } catch {
      return [];
    }
  });
  return [...new Set(symbols)].slice(0, MAX_VERSUS);
}

export function writeState(state: ViewState): string {
  const params = new URLSearchParams({
    market: state.market,
    symbol: state.pair,
    interval: state.interval,
  });
  if (state.kind !== 'trade') params.set('kind', state.kind);
  if (state.view !== 'chart') params.set('view', state.view);
  if (state.averages) params.set('ma', '1');
  if (state.logarithmic) params.set('log', '1');
  if (state.versus) params.set('vs', state.versus.join(','));
  params.set('from', toDay(state.start));
  params.set('to', toDay(state.end));
  return `?${params}`;
}

export const defaultPair = (market: Market): string =>
  market === 'coin-m' ? 'BTCUSD_PERP' : 'BTCUSDT';

/** Familiar symbols to compare with, before the user picks others. */
export function defaultVersus({ market, kind, pair }: Series): string[] {
  const suffix =
    market !== 'coin-m' ? 'USDT' : kind === 'index' ? 'USD' : 'USD_PERP';
  return ['BTC', 'ETH', 'SOL']
    .map((base) => base + suffix)
    .filter((symbol) => symbol !== pair)
    .slice(0, 2);
}
