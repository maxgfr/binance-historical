import { useEffect, useMemo, useRef, useState } from 'react';
import { MARKETS } from '@core/config';
import type { KlineKind, Market } from '@core/types';
import { CandleChart } from './components/CandleChart';
import { CandleTable } from './components/CandleTable';
import { Compare } from './components/Compare';
import { ExportPanel } from './components/ExportPanel';
import {
  useCandles,
  useMediaQuery,
  useSymbols,
  useTheme,
} from './components/hooks';
import type { Theme } from './components/hooks';
import { Icon } from './components/Icon';
import { Insights } from './components/Insights';
import { Notice } from './components/Notice';
import { Segmented } from './components/Segmented';
import { SymbolPicker } from './components/SymbolPicker';
import { intervalsFor } from './data/candles';
import { saveBlob } from './download/sink';
import { pricePrecision, summarize, summaryDays } from './lib/chart-data';
import type { RangeSummary } from './lib/chart-data';
import { formatChange, formatCompact, formatPrice } from './lib/number';
import { DAY, formatTime, startOfDay } from './lib/time';
import {
  defaultPair,
  defaultVersus,
  readState,
  writeState,
} from './lib/url-state';
import type { View, ViewState } from './lib/url-state';

const REPOSITORY = 'https://github.com/maxgfr/binance-historical';
const MARKET_OPTIONS: { value: Market; label: string }[] = [
  { value: 'spot', label: 'Spot' },
  { value: 'usd-m', label: 'USDⓈ-M' },
  { value: 'coin-m', label: 'COIN-M' },
];
const KIND_LABELS: Record<KlineKind, string> = {
  trade: 'Trades',
  mark: 'Mark price',
  index: 'Index price',
  premium: 'Premium index',
};
const VIEW_OPTIONS: { value: View; label: string }[] = [
  { value: 'chart', label: 'Chart' },
  { value: 'table', label: 'Table' },
  { value: 'insights', label: 'Insights' },
  { value: 'compare', label: 'Compare' },
];
const THEMES: Record<Theme, { next: Theme; icon: 'system' | 'sun' | 'moon' }> =
  {
    system: { next: 'light', icon: 'system' },
    light: { next: 'dark', icon: 'sun' },
    dark: { next: 'system', icon: 'moon' },
  };

function defaultState(): ViewState {
  const tomorrow = startOfDay(Date.now()) + DAY;
  return {
    market: 'spot',
    kind: 'trade',
    pair: 'BTCUSDT',
    interval: '1d',
    view: 'chart',
    averages: false,
    logarithmic: false,
    start: tomorrow - 30 * DAY,
    end: tomorrow,
  };
}

export function App() {
  const [state, setState] = useState(() =>
    readState(location.search, defaultState()),
  );
  const { market, kind, pair, interval, view, averages, logarithmic } = state;
  const { start, end } = state;
  const change = (next: Partial<ViewState>) =>
    setState((now) => ({ ...now, ...next }));
  useEffect(() => {
    // Dragging an export date changes the state many times per second.
    const timer = setTimeout(
      () => history.replaceState(null, '', writeState(state)),
      150,
    );
    return () => clearTimeout(timer);
  }, [state]);

  const { theme, dark, setTheme } = useTheme();
  const wide = useMediaQuery('(min-width: 64rem)');
  const [panelOpen, setPanelOpen] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const symbols = useSymbols(market, kind);
  const candles = useCandles({ market, kind, pair, interval });
  const [window, setWindow] = useState<{ from: number; to: number }>();

  // The symbol kept across a change of market is a guess until the list confirms it.
  const guessed = useRef(false);
  useEffect(() => {
    if (!guessed.current || !symbols.data) return;
    guessed.current = false;
    if (!symbols.data.some((info) => info.symbol === pair))
      change({ pair: defaultPair(market) });
  }, [symbols.data, market, pair]);

  const base =
    symbols.data?.find((info) => info.symbol === pair)?.base ??
    pair.replace(/(USDT|USDC|USD(_.*)?|BTC)$/, '');
  const changeMarket = (next: Market) => {
    guessed.current = true;
    const { intervals } = MARKETS[next];
    change({
      market: next,
      kind: 'trade',
      pair: next === 'coin-m' ? `${base}USD_PERP` : `${base}USDT`,
      interval: intervals.includes(interval) ? interval : '1m',
      versus: undefined,
    });
  };
  const changeKind = (next: KlineKind) => {
    let symbol = pair;
    // Index candles are named after the pair, the others after a contract of that pair.
    if (market === 'coin-m' && next === 'index') symbol = pair.split('_')[0];
    if (market === 'coin-m' && kind === 'index' && next !== 'index')
      symbol = `${pair}_PERP`;
    change({ kind: next, pair: symbol, versus: undefined });
  };

  const summary = useMemo(
    () => window && summarize(candles.candles, window.from, window.to),
    [candles.candles, window],
  );
  const precision = useMemo(
    () => pricePrecision(candles.candles),
    [candles.candles],
  );
  const last = candles.candles.at(-1);
  const range = { start, end };
  /** The views that show the candles of the chosen interval. */
  const detailed = view === 'chart' || view === 'table';
  const versus = state.versus ?? defaultVersus(state);
  const snapshot = useRef<(() => HTMLCanvasElement) | null>(null);
  const saveImage = () =>
    snapshot
      .current?.()
      .toBlob(
        (blob) => blob && saveBlob(blob, `${pair}_${interval}.png`),
        'image/png',
      );
  const loading = candles.status === 'loading';
  const empty = candles.status === 'ready' && !candles.candles.length;

  useEffect(() => {
    if (wide || !panelOpen) return;
    panel.current?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector(':popover-open'))
        setPanelOpen(false);
    };
    addEventListener('keydown', close);
    return () => removeEventListener('keydown', close);
  }, [wide, panelOpen]);
  const covered = !wide && panelOpen;

  return (
    <div className="flex h-dvh flex-col">
      <header
        inert={covered}
        className="flex shrink-0 items-center gap-3 px-3 pt-3 sm:px-4"
      >
        <h1 className="hidden font-semibold tracking-tight sm:block">
          binance-historical
        </h1>
        <Segmented
          label="Market"
          options={MARKET_OPTIONS}
          value={market}
          onChange={changeMarket}
        />
        <div className="ml-auto flex items-center">
          <button
            type="button"
            className="button button-quiet w-9 px-0"
            aria-label={`Theme: ${theme}. Switch to ${THEMES[theme].next}`}
            title={`Theme: ${theme}`}
            onClick={() => setTheme(THEMES[theme].next)}
          >
            <Icon name={THEMES[theme].icon} />
          </button>
          <a
            href={REPOSITORY}
            className="button button-quiet max-sm:w-9 max-sm:px-0"
            aria-label="Source code and CLI on GitHub"
          >
            <Icon name="code" />
            <span className="max-sm:hidden">CLI and source</span>
          </a>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 gap-3 p-3 sm:px-4">
        <main
          inert={covered}
          className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-surface"
        >
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line p-2">
            <SymbolPicker
              symbols={symbols}
              label={`Symbol: ${pair}. Change it`}
              shortcut
              className="flex h-9 items-center gap-2 rounded-lg px-2 text-base font-semibold transition-colors hover:bg-raised"
              onPick={(symbol) => change({ pair: symbol })}
            >
              {pair}
              <Icon name="chevron" />
            </SymbolPicker>
            {last && !candles.stale && (
              <p className="text-base font-medium" data-testid="last-price">
                <span className="sr-only">Last price </span>
                {formatPrice(Number(last.close), precision)}
              </p>
            )}
            {MARKETS[market].kinds.length > 1 && (
              <select
                aria-label="Price type"
                className="field w-auto"
                value={kind}
                onChange={(event) =>
                  changeKind(event.target.value as KlineKind)
                }
              >
                {MARKETS[market].kinds.map((value) => (
                  <option key={value} value={value}>
                    {KIND_LABELS[value]}
                  </option>
                ))}
              </select>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2">
              {(view === 'chart' || view === 'compare') && (
                <div className="flex items-center gap-3">
                  {view === 'chart' && (
                    <Toggle
                      label="Moving averages"
                      short="MA"
                      checked={averages}
                      onChange={(next) => change({ averages: next })}
                    />
                  )}
                  <Toggle
                    label="Log scale"
                    short="Log"
                    checked={logarithmic}
                    onChange={(next) => change({ logarithmic: next })}
                  />
                  {view === 'chart' && (
                    <button
                      type="button"
                      className="button button-quiet w-9 px-0"
                      aria-label="Save the chart as an image"
                      title="Save the chart as an image"
                      disabled={!candles.candles.length || candles.stale}
                      onClick={saveImage}
                    >
                      <Icon name="image" />
                    </button>
                  )}
                </div>
              )}
              <Segmented
                label="View"
                options={VIEW_OPTIONS}
                value={view}
                onChange={(next) => change({ view: next })}
              />
            </div>
            {detailed && (
              <div className="w-full overflow-x-auto [scrollbar-width:none]">
                <Segmented
                  label="Interval"
                  options={intervalsFor(market).map((value) => ({
                    value,
                    label: value,
                  }))}
                  value={interval}
                  onChange={(next) => change({ interval: next })}
                />
              </div>
            )}
          </div>

          {view === 'insights' && (
            <div className="relative min-h-0 flex-1">
              <Insights series={{ market, kind, pair, interval }} dark={dark} />
            </div>
          )}
          {view === 'compare' && (
            <div className="relative min-h-0 flex-1">
              <Compare
                series={{ market, kind, pair, interval }}
                versus={versus}
                onVersusChange={(next) => change({ versus: next })}
                symbols={symbols}
                dark={dark}
                logarithmic={logarithmic}
              />
            </div>
          )}
          <div
            hidden={!detailed}
            className="relative min-h-0 flex-1"
            aria-busy={loading || candles.loadingOlder}
          >
            <div
              className={`absolute inset-0 transition-opacity duration-200 ${loading && candles.candles.length ? 'opacity-40' : ''}`}
              inert={loading || undefined}
            >
              {detailed &&
                candles.candles.length > 0 &&
                (view === 'chart' ? (
                  <CandleChart
                    series={candles.series}
                    candles={candles.candles}
                    complete={candles.complete}
                    averages={averages}
                    logarithmic={logarithmic}
                    snapshot={snapshot}
                    dark={dark}
                    range={range}
                    onRangeChange={change}
                    onVisible={(from, to) => setWindow({ from, to })}
                    onNeedOlder={candles.loadOlder}
                  />
                ) : (
                  <CandleTable
                    series={candles.series}
                    candles={candles.candles}
                    onNeedOlder={candles.loadOlder}
                  />
                ))}
            </div>
            {loading && !candles.candles.length && <ChartSkeleton />}
            {candles.status === 'error' && (
              <Notice
                title={`${pair} did not load`}
                text={candles.error!}
                onRetry={candles.retry}
              />
            )}
            {empty && (
              <Notice
                title={`No candles for ${pair}`}
                text="Binance knows this symbol but returned no history for this interval. Pick another interval or symbol."
              />
            )}
            {candles.olderError && (
              <div
                role="alert"
                className="absolute bottom-10 left-3 z-10 flex max-w-sm items-center gap-3 rounded-lg bg-raised p-2 pl-3"
              >
                <p>Older candles did not load. {candles.olderError}</p>
                <button
                  type="button"
                  className="button button-outline"
                  onClick={() => candles.loadOlder(true)}
                >
                  Retry
                </button>
              </div>
            )}
          </div>

          <footer className="flex shrink-0 items-center gap-4 border-t border-line px-3 py-2 text-xs text-ink-3">
            {view === 'chart' && summary && !candles.stale ? (
              <Summary
                summary={summary}
                interval={interval}
                precision={precision}
              />
            ) : (
              <p>
                {detailed
                  ? candles.complete && !empty
                    ? 'Full history loaded.'
                    : ''
                  : 'From daily candles.'}
              </p>
            )}
            <p className="ml-auto text-right whitespace-nowrap max-md:hidden">
              Not affiliated with Binance
            </p>
          </footer>
        </main>

        {covered && (
          <div
            className="fixed inset-0 z-20 bg-black/50"
            onClick={() => setPanelOpen(false)}
          />
        )}
        <aside
          ref={panel}
          tabIndex={-1}
          aria-label="Download"
          inert={!wide && !panelOpen}
          className="flex w-80 shrink-0 flex-col overflow-hidden rounded-xl bg-surface outline-none max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-30 max-lg:max-h-[88dvh] max-lg:w-auto max-lg:rounded-b-none max-lg:transition-transform max-lg:duration-200 max-lg:ease-out max-lg:inert:translate-y-full"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3">
            <h2 className="text-base font-semibold">Download</h2>
            <button
              type="button"
              className="button button-quiet -my-2 -mr-2 w-9 px-0 lg:hidden"
              aria-label="Close"
              onClick={() => setPanelOpen(false)}
            >
              <Icon name="close" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <ExportPanel
              series={{ market, kind, pair, interval }}
              symbols={symbols}
              range={range}
              onRangeChange={change}
              visible={
                view === 'chart' && summary ? summaryDays(summary) : undefined
              }
            />
          </div>
        </aside>
      </div>

      <div
        inert={covered}
        className="flex shrink-0 items-center gap-3 px-3 pb-3 sm:px-4 lg:hidden"
      >
        <button
          type="button"
          className="button button-primary h-11 w-full"
          aria-expanded={panelOpen}
          onClick={() => setPanelOpen(true)}
        >
          <Icon name="download" /> Download candles
        </button>
      </div>
    </div>
  );
}

function Summary({
  summary,
  interval,
  precision,
}: {
  summary: RangeSummary;
  interval: ViewState['interval'];
  precision: number;
}) {
  const { from, to, change, high, low, volume } = summary;
  const items: [string, string, string?][] = [
    [
      'Change',
      formatChange(change),
      change < 0 ? 'text-down-ink' : 'text-up-ink',
    ],
    ['High', formatPrice(high, precision)],
    ['Low', formatPrice(low, precision)],
  ];
  if (volume !== undefined) items.push(['Volume', formatCompact(volume)]);
  return (
    <dl
      className="flex flex-wrap gap-x-4 gap-y-0.5"
      aria-label="Candles on screen"
      data-testid="summary"
    >
      <div>
        <dt className="sr-only">On screen</dt>
        <dd className="text-ink-2">
          {formatTime(from, interval)} to {formatTime(to, interval)}
        </dd>
      </div>
      {items.map(([name, value, color = 'text-ink']) => (
        <div key={name} className="flex gap-1">
          <dt>{name}</dt>
          <dd className={`font-medium ${color}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Toggle({
  label,
  short,
  checked,
  onChange,
}: {
  label: string;
  /** Shown on phones. */
  short: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex h-9 cursor-pointer items-center gap-2 text-ink-2 transition-colors hover:text-ink">
      <input
        type="checkbox"
        className="size-4"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="max-sm:sr-only">{label}</span>
      <span className="sm:hidden" aria-hidden="true">
        {short}
      </span>
    </label>
  );
}

function ChartSkeleton() {
  const heights = [38, 44, 41, 52, 60, 55, 63, 71, 66, 58, 49, 54, 62, 70, 76];
  return (
    <div
      role="status"
      aria-label="Loading candles"
      className="absolute inset-0 flex items-end gap-[3%] px-[4%] pb-16"
    >
      {heights.map((height, i) => (
        <div
          key={i}
          className="skeleton flex-1"
          style={{ height: `${height}%`, animationDelay: `${i * 40}ms` }}
        />
      ))}
    </div>
  );
}
