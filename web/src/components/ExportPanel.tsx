import { useEffect, useId, useState } from 'react';
import { parseDate } from '@core/config';
import type { BinanceInterval, OutputFormat } from '@core/types';
import { intervalsFor } from '../data/candles';
import type { Series } from '../data/client';
import type { SymbolInfo } from '../data/symbols';
import { cliCommand, estimateExport, fileName } from '../download/plan';
import type { ExportRequest } from '../download/plan';
import { exportQueue } from '../download/queue';
import { blobSink, canWriteToDisk, pickDiskSinks } from '../download/sink';
import { formatBytes, formatDuration, formatWhole } from '../lib/number';
import { DAY, startOfDay, toDay } from '../lib/time';
import { useAvailability } from './hooks';
import type { Loadable } from './hooks';
import { Icon } from './Icon';
import { JobList } from './JobList';
import { Segmented } from './Segmented';
import { SymbolPicker } from './SymbolPicker';

const FORMATS = [
  { value: 'csv', label: 'CSV' },
  { value: 'json', label: 'JSON' },
  { value: 'jsonl', label: 'JSON Lines' },
] as const;
const LABELS: Record<OutputFormat, string> = {
  csv: 'CSV',
  json: 'JSON',
  jsonl: 'JSON Lines',
};
/** Above this size, the file goes straight to disk where the browser allows it. */
const DISK_THRESHOLD = 20e6;
const MEMORY_WARNING = 200e6;

interface Range {
  start: number;
  end: number;
}
interface Props {
  series: Series;
  symbols: Loadable<SymbolInfo[]>;
  range: Range;
  onRangeChange: (range: Range) => void;
  /** Days that contain the candles on screen. */
  visible?: Range;
}

const readDay = (value: string): number | undefined => {
  try {
    const time = parseDate(value).getTime();
    return time >= 0 ? time : undefined;
  } catch {
    return undefined;
  }
};

export function ExportPanel({
  series,
  symbols,
  range,
  onRangeChange,
  visible,
}: Props) {
  const id = useId();
  const { market, kind, pair } = series;
  const [extra, setExtra] = useState<string[]>([]);
  const [chosen, setChosen] = useState<BinanceInterval>();
  const [format, setFormat] = useState<OutputFormat>('csv');
  const [draft, setDraft] = useState({
    start: toDay(range.start),
    end: toDay(range.end),
  });
  const [copied, setCopied] = useState(false);
  const [failure, setFailure] = useState<string>();

  // Symbols and intervals of one market mean nothing on another.
  useEffect(() => {
    setExtra([]);
    setChosen(undefined);
  }, [market, kind]);
  useEffect(
    () => setDraft({ start: toDay(range.start), end: toDay(range.end) }),
    [range.start, range.end],
  );
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const pairs = [pair, ...extra.filter((symbol) => symbol !== pair)];
  const interval = chosen ?? series.interval;
  const availability = useAvailability(market, kind, pairs);
  const firsts = new Map(
    [...availability].map(([key, { first }]) => [key, first]),
  );
  const now = Date.now();
  const tomorrow = startOfDay(now) + DAY;

  const start = readDay(draft.start);
  const end = readDay(draft.end);
  const dateError =
    start === undefined || end === undefined
      ? 'Enter both dates.'
      : start >= end
        ? 'The start must be before the end.'
        : start > now
          ? 'These dates are in the future.'
          : undefined;
  const request: ExportRequest = {
    market,
    kind,
    interval,
    pairs,
    start: range.start,
    end: range.end,
    format,
  };
  const estimate = estimateExport(request, now, firsts);
  const large = estimate.bytes > DISK_THRESHOLD;
  const toDisk = canWriteToDisk() && (large || pairs.length > 1);

  const type = (change: Partial<typeof draft>) => {
    const next = { ...draft, ...change };
    setDraft(next);
    const from = readDay(next.start);
    const to = readDay(next.end);
    if (from !== undefined && to !== undefined && from < to)
      onRangeChange({ start: from, end: to });
  };
  const listed = Math.min(...firsts.values());
  const presets: { label: string; range?: Range }[] = [
    { label: '30 days', range: { start: tomorrow - 30 * DAY, end: tomorrow } },
    { label: '1 year', range: { start: tomorrow - 365 * DAY, end: tomorrow } },
    {
      label: 'All',
      range: Number.isFinite(listed)
        ? { start: listed, end: tomorrow }
        : undefined,
    },
    { label: 'On screen', range: visible },
  ];

  const download = async () => {
    setFailure(undefined);
    const names = pairs.map((symbol) => fileName(request, symbol));
    try {
      const sinks = toDisk
        ? await pickDiskSinks(names)
        : names.map((name) => blobSink(name, format));
      sinks?.forEach((sink, i) =>
        exportQueue.add({ ...request, pair: pairs[i] }, names[i], sink),
      );
    } catch (error) {
      setFailure(
        `The browser could not open that location. ${(error as Error).message}`,
      );
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand(request));
      setCopied(true);
    } catch {
      setFailure('The browser refused access to the clipboard.');
    }
  };

  return (
    <div className="space-y-5 p-4">
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          void download();
        }}
      >
        <div>
          <h3 className="mb-1.5 font-medium">Symbols</h3>
          <ul className="flex flex-wrap gap-1.5">
            {pairs.map((symbol) => (
              <li
                key={symbol}
                className="flex h-8 items-center rounded-md bg-raised pl-2.5 font-medium"
              >
                <span className={symbol === pair ? 'pr-2.5' : ''}>
                  {symbol}
                </span>
                {symbol !== pair && (
                  <button
                    type="button"
                    aria-label={`Remove ${symbol}`}
                    className="grid size-8 place-items-center rounded-md text-ink-3 hover:text-ink"
                    onClick={() =>
                      setExtra(extra.filter((other) => other !== symbol))
                    }
                  >
                    <Icon name="close" size={12} />
                  </button>
                )}
              </li>
            ))}
            <li>
              <SymbolPicker
                symbols={symbols}
                label="Add a symbol to the export"
                className="flex h-8 items-center gap-1 rounded-md px-2 font-medium text-ink-2 transition-colors hover:bg-raised hover:text-ink"
                onPick={(symbol) =>
                  setExtra((list) =>
                    list.includes(symbol) || symbol === pair
                      ? list
                      : [...list, symbol],
                  )
                }
              >
                <Icon name="plus" size={14} /> Add
              </SymbolPicker>
            </li>
          </ul>
        </div>

        <div>
          <label
            htmlFor={`${id}-interval`}
            className="mb-1.5 block font-medium"
          >
            Interval
          </label>
          <select
            id={`${id}-interval`}
            className="field"
            value={chosen ?? ''}
            onChange={(event) =>
              setChosen(
                (event.target.value || undefined) as
                  | BinanceInterval
                  | undefined,
              )
            }
          >
            <option value="">Same as chart ({series.interval})</option>
            {intervalsFor(market).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>

        <fieldset aria-describedby={dateError ? `${id}-date-error` : undefined}>
          <legend className="mb-1.5 font-medium">Dates (UTC)</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-ink-2">
              From
              <input
                type="date"
                className="field mt-1 text-sm"
                value={draft.start}
                aria-invalid={!!dateError}
                onChange={(event) => type({ start: event.target.value })}
              />
            </label>
            <label className="text-xs text-ink-2">
              Up to, not included
              <input
                type="date"
                className="field mt-1 text-sm"
                value={draft.end}
                aria-invalid={!!dateError}
                onChange={(event) => type({ end: event.target.value })}
              />
            </label>
          </div>
          <div className="mt-2 -ml-2 flex flex-wrap">
            {presets.map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={!preset.range}
                className="h-7 rounded-md px-2 text-[0.8125rem] font-medium text-accent transition-colors hover:bg-accent-wash disabled:cursor-not-allowed disabled:text-ink-3"
                onClick={() => preset.range && onRangeChange(preset.range)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {dateError && (
            <p id={`${id}-date-error`} className="mt-1 text-down-ink">
              {dateError}
            </p>
          )}
        </fieldset>

        <div>
          <p className="mb-1.5 font-medium" aria-hidden="true">
            Format
          </p>
          <Segmented
            label="Format"
            options={FORMATS}
            value={format}
            onChange={setFormat}
            fill
          />
        </div>

        <div className="space-y-2">
          <p className="text-ink-2" data-testid="estimate">
            {estimate.candles
              ? `About ${formatWhole(estimate.candles)} candles, ${formatBytes(estimate.bytes)}, ${formatDuration(estimate.seconds)}.`
              : 'No closed candle in these dates.'}
            {estimate.candles > 0 &&
              toDisk &&
              (pairs.length > 1
                ? ' You choose the folder.'
                : ' You choose where to save it.')}
          </p>
          {!canWriteToDisk() && estimate.bytes > MEMORY_WARNING && (
            <p className="text-ink-2">
              This browser holds the whole file until it is complete. For an
              export this large, prefer the command line or a Chromium browser.
            </p>
          )}
          <button
            type="submit"
            disabled={!!dateError || !estimate.candles}
            className="button button-primary w-full"
          >
            <Icon name="download" />
            {pairs.length > 1
              ? `Download ${pairs.length} ${LABELS[format]} files`
              : `Download ${LABELS[format]}`}
          </button>
          <button
            type="button"
            disabled={!!dateError}
            className="button button-quiet w-full"
            onClick={() => void copy()}
          >
            <Icon name={copied ? 'check' : 'copy'} />
            <span aria-live="polite">
              {copied ? 'Command copied' : 'Copy CLI command'}
            </span>
          </button>
          {failure && (
            <p role="alert" className="text-down-ink">
              {failure}
            </p>
          )}
        </div>
      </form>
      <JobList />
    </div>
  );
}
