import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Candle } from '@core/klines';
import { loadHistory } from '../data/candles';
import type { Series } from '../data/client';
import {
  dailyReturns,
  drawdown,
  histogram,
  monthlyReturns,
  quantile,
  weeklyActivity,
} from '../lib/insights';
import type { Activity, Bin, YearReturns } from '../lib/insights';
import { formatChange, formatCompact, formatWhole } from '../lib/number';
import { DAY, MONTHS, startOfDay, toDay, WEEKDAYS } from '../lib/time';
import { useLoad } from './hooks';
import { LineChart } from './LineChart';
import { Notice } from './Notice';

const ACTIVITY_DAYS = 90;

export function Insights({
  series: { market, kind, pair },
  dark,
}: {
  series: Series;
  dark: boolean;
}) {
  const key = [market, kind, pair].join();
  const usable = kind !== 'premium';
  const daily = useLoad(key, async () =>
    usable ? loadHistory({ market, kind, pair, interval: '1d' }) : [],
  );
  const hourly = useLoad(key, async () =>
    usable
      ? loadHistory(
          { market, kind, pair, interval: '1h' },
          startOfDay(Date.now()) - ACTIVITY_DAYS * DAY,
        )
      : [],
  );

  if (!usable)
    return (
      <Notice
        title="No insights for the premium index"
        text="It moves around zero, so returns mean nothing. Pick trades, mark price or index price."
      />
    );
  if (daily.error)
    return (
      <Notice
        title={`${pair} did not load`}
        text={daily.error}
        onRetry={daily.retry}
      />
    );
  if (!daily.data)
    return (
      <div
        role="status"
        aria-label="Loading the daily history"
        className="grid gap-6 p-4"
      >
        <div className="skeleton h-12 w-2/3" />
        <div className="skeleton h-64" />
        <div className="skeleton h-48" />
      </div>
    );
  if (daily.data.length < 2)
    return (
      <Notice
        title={`Too little history for ${pair}`}
        text="Insights need at least two daily candles. Pick another symbol."
      />
    );
  return (
    <div
      className="absolute inset-0 overflow-y-auto"
      tabIndex={0}
      role="region"
      aria-label={`Insights on ${pair}`}
    >
      <Report days={daily.data} dark={dark}>
        <Section
          title="When it trades"
          note={`${hasVolume(daily.data) ? 'Average volume' : 'Average price range'} by hour of the week, last ${ACTIVITY_DAYS} days, UTC.`}
        >
          {hourly.error ? (
            <p className="text-ink-2">
              {hourly.error}{' '}
              <button
                type="button"
                className="font-medium text-accent"
                onClick={hourly.retry}
              >
                Try again
              </button>
            </p>
          ) : hourly.data ? (
            <ActivityMap hours={hourly.data} />
          ) : (
            <div className="skeleton h-48" role="status" aria-label="Loading" />
          )}
        </Section>
      </Report>
    </div>
  );
}

const hasVolume = (candles: Candle[]) => !!candles[0] && 'volume' in candles[0];

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <h3 className="text-base font-semibold">{title}</h3>
      <p className="mb-3 text-ink-2">{note}</p>
      {children}
    </section>
  );
}

function Report({
  days,
  dark,
  children,
}: {
  days: Candle[];
  dark: boolean;
  children: ReactNode;
}) {
  const report = useMemo(() => {
    const returns = dailyReturns(days);
    const values = returns.map((point) => point.value);
    const fall = drawdown(days);
    return {
      years: monthlyReturns(days).reverse(),
      fall,
      lines: [{ id: 'fall', color: '--down', points: fall.points }],
      returns,
      bins: histogram(values),
      low: quantile(values, 0.25),
      high: quantile(values, 0.75),
      best: returns.reduce((a, b) => (b.value > a.value ? b : a), returns[0]),
      worst: returns.reduce((a, b) => (b.value < a.value ? b : a), returns[0]),
      rising: values.filter((value) => value > 0).length / values.length,
    };
  }, [days]);
  const { fall, best, worst } = report;
  const last = days[days.length - 1];
  const since = Number(last.close) / Number(days[0].open) - 1;
  const [time, setTime] = useState<number>();
  const point =
    fall.points.find((entry) => entry.time === time) ?? fall.points.at(-1)!;

  const figures: [string, string, string][] = [
    ['Since the first day', formatChange(since), toDay(days[0].openTime)],
    ...(best
      ? ([
          ['Best day', formatChange(best.value), toDay(best.time)],
          ['Worst day', formatChange(worst.value), toDay(worst.time)],
          [
            'Days that rose',
            `${Math.round(report.rising * 100)}%`,
            `of ${formatWhole(report.returns.length)}`,
          ],
        ] as [string, string, string][])
      : []),
  ];
  return (
    <div className="grid gap-8 p-4">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:flex sm:flex-wrap sm:gap-x-6 xl:gap-x-10">
        {figures.map(([name, value, detail]) => (
          <div key={name}>
            <dt className="text-ink-2">{name}</dt>
            <dd className="flex flex-wrap items-baseline gap-x-1.5">
              <span className="text-lg font-semibold">{value}</span>
              <span className="text-ink-3">{detail}</span>
            </dd>
          </div>
        ))}
      </dl>
      <Section
        title="Monthly returns"
        note="From one monthly close to the next. The current month is still moving."
      >
        <MonthlyMap years={report.years} />
      </Section>
      <Section
        title="Distance from the highest close"
        note={
          fall.worst.value < 0
            ? `Deepest fall: ${formatChange(fall.worst.value)}, from ${toDay(fall.worst.peak)} to ${toDay(fall.worst.bottom)}.`
            : 'Every close was a new high.'
        }
      >
        <p className="mb-1 text-ink-2">
          {toDay(point.time)}{' '}
          <span className="font-medium text-ink">
            {formatChange(point.value)}
          </span>
        </p>
        <div className="relative h-52">
          <LineChart
            label="Distance from the highest close so far, over time"
            lines={report.lines}
            dark={dark}
            area
            onHover={setTime}
          />
        </div>
      </Section>
      <div className="grid gap-8 xl:grid-cols-2">
        {best && (
          <Section
            title="Size of a daily move"
            note={`Half of all days ended between ${formatChange(report.low)} and ${formatChange(report.high)}.`}
          >
            <Distribution bins={report.bins} total={report.returns.length} />
          </Section>
        )}
        {children}
      </div>
    </div>
  );
}

/** Tint of a change: neutral at zero, full at 30%, with the ink always readable on it. */
function tint(value: number): string {
  const strength = Math.min(1, Math.abs(value) / 0.3);
  const color = value < 0 ? '--down' : '--up';
  return `color-mix(in oklab, var(${color}) ${Math.round(6 + strength * 44)}%, var(--surface))`;
}
const roundChange = (value: number) =>
  formatChange(value, Math.abs(value) >= 0.1 ? 0 : 1);

function MonthlyMap({ years }: { years: YearReturns[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-2xl table-fixed border-separate border-spacing-0.5 text-center text-xs">
        <thead className="text-ink-3">
          <tr>
            <th scope="col" className="w-12 text-left font-medium">
              Year
            </th>
            {MONTHS.map((month) => (
              <th key={month} scope="col" className="h-6 font-medium">
                {month}
              </th>
            ))}
            <th scope="col" className="w-20 text-right font-medium">
              Whole year
            </th>
          </tr>
        </thead>
        <tbody>
          {years.map(({ year, months, total }) => (
            <tr key={year}>
              <th scope="row" className="text-left font-medium text-ink-2">
                {year}
              </th>
              {months.map((value, month) => (
                <td
                  key={month}
                  className="h-8 rounded-sm"
                  style={
                    value === undefined
                      ? undefined
                      : { background: tint(value) }
                  }
                  title={
                    value === undefined
                      ? undefined
                      : `${MONTHS[month]} ${year}: ${formatChange(value)}`
                  }
                >
                  {value !== undefined && roundChange(value)}
                </td>
              ))}
              <td className="text-right font-semibold">{roundChange(total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const percent = (ratio: number) =>
  `${ratio > 0 ? '+' : ratio < 0 ? '−' : ''}${Math.abs(Math.round(ratio * 100))}%`;
const binName = ({ from, to }: Bin) =>
  from === -Infinity
    ? `Below ${percent(to)}`
    : to === Infinity
      ? `${percent(from)} or more`
      : `${percent(from)} to ${percent(to)}`;

function Distribution({ bins, total }: { bins: Bin[]; total: number }) {
  const [active, setActive] = useState<number>();
  const highest = Math.max(...bins.map((bin) => bin.count));
  const bin = active === undefined ? undefined : bins[active];
  return (
    <figure>
      <figcaption className="mb-2 text-ink-2">
        {bin ? (
          <>
            {binName(bin)}{' '}
            <span className="font-medium text-ink">
              {formatWhole(bin.count)} days,{' '}
              {((bin.count / total) * 100).toFixed(1)}%
            </span>
          </>
        ) : (
          'Point at a column to read it.'
        )}
      </figcaption>
      <div
        className="flex h-40 items-end border-b border-control"
        onPointerLeave={() => setActive(undefined)}
      >
        {bins.map((entry, i) => (
          <div
            key={entry.to}
            className="flex h-full flex-1 items-end justify-center px-px"
            onPointerEnter={() => setActive(i)}
            onPointerDown={() => setActive(i)}
          >
            <div
              className={`w-full max-w-6 rounded-t transition-opacity ${entry.to <= 0 ? 'bg-down' : 'bg-up'} ${active === undefined || active === i ? '' : 'opacity-50'}`}
              style={{
                height: entry.count
                  ? `max(2px, ${(entry.count / highest) * 100}%)`
                  : 0,
              }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-ink-3">
        <span>Below −10%</span>
        <span>0%</span>
        <span>Above +10%</span>
      </div>
      <table className="sr-only">
        <caption>Days by size of the daily move</caption>
        <tbody>
          {bins.map((entry) => (
            <tr key={entry.to}>
              <th scope="row">{binName(entry)}</th>
              <td>{entry.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

const hourName = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

function ActivityMap({ hours }: { hours: Candle[] }) {
  const activity = useMemo(() => weeklyActivity(hours), [hours]);
  const [active, setActive] = useState<{ day: number; hour: number }>();
  if (!activity)
    return (
      <p className="text-ink-2">
        Not enough recent hours: this needs one full week of trading.
      </p>
    );
  const { cells, highest, lowest }: Activity = activity;
  const format = (value: number) =>
    hasVolume(hours) ? formatCompact(value) : `${(value * 100).toFixed(2)}%`;
  const shown = active ?? highest;
  const span = highest.value - lowest.value || 1;
  return (
    <figure>
      <figcaption className="mb-2 text-ink-2">
        {active ? '' : 'Busiest: '}
        {WEEKDAYS[shown.day]} {hourName(shown.hour)}{' '}
        <span className="font-medium text-ink">
          {format(cells[shown.day][shown.hour])}
        </span>
      </figcaption>
      <table
        className="w-full table-fixed border-separate border-spacing-px text-xs"
        onPointerLeave={() => setActive(undefined)}
      >
        <thead className="text-ink-3">
          <tr>
            <th className="w-9">
              <span className="sr-only">Day</span>
            </th>
            {cells[0].map((_, hour) => (
              <th key={hour} scope="col" className="font-normal">
                <span className="sr-only">{hourName(hour)}</span>
                {hour % 6 === 0 && (
                  <span aria-hidden="true" className="block w-0">
                    {String(hour).padStart(2, '0')}h
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cells.map((row, day) => (
            <tr key={day}>
              <th
                scope="row"
                aria-label={WEEKDAYS[day]}
                className="text-left font-normal text-ink-2"
              >
                {WEEKDAYS[day].slice(0, 3)}
              </th>
              {row.map((value, hour) => (
                <td
                  key={hour}
                  className="h-5 rounded-xs hover:outline-2 hover:outline-ink"
                  style={{
                    background: `color-mix(in oklab, var(--accent) ${Math.round(8 + (84 * (value - lowest.value)) / span)}%, var(--surface))`,
                  }}
                  onPointerEnter={() => setActive({ day, hour })}
                  onPointerDown={() => setActive({ day, hour })}
                >
                  <span className="sr-only">{format(value)}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex items-center justify-end gap-2 text-xs text-ink-3">
        {format(lowest.value)}
        <span
          className="h-2 w-24 rounded-full"
          style={{
            background:
              'linear-gradient(to right in oklab, color-mix(in oklab, var(--accent) 8%, var(--surface)), color-mix(in oklab, var(--accent) 92%, var(--surface)))',
          }}
        />
        {format(highest.value)}
      </div>
    </figure>
  );
}
