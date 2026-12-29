import { useEffect, useRef } from 'react';
import {
  BaselineSeries,
  createChart,
  CrosshairMode,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  TickMarkType,
} from 'lightweight-charts';
import type { IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts';
import {
  BASE_OPTIONS,
  fade,
  frameOptions,
  readColor,
} from '../lib/chart-theme';
import type { Point } from '../lib/insights';
import { formatChange } from '../lib/number';
import { MONTHS } from '../lib/time';

export interface Line {
  id: string;
  /** Name of a colour token. */
  color: string;
  points: Point[];
}
interface Props {
  label: string;
  lines: Line[];
  dark: boolean;
  /** For a fall, never above zero: fills between the line and zero. */
  area?: boolean;
  logarithmic?: boolean;
  /** Time under the pointer, or undefined when it leaves. */
  onHover?: (time: number | undefined) => void;
}

/** Ratios over time, drawn as percentages around a zero line. */
export function LineChart({
  label,
  lines,
  dark,
  area,
  logarithmic = false,
  onHover,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi>(undefined);
  const drawn = useRef<ISeriesApi<'Line' | 'Baseline'>[]>([]);
  const hover = useRef(onHover);
  hover.current = onHover;

  useEffect(() => {
    const created = createChart(container.current!, {
      ...BASE_OPTIONS,
      crosshair: { mode: CrosshairMode.Magnet },
      // The page scrolls; the whole period is always in view.
      handleScroll: false,
      handleScale: false,
      // Ten years of days are narrower than the default minimum.
      timeScale: { ...BASE_OPTIONS.timeScale, minBarSpacing: 0.01 },
    });
    chart.current = created;
    created.subscribeCrosshairMove(({ time }) =>
      hover.current?.(time === undefined ? undefined : Number(time) * 1000),
    );
    const scale = created.timeScale();
    const fit = () => scale.fitContent();
    scale.subscribeSizeChange(fit);
    return () => {
      created.remove();
      chart.current = undefined;
      drawn.current = [];
    };
  }, []);

  useEffect(() => {
    const target = chart.current!;
    target.applyOptions(frameOptions());
    const years = (lines[0]?.points.length ?? 0) > 1.5 * 365;
    target.applyOptions({
      timeScale: {
        tickMarkFormatter: (time: UTCTimestamp, type: TickMarkType) => {
          const date = new Date(time * 1000);
          if (type === TickMarkType.Year) return String(date.getUTCFullYear());
          // Over years, a day alone says nothing.
          return type === TickMarkType.Month || years
            ? MONTHS[date.getUTCMonth()]
            : String(date.getUTCDate());
        },
      },
    });
    target.priceScale('right').applyOptions({
      mode: logarithmic ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
    });
    // A logarithm needs positive values: the chart then holds growth factors.
    const zero = logarithmic ? 1 : 0;
    // No price falls by more than 100%, and a fall is never above zero.
    const possible = (ratio: number) =>
      ratio > -1 - 1e-9 && !(area && ratio > 1e-9);
    drawn.current.forEach((series) => target.removeSeries(series));
    drawn.current = lines.map((line, i) => {
      const color = readColor(line.color);
      const options = {
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        priceFormat: {
          type: 'custom',
          minMove: 0.0001,
          formatter: (value: number) => formatChange(value - zero),
          tickmarksFormatter: (values: number[]) =>
            values.map((value) =>
              possible(value - zero)
                ? formatChange(value - zero).replace(/\.?0+%$/, '%')
                : '',
            ),
        },
      } as const;
      const series = area
        ? target.addSeries(BaselineSeries, {
            ...options,
            baseValue: { type: 'price', price: zero },
            topLineColor: color,
            topFillColor1: fade(color, 0.12),
            topFillColor2: fade(color, 0.12),
            bottomLineColor: color,
            bottomFillColor1: fade(color, 0.12),
            bottomFillColor2: fade(color, 0.12),
          })
        : target.addSeries(LineSeries, { ...options, color });
      series.setData(
        line.points.map(({ time, value }) => ({
          time: (time / 1000) as UTCTimestamp,
          value: zero + value,
        })),
      );
      if (i === 0)
        series.createPriceLine({
          price: zero,
          color: readColor('--ink-3'),
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
          title: '',
        });
      return series as ISeriesApi<'Line' | 'Baseline'>;
    });
    target.timeScale().fitContent();
  }, [lines, dark, area, logarithmic]);

  return (
    <div
      ref={container}
      className="absolute inset-0"
      role="figure"
      aria-label={label}
    />
  );
}
