import { describe, expect, it } from 'vitest';
import { readState, writeState } from './url-state';
import type { ViewState } from './url-state';

const defaults: ViewState = {
  market: 'spot',
  kind: 'trade',
  pair: 'BTCUSDT',
  interval: '1d',
  view: 'chart',
  averages: false,
  logarithmic: false,
  start: Date.UTC(2024, 0, 1),
  end: Date.UTC(2024, 1, 1),
};

describe('shared links', () => {
  it('restore the state they were made from', () => {
    const state: ViewState = {
      market: 'coin-m',
      kind: 'index',
      pair: 'BTCUSD',
      interval: '4h',
      view: 'table',
      averages: true,
      logarithmic: true,
      versus: ['ETHUSD', 'SOLUSD'],
      start: Date.UTC(2023, 4, 1),
      end: Date.UTC(2023, 5, 1),
    };
    expect(readState(writeState(state), defaults)).toEqual(state);
    expect(readState(writeState(defaults), defaults)).toEqual(defaults);
  });
  it.each([
    ['nothing', ''],
    [
      'unknown values',
      '?market=__proto__&kind=toString&interval=7m&symbol=%3Cb%3E',
    ],
    ['futures kinds on Spot', '?market=spot&kind=mark'],
    ['reversed dates', '?from=2024-02-01&to=2024-01-01'],
    ['impossible dates', '?from=2024-02-31'],
  ])('ignore %s', (_, search) => {
    expect(readState(search, defaults)).toEqual(defaults);
  });
  it('drop unusable and repeated symbols from a comparison', () => {
    const { versus } = readState(
      '?vs=ethusdt,,%3Cb%3E,ETHUSDT,A,B,C,D',
      defaults,
    );
    expect(versus).toEqual(['ETHUSDT', 'A', 'B', 'C']);
    expect(readState('?vs=', defaults).versus).toEqual([]);
  });
  it('pick a symbol that exists on the market of the link', () => {
    expect(readState('?market=coin-m', defaults).pair).toBe('BTCUSD_PERP');
  });
});
