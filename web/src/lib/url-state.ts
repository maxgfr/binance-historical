import { KINDS, MARKETS, normalizePair, parseDate } from '@core/config';
import type { BinanceInterval, KlineKind, Market } from '@core/types';
import type { Series } from '../data/client';
import { toDay } from './time';

export interface ViewState extends Series {
  view: 'chart' | 'table';
  averages: boolean;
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
    view: params.get('view') === 'table' ? 'table' : 'chart',
    averages: params.get('ma') === '1',
    ...(start < end
      ? { start, end }
      : { start: defaults.start, end: defaults.end }),
  };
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
  params.set('from', toDay(state.start));
  params.set('to', toDay(state.end));
  return `?${params}`;
}

export const defaultPair = (market: Market): string =>
  market === 'coin-m' ? 'BTCUSD_PERP' : 'BTCUSDT';
