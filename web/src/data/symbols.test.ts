import { describe, expect, it } from 'vitest';
import { mergeSymbols, searchSymbols, symbolsForKind } from './symbols';

const raw = (symbol: string, quoteAsset: string, extra = {}) => ({
  symbol,
  baseAsset: symbol.slice(0, -quoteAsset.length),
  quoteAsset,
  status: 'TRADING',
  ...extra,
});
const ticker = (symbol: string, lastPrice: string, quoteVolume: string) => ({
  symbol,
  openPrice: '1',
  lastPrice,
  quoteVolume,
});

describe('symbols', () => {
  it('compares turnovers in dollars, and lists delisted symbols last', () => {
    const symbols = mergeSymbols(
      [
        raw('LUNAUSDT', 'USDT', { status: 'BREAK' }),
        raw('BTCIDR', 'IDR'),
        raw('ETHBTC', 'BTC'),
        raw('BTCUSDT', 'USDT'),
      ],
      [
        ticker('BTCIDR', '1600000000', '16000000000'),
        ticker('USDTIDR', '16000', '1'),
        ticker('ETHBTC', '0.05', '100'),
        ticker('BTCUSDT', '100000', '900000000'),
      ],
    );
    expect(symbols.map((s) => [s.symbol, Math.round(s.turnover)])).toEqual([
      ['BTCUSDT', 900000000],
      ['ETHBTC', 10000000],
      ['BTCIDR', 1000000],
      ['LUNAUSDT', 0],
    ]);
    expect(symbols[3]).toMatchObject({ active: false, last: undefined });
  });

  it('ranks exact and prefix matches first', () => {
    const symbols = mergeSymbols(
      [raw('WBTCUSDT', 'USDT'), raw('BTCUSDT', 'USDT'), raw('ETHUSDT', 'USDT')],
      [ticker('WBTCUSDT', '1', '99'), ticker('BTCUSDT', '1', '1')],
    );
    const found = searchSymbols(symbols, 'btc/usdt').map((s) => s.symbol);
    expect(found).toEqual(['BTCUSDT', 'WBTCUSDT']);
  });

  it('offers underlying pairs for index candles', () => {
    const symbols = mergeSymbols(
      [
        raw('BTCUSD_PERP', 'USD', { pair: 'BTCUSD' }),
        raw('BTCUSD_270326', 'USD', { pair: 'BTCUSD' }),
      ],
      [],
    );
    expect(symbolsForKind(symbols, 'index').map((s) => s.symbol)).toEqual([
      'BTCUSD',
    ]);
    expect(symbolsForKind(symbols, 'mark')).toHaveLength(2);
  });
});
