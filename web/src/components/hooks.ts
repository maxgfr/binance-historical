import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Candle } from '@core/klines';
import type { KlineKind, Market } from '@core/types';
import {
  loadAvailability,
  loadBefore,
  loadLatest,
  loadSince,
  mergeCandles,
} from '../data/candles';
import type { Availability } from '../data/candles';
import type { Series } from '../data/client';
import { describeError, isAbort } from '../data/errors';
import { loadSymbols, symbolsForKind } from '../data/symbols';
import type { SymbolInfo } from '../data/symbols';
import { approximateMs } from '../lib/time';

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const media = matchMedia(query);
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    },
    () => matchMedia(query).matches,
  );
}

export type Theme = 'system' | 'light' | 'dark';
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(
    () => (document.documentElement.dataset.theme as Theme) ?? 'system',
  );
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const change = (next: Theme) => {
    if (next === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('theme', next);
    } catch {
      // Storage is blocked: the choice lasts until the page closes.
    }
    setTheme(next);
  };
  return {
    theme,
    dark: theme === 'system' ? systemDark : theme === 'dark',
    setTheme: change,
  };
}

export interface Loadable<T> {
  data?: T;
  error?: string;
  retry: () => void;
}
export function useSymbols(
  market: Market,
  kind: KlineKind,
): Loadable<SymbolInfo[]> {
  const [state, setState] = useState<{
    market: Market;
    data?: SymbolInfo[];
    error?: string;
  }>({ market });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    loadSymbols(market).then(
      (data) => current && setState({ market, data }),
      (error) => current && setState({ market, error: describeError(error) }),
    );
    return () => {
      current = false;
    };
  }, [market, attempt]);
  const { data, error } =
    state.market === market ? state : { data: undefined, error: undefined };
  return {
    data: data && symbolsForKind(data, kind),
    error,
    retry: () => {
      setState({ market });
      setAttempt((n) => n + 1);
    },
  };
}

/** First and last month of each pair; pairs that cannot be read are left out. */
export function useAvailability(
  market: Market,
  kind: KlineKind,
  pairs: string[],
): ReadonlyMap<string, Availability> {
  const [known, setKnown] = useState<ReadonlyMap<string, Availability>>(
    new Map(),
  );
  const key = (pair: string) => [market, kind, pair].join();
  const wanted = pairs.map(key).join(' ');
  useEffect(() => {
    let current = true;
    for (const pair of pairs)
      loadAvailability({ market, kind, pair }).then(
        (found) =>
          current &&
          found &&
          setKnown((map) =>
            map.has(key(pair)) ? map : new Map(map).set(key(pair), found),
          ),
        // The chart reports the same failure, with a way to retry.
        () => undefined,
      );
    return () => {
      current = false;
    };
    // `wanted` stands for the three arguments.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  return new Map(
    pairs.flatMap((pair) => {
      const found = known.get(key(pair));
      return found ? [[pair, found] as const] : [];
    }),
  );
}

/** Runs `load` whenever `key` changes, and keeps only the answer to the last key. */
export function useLoad<T>(key: string, load: () => Promise<T>): Loadable<T> {
  const [state, setState] = useState<{
    key: string;
    data?: T;
    error?: string;
  }>({ key });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    let current = true;
    latest.current().then(
      (data) => current && setState({ key, data }),
      (error) => current && setState({ key, error: describeError(error) }),
    );
    return () => {
      current = false;
    };
  }, [key, attempt]);
  const retry = () => {
    setState({ key });
    setAttempt((n) => n + 1);
  };
  return state.key === key
    ? { data: state.data, error: state.error, retry }
    : { retry };
}

export interface CandlesState {
  /** Series the candles belong to: the previous one while a new one loads. */
  series: Series;
  candles: Candle[];
  status: 'loading' | 'ready' | 'error';
  error?: string;
  /** Older candles are being requested. */
  loadingOlder: boolean;
  /** Nothing exists before the first candle. */
  complete: boolean;
  olderError?: string;
}
const same = (a: Series, b: Series) =>
  a.market === b.market &&
  a.kind === b.kind &&
  a.pair === b.pair &&
  a.interval === b.interval;

export function useCandles(series: Series) {
  const { market, kind, pair, interval } = series;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<CandlesState>({
    series,
    candles: [],
    status: 'loading',
    loadingOlder: false,
    complete: false,
  });
  const latest = useRef(state);
  latest.current = state;
  const controller = useRef(new AbortController());

  useEffect(() => {
    const wanted: Series = { market, kind, pair, interval };
    const abort = new AbortController();
    controller.current = abort;
    const { signal } = abort;
    setState((s) => ({
      ...s,
      status: 'loading',
      error: undefined,
      olderError: undefined,
      loadingOlder: false,
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = approximateMs(interval);
    const delay = interval === '1s' ? 2000 : 5000;

    const refresh = async () => {
      const last = latest.current.candles.at(-1);
      if (last && document.visibilityState === 'visible') {
        try {
          const next = await loadSince(wanted, last.openTime, signal);
          if (signal.aborted) return;
          setState((s) => ({ ...s, candles: mergeCandles(s.candles, next) }));
        } catch {
          // The next refresh tries again; the candles on screen stay valid.
        }
      }
      if (!signal.aborted) timer = setTimeout(refresh, delay);
    };
    loadLatest(wanted, signal).then(
      (candles) => {
        if (signal.aborted) return;
        setState({
          series: wanted,
          candles,
          status: 'ready',
          loadingOlder: false,
          complete: !candles.length,
        });
        // Delisted symbols have nothing new to show.
        const last = candles.at(-1);
        if (last && Date.now() - last.closeTime < 100 * step + 3600000)
          timer = setTimeout(refresh, delay);
      },
      (error) => {
        if (signal.aborted || isAbort(error)) return;
        setState({
          series: wanted,
          candles: [],
          status: 'error',
          error: describeError(error),
          loadingOlder: false,
          complete: false,
        });
      },
    );
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [market, kind, pair, interval, attempt]);

  /** After a failure, only a request of the user (`force`) tries again. */
  const loadOlder = (force = false) => {
    const now = latest.current;
    const first = now.candles[0];
    if (!first || now.status !== 'ready' || now.loadingOlder || now.complete)
      return;
    if (now.olderError && !force) return;
    const { signal } = controller.current;
    // Marked at once: the chart asks again on every frame of a drag.
    latest.current = { ...now, loadingOlder: true };
    setState((s) => ({ ...s, loadingOlder: true, olderError: undefined }));
    loadBefore(now.series, first.openTime, signal).then(
      (older) => {
        if (signal.aborted) return;
        setState((s) => ({
          ...s,
          candles: [...older, ...s.candles],
          loadingOlder: false,
          complete: !older.length,
        }));
      },
      (error) => {
        if (signal.aborted) return;
        setState((s) => ({
          ...s,
          loadingOlder: false,
          olderError: describeError(error),
        }));
      },
    );
  };
  return {
    ...state,
    stale: !same(state.series, series),
    loadOlder,
    retry: () => setAttempt((n) => n + 1),
  };
}
