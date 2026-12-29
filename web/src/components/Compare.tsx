import { useEffect, useMemo, useRef, useState } from 'react';
import { loadHistory } from '../data/candles';
import type { Series } from '../data/client';
import type { SymbolInfo } from '../data/symbols';
import { rebase } from '../lib/insights';
import { formatChange } from '../lib/number';
import { DAY, startOfDay, toDay } from '../lib/time';
import { MAX_VERSUS } from '../lib/url-state';
import { useLoad } from './hooks';
import type { Loadable } from './hooks';
import { Icon } from './Icon';
import { LineChart } from './LineChart';
import { Notice } from './Notice';
import { Segmented } from './Segmented';
import { SymbolPicker } from './SymbolPicker';

const PERIODS = [
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: '1095', label: '3 years' },
  { value: 'all', label: 'All' },
] as const;
type Period = (typeof PERIODS)[number]['value'];

interface Props {
  series: Series;
  versus: string[];
  onVersusChange: (symbols: string[]) => void;
  symbols: Loadable<SymbolInfo[]>;
  dark: boolean;
  logarithmic: boolean;
}

export function Compare({
  series: { market, kind, pair },
  versus,
  onVersusChange,
  symbols,
  dark,
  logarithmic,
}: Props) {
  const [period, setPeriod] = useState<Period>('365');
  const pairs = [pair, ...versus.filter((symbol) => symbol !== pair)];
  const usable = kind !== 'premium';
  // One symbol that fails must not hide the others.
  const { data } = useLoad([market, kind, ...pairs, usable].join(), async () =>
    Promise.all(
      usable
        ? pairs.map((symbol) =>
            loadHistory({ market, kind, pair: symbol, interval: '1d' }).then(
              (days) => ({ symbol, days, failed: false }),
              () => ({ symbol, days: [], failed: true }),
            ),
          )
        : [],
    ),
  );

  // A symbol keeps its colour while others come and go.
  const slots = useRef(new Map<string, number>());
  for (const symbol of slots.current.keys())
    if (!pairs.includes(symbol)) slots.current.delete(symbol);
  for (const symbol of pairs)
    if (!slots.current.has(symbol)) {
      const used = new Set(slots.current.values());
      slots.current.set(
        symbol,
        [1, 2, 3, 4, 5].find((slot) => !used.has(slot)) ?? 5,
      );
    }
  const color = (symbol: string) => `--series-${slots.current.get(symbol)}`;

  const usableData = useMemo(
    () => data?.filter((entry) => entry.days.length),
    [data],
  );
  const comparison = useMemo(() => {
    if (!usableData) return undefined;
    const from =
      period === 'all'
        ? 0
        : startOfDay(Date.now()) - (Number(period) - 1) * DAY;
    return rebase(
      usableData.map((entry) => entry.days),
      from,
    );
  }, [usableData, period]);
  const lines = useMemo(
    () =>
      comparison?.lines.map((points, i) => ({
        id: usableData![i].symbol,
        color: color(usableData![i].symbol),
        points,
      })) ?? [],
    // The colours only change with the symbols.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [comparison],
  );
  const [time, setTime] = useState<number>();
  useEffect(() => setTime(undefined), [lines]);

  if (!usable)
    return (
      <Notice
        title="No comparison for the premium index"
        text="It moves around zero, so returns mean nothing. Pick trades, mark price or index price."
      />
    );
  const valueOf = (symbol: string) => {
    const points = lines.find((line) => line.id === symbol)?.points;
    if (time === undefined) return points?.at(-1)?.value;
    return points?.find((point) => point.time === time)?.value;
  };
  const day = time ?? lines[0]?.points.at(-1)?.time;
  const failed = data?.filter((entry) => !entry.days.length) ?? [];

  return (
    <div className="absolute inset-0 flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented
          label="Period"
          options={PERIODS}
          value={period}
          onChange={setPeriod}
        />
        <p className="text-ink-2" data-testid="comparison">
          {comparison && day !== undefined
            ? `Change from ${toDay(comparison.start)} to ${toDay(day)}`
            : ''}
        </p>
      </div>
      <ul
        className="flex flex-wrap items-center gap-2"
        aria-label="Symbols compared"
      >
        {pairs.map((symbol) => {
          const value = valueOf(symbol);
          return (
            <li
              key={symbol}
              className="flex h-9 items-center gap-2 rounded-lg bg-raised pl-3"
            >
              <span
                className="h-0.5 w-4 rounded-full"
                style={{ background: `var(${color(symbol)})` }}
              />
              <span className="font-medium">{symbol}</span>
              <span className={symbol === pair ? 'pr-3' : ''}>
                {value === undefined ? '' : formatChange(value)}
              </span>
              {symbol !== pair && (
                <button
                  type="button"
                  aria-label={`Remove ${symbol} from the comparison`}
                  className="grid size-9 place-items-center rounded-lg text-ink-3 hover:text-ink"
                  onClick={() =>
                    onVersusChange(versus.filter((other) => other !== symbol))
                  }
                >
                  <Icon name="close" size={12} />
                </button>
              )}
            </li>
          );
        })}
        {pairs.length <= MAX_VERSUS && (
          <li>
            <SymbolPicker
              symbols={symbols}
              label="Add a symbol to the comparison"
              className="button button-quiet"
              onPick={(symbol) => {
                if (!pairs.includes(symbol))
                  onVersusChange([...pairs.slice(1), symbol]);
              }}
            >
              <Icon name="plus" size={14} /> Add
            </SymbolPicker>
          </li>
        )}
      </ul>
      {failed.length > 0 && (
        <p role="alert" className="text-down-ink">
          No daily candles for {failed.map((entry) => entry.symbol).join(', ')}{' '}
          on this market.
        </p>
      )}
      <div className="relative min-h-48 flex-1">
        {lines.length > 0 ? (
          <LineChart
            label={`Change of ${lines.map((line) => line.id).join(', ')} since ${toDay(comparison!.start)}`}
            lines={lines}
            dark={dark}
            logarithmic={logarithmic}
            onHover={setTime}
          />
        ) : data ? (
          <Notice
            title="Nothing to compare"
            text="These symbols share no day in this period. Pick a longer period or other symbols."
          />
        ) : (
          <div
            className="skeleton absolute inset-0"
            role="status"
            aria-label="Loading the daily histories"
          />
        )}
      </div>
    </div>
  );
}
