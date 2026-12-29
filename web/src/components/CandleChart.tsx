import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  createChart,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
} from 'lightweight-charts';
import type { RefObject } from 'react';
import type {
  IChartApi,
  ISeriesApi,
  Logical,
  UTCTimestamp,
} from 'lightweight-charts';
import type { Candle } from '@core/klines';
import type { Series } from '../data/client';
import {
  BASE_OPTIONS,
  fade,
  frameOptions,
  readColor,
} from '../lib/chart-theme';
import {
  indexToTime,
  movingAverage,
  pricePrecision,
  timeToIndex,
} from '../lib/chart-data';
import { formatChange, formatCompact, formatPrice } from '../lib/number';
import { DAY, formatTime, startOfDay, toDay } from '../lib/time';

interface Props {
  series: Series;
  candles: Candle[];
  /** The first candle is the first one that exists. */
  complete: boolean;
  averages: boolean;
  logarithmic: boolean;
  dark: boolean;
  /** Receives the function that draws the current view as a picture. */
  snapshot: RefObject<(() => HTMLCanvasElement) | null>;
  /** Dates of the export, drawn as a band whose edges can be dragged. */
  range: { start: number; end: number };
  onRangeChange: (range: { start: number; end: number }) => void;
  /** Visible candle indices, after every scroll, zoom or load. */
  onVisible: (from: number, to: number) => void;
  onNeedOlder: () => void;
}
interface Parts {
  chart: IChartApi;
  price: ISeriesApi<'Candlestick'>;
  volume: ISeriesApi<'Histogram'>;
  fast: ISeriesApi<'Line'>;
  slow: ISeriesApi<'Line'>;
}

const seconds = (time: number) => (time / 1000) as UTCTimestamp;
/** The library converts whole indices only: two of them give the line for all the others. */
function axis(chart: IChartApi) {
  const scale = chart.timeScale();
  const origin = scale.logicalToCoordinate(0 as Logical) ?? 0;
  const next = scale.logicalToCoordinate(1 as Logical) ?? 0;
  return { origin, spacing: next - origin || 1 };
}

/** Puts a chart, whose background is transparent, on a titled card. */
function frame(chart: HTMLCanvasElement, title: string): HTMLCanvasElement {
  const scale = devicePixelRatio || 1;
  const margin = 16 * scale;
  const header = 40 * scale;
  const canvas = document.createElement('canvas');
  canvas.width = chart.width + 2 * margin;
  canvas.height = chart.height + header + margin;
  const context = canvas.getContext('2d')!;
  context.fillStyle = readColor('--surface');
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.textBaseline = 'middle';
  context.fillStyle = readColor('--ink');
  context.font = `600 ${15 * scale}px 'Geist Variable', system-ui, sans-serif`;
  context.fillText(title, margin, header / 2);
  context.textAlign = 'right';
  context.fillStyle = readColor('--ink-3');
  context.font = `${11 * scale}px 'Geist Variable', system-ui, sans-serif`;
  context.fillText(
    'binance-historical.maxgfr.fr',
    canvas.width - margin,
    header / 2,
  );
  context.drawImage(chart, margin, header);
  return canvas;
}

function chartColors() {
  const up = readColor('--up');
  const down = readColor('--down');
  return {
    up,
    down,
    upVolume: fade(up, 0.45),
    downVolume: fade(down, 0.45),
    ink: readColor('--ink-2'),
    accent: readColor('--accent'),
  };
}

export function CandleChart({
  series,
  candles,
  complete,
  averages,
  logarithmic,
  dark,
  snapshot,
  range,
  onRangeChange,
  onVisible,
  onNeedOlder,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const parts = useRef<Parts>(undefined);
  const shown = useRef<{ key: string; candles: Candle[] }>({
    key: '',
    candles: [],
  });
  const [hovered, setHovered] = useState<number>();
  const [layout, setLayout] = useState({
    start: 0,
    end: 0,
    width: 0,
    height: 0,
  });
  const key = [series.market, series.kind, series.pair, series.interval].join();
  const { interval } = series;
  const precision = useMemo(() => pricePrecision(candles), [candles]);

  // The chart calls back long after a render: it must see the current props.
  const live = useRef({ candles, interval, range, onVisible, onNeedOlder });
  live.current = { candles, interval, range, onVisible, onNeedOlder };

  const place = useRef(() => {});
  place.current = () => {
    const { chart } = parts.current ?? {};
    if (!chart || !container.current) return;
    const scale = chart.timeScale();
    const { origin, spacing } = axis(chart);
    const x = (time: number) =>
      // A candle spans half a bar on each side of its index.
      origin + (timeToIndex(candles, interval, time) - 0.5) * spacing;
    const next = {
      start: x(range.start),
      end: x(range.end),
      width: scale.width(),
      height: container.current.clientHeight - scale.height(),
    };
    setLayout((now) =>
      Object.entries(next).every(
        ([name, value]) => now[name as keyof typeof now] === value,
      )
        ? now
        : next,
    );
  };

  useEffect(() => {
    const chart = createChart(container.current!, {
      ...BASE_OPTIONS,
      crosshair: { mode: CrosshairMode.Normal },
      timeScale: {
        ...BASE_OPTIONS.timeScale,
        rightOffset: 4,
        minBarSpacing: 0.5,
      },
    });
    parts.current = {
      chart,
      price: chart.addSeries(CandlestickSeries, { borderVisible: false }, 0),
      fast: chart.addSeries(
        LineSeries,
        {
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        0,
      ),
      slow: chart.addSeries(
        LineSeries,
        {
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        0,
      ),
      volume: chart.addSeries(
        HistogramSeries,
        {
          priceFormat: { type: 'volume' },
          priceLineVisible: false,
          lastValueVisible: false,
        },
        1,
      ),
    };
    chart.panes()[0].setStretchFactor(4);
    chart.panes()[1].setStretchFactor(1);
    const scale = chart.timeScale();
    scale.subscribeVisibleLogicalRangeChange((visible) => {
      place.current();
      if (!visible || !live.current.candles.length) return;
      live.current.onVisible(visible.from, visible.to);
      if (visible.from < 50) live.current.onNeedOlder();
    });
    scale.subscribeSizeChange(() => place.current());
    chart.subscribeCrosshairMove(({ time, logical }) =>
      setHovered(
        time === undefined || logical === undefined ? undefined : logical,
      ),
    );
    return () => {
      chart.remove();
      parts.current = undefined;
      shown.current = { key: '', candles: [] };
    };
  }, []);

  useEffect(() => {
    const { chart, price, volume, fast, slow } = parts.current!;
    const colors = chartColors();
    chart.applyOptions(frameOptions());
    price.applyOptions({
      upColor: colors.up,
      downColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
      priceFormat: {
        type: 'custom',
        formatter: (value: number) => formatPrice(value, precision),
        minMove: 1 / 10 ** precision,
      },
    });
    fast.applyOptions({ color: colors.accent, visible: averages });
    slow.applyOptions({ color: colors.ink, visible: averages });

    const bar = (candle: Candle) => ({
      time: seconds(candle.openTime),
      open: Number(candle.open),
      high: Number(candle.high),
      low: Number(candle.low),
      close: Number(candle.close),
    });
    const column = (candle: Candle) => ({
      time: seconds(candle.openTime),
      value: 'volume' in candle ? Number(candle.volume) : 0,
      color:
        Number(candle.close) >= Number(candle.open)
          ? colors.upVolume
          : colors.downVolume,
    });
    const before = shown.current;
    const fresh = before.key !== key;
    price.setData(candles.map(bar));
    const hasVolume = !!candles[0] && 'volume' in candles[0];
    volume.setData(hasVolume ? candles.map(column) : []);
    chart.panes()[1]?.setStretchFactor(hasVolume ? 1 : 0.001);
    const line = (length: number) =>
      averages
        ? movingAverage(candles, length).map(({ index, value }) => ({
            time: seconds(candles[index].openTime),
            value,
          }))
        : [];
    fast.setData(line(20));
    slow.setData(line(50));
    if (fresh && candles.length) {
      // Not limited to the candles at hand: a few of them must not fill the screen.
      const visible = Math.max(60, Math.round(chart.timeScale().width() / 7));
      chart.priceScale('right').applyOptions({ autoScale: true });
      chart.timeScale().setVisibleLogicalRange({
        from: candles.length - visible,
        to: candles.length + 3,
      });
    }
    shown.current = { key, candles };
    place.current();
  }, [candles, averages, dark, precision, key]);

  useEffect(() => {
    parts.current!.chart.priceScale('right').applyOptions({
      mode: logarithmic ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
    });
  }, [logarithmic]);
  useEffect(() => {
    snapshot.current = () =>
      frame(
        parts.current!.chart.takeScreenshot(),
        `${series.pair}  ${interval}`,
      );
    return () => {
      snapshot.current = null;
    };
  }, [snapshot, series.pair, interval]);
  useEffect(() => {
    parts.current!.chart.applyOptions({
      timeScale: { fixLeftEdge: complete },
    });
  }, [complete]);

  useEffect(() => place.current(), [range.start, range.end]);

  const drag = (edge: 'start' | 'end', x: number) => {
    const { chart } = parts.current!;
    const left = container.current!.getBoundingClientRect().left;
    const { origin, spacing } = axis(chart);
    const index = (x - left - origin) / spacing + 0.5;
    const time = indexToTime(candles, interval, index);
    move(edge, startOfDay(time + DAY / 2));
  };
  const move = (edge: 'start' | 'end', time: number) => {
    const next =
      edge === 'start'
        ? { ...range, start: Math.max(0, Math.min(time, range.end - DAY)) }
        : { ...range, end: Math.max(time, range.start + DAY) };
    if (next.start !== range.start || next.end !== range.end)
      onRangeChange(next);
  };

  const index =
    hovered !== undefined && candles[hovered] ? hovered : candles.length - 1;
  const candle = candles[index] as Candle | undefined;
  const clamp = (x: number) => Math.min(Math.max(x, 0), layout.width);
  const bandStart = clamp(layout.start);
  const bandEnd = clamp(layout.end);
  // A band over the whole view would tint everything and tell nothing.
  const partial = layout.start > 0 || layout.end < layout.width;

  return (
    <div className="absolute inset-0 overflow-hidden">
      <div
        ref={container}
        className="absolute inset-0"
        role="figure"
        aria-label={`Candlestick chart of ${series.pair}, ${interval}. The Table view lists the same candles.`}
      />
      <div
        className="pointer-events-none absolute top-0 left-0 z-[3] overflow-hidden"
        style={{ width: layout.width, height: layout.height }}
      >
        {partial && bandEnd > bandStart && (
          <div
            data-testid="export-band"
            className="absolute inset-y-0 bg-accent-wash"
            style={{ left: bandStart, width: bandEnd - bandStart }}
          />
        )}
        {(['start', 'end'] as const).map((edge) => {
          const x = layout[edge];
          if (x < 0 || x > layout.width) return null;
          return (
            <div
              key={edge}
              role="slider"
              tabIndex={0}
              aria-label={edge === 'start' ? 'Export start' : 'Export end'}
              aria-valuemin={edge === 'start' ? 0 : range.start / DAY + 1}
              aria-valuemax={
                edge === 'start' ? range.end / DAY - 1 : range.end / DAY + 3650
              }
              aria-valuenow={range[edge] / DAY}
              aria-valuetext={toDay(range[edge])}
              title="Drag to change the dates to export"
              className="group pointer-events-auto absolute inset-y-0 w-6 -translate-x-1/2 cursor-ew-resize touch-none"
              style={{ left: x }}
              onPointerDown={(event) => {
                event.preventDefault();
                event.currentTarget.focus({ preventScroll: true });
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId))
                  drag(edge, event.clientX);
              }}
              onKeyDown={(event) => {
                const days = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
                if (!days) return;
                event.preventDefault();
                move(edge, range[edge] + days * DAY * (event.shiftKey ? 7 : 1));
              }}
            >
              <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-accent" />
              <span className="absolute top-1/2 left-1/2 h-8 w-2 -translate-1/2 rounded-full bg-accent ring-2 ring-surface" />
            </div>
          );
        })}
      </div>
      {candle && (
        <Readout
          candle={candle}
          interval={interval}
          precision={precision}
          averages={averages}
        />
      )}
    </div>
  );
}

function Readout({
  candle,
  interval,
  precision,
  averages,
}: {
  candle: Candle;
  interval: Series['interval'];
  precision: number;
  averages: boolean;
}) {
  const open = Number(candle.open);
  const change = open ? (Number(candle.close) - open) / Math.abs(open) : 0;
  const values: [string, string][] = [
    ['Open', formatPrice(open, precision)],
    ['High', formatPrice(Number(candle.high), precision)],
    ['Low', formatPrice(Number(candle.low), precision)],
    ['Close', formatPrice(Number(candle.close), precision)],
  ];
  if ('volume' in candle)
    values.push(['Volume', formatCompact(Number(candle.volume))]);
  return (
    <dl className="pointer-events-none absolute top-1 left-1 z-[4] flex max-w-[calc(100%-6rem)] flex-wrap gap-x-3 gap-y-0.5 rounded-md bg-surface/85 px-2 py-1 text-xs text-ink-3">
      <div>
        <dt className="sr-only">Time (UTC)</dt>
        <dd className="text-ink-2">{formatTime(candle.openTime, interval)}</dd>
      </div>
      {values.map(([name, value]) => (
        <div key={name} className="flex gap-1">
          <dt>{name}</dt>
          <dd className="font-medium text-ink">{value}</dd>
        </div>
      ))}
      <div>
        <dt className="sr-only">Change</dt>
        <dd
          className={`font-medium ${change < 0 ? 'text-down-ink' : 'text-up-ink'}`}
        >
          {formatChange(change)}
        </dd>
      </div>
      {averages && (
        <div className="flex gap-3">
          <dt className="sr-only">Moving averages</dt>
          <dd className="flex items-center gap-1">
            <span className="w-4 border-t-2 border-accent" /> MA 20
          </dd>
          <dd className="flex items-center gap-1">
            <span className="w-4 border-t-2 border-dashed border-ink-2" /> MA 50
          </dd>
        </div>
      )}
    </dl>
  );
}
