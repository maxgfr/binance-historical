import { useEffect, useRef, useState } from 'react';
import type { Candle } from '@core/klines';
import type { Series } from '../data/client';
import { formatCompact, formatWhole, alignPrice } from '../lib/number';
import { pricePrecision } from '../lib/chart-data';
import { formatTime } from '../lib/time';

const ROW = 32;
const OVERSCAN = 12;

interface Props {
  series: Series;
  /** Oldest first, like everywhere else; the table shows the newest first. */
  candles: Candle[];
  onNeedOlder: () => void;
}

/** Only the rows on screen exist in the page: histories reach tens of thousands. */
export function CandleTable({ series, candles, onNeedOlder }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 800 });
  const key = [series.market, series.kind, series.pair, series.interval].join();
  useEffect(() => {
    viewport.current?.scrollTo({ top: 0 });
  }, [key]);
  useEffect(() => {
    const element = viewport.current!;
    const measure = () =>
      setScroll({ top: element.scrollTop, height: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, []);

  const count = candles.length;
  const first = Math.min(
    Math.max(0, Math.floor(scroll.top / ROW) - OVERSCAN),
    count,
  );
  const last = Math.min(
    count,
    Math.ceil((scroll.top + scroll.height) / ROW) + OVERSCAN,
  );
  useEffect(() => {
    if (count && last >= count - 50) onNeedOlder();
  });

  const precision = pricePrecision(candles);
  const hasVolume = !!candles[0] && 'volume' in candles[0];
  const headings = [
    'Open time (UTC)',
    'Open',
    'High',
    'Low',
    'Close',
    ...(hasVolume ? ['Volume', 'Trades'] : []),
  ];
  const rows = [];
  for (let row = first; row < last; row++) {
    const candle = candles[count - 1 - row];
    const falling = Number(candle.close) < Number(candle.open);
    rows.push(
      <tr
        key={candle.openTime}
        aria-rowindex={row + 2}
        className="h-8 border-b border-line hover:bg-raised"
      >
        <th
          scope="row"
          className="px-3 text-left font-normal whitespace-nowrap text-ink-2"
        >
          {formatTime(candle.openTime, series.interval)}
        </th>
        <td className="px-3">{alignPrice(candle.open, precision)}</td>
        <td className="px-3">{alignPrice(candle.high, precision)}</td>
        <td className="px-3">{alignPrice(candle.low, precision)}</td>
        <td
          className={`px-3 font-medium ${falling ? 'text-down-ink' : 'text-up-ink'}`}
        >
          {alignPrice(candle.close, precision)}
        </td>
        {'volume' in candle && (
          <>
            <td className="px-3">{formatCompact(Number(candle.volume))}</td>
            <td className="px-3">{formatWhole(candle.trades)}</td>
          </>
        )}
      </tr>,
    );
  }
  return (
    <div
      ref={viewport}
      className="absolute inset-0 overflow-auto"
      tabIndex={0}
      role="region"
      aria-label="Candles"
    >
      <table
        className="w-full min-w-xl border-separate border-spacing-0 text-right text-[0.8125rem]"
        aria-rowcount={count + 1}
      >
        <thead className="sticky top-0 z-10 bg-surface text-xs text-ink-3">
          <tr aria-rowindex={1} className="h-8">
            {headings.map((heading, i) => (
              <th
                key={heading}
                scope="col"
                className={`border-b border-line px-3 font-medium ${i ? '' : 'text-left'}`}
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {first > 0 && (
            <tr aria-hidden="true">
              <td style={{ height: first * ROW }} />
            </tr>
          )}
          {rows}
          {last < count && (
            <tr aria-hidden="true">
              <td style={{ height: (count - last) * ROW }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
