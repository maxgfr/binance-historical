import { useEffect, useSyncExternalStore } from 'react';
import { exportQueue } from '../download/queue';
import type { Job } from '../download/queue';
import { formatWhole } from '../lib/number';
import { toDay } from '../lib/time';
import { Icon } from './Icon';

const plural = (count: number) =>
  `${formatWhole(count)} candle${count === 1 ? '' : 's'}`;

function describe({ status, count, progress }: Job): string {
  switch (status) {
    case 'queued':
      return count ? `Waiting to resume after ${plural(count)}` : 'Waiting';
    case 'running':
      return `${Math.floor(progress * 100)}%, ${plural(count)}`;
    case 'done':
      return count
        ? `Saved, ${plural(count)}`
        : 'Saved, but Binance has no candle for these dates';
    case 'failed':
      return `Stopped after ${plural(count)}`;
  }
}

export function JobList() {
  const jobs = useSyncExternalStore(
    exportQueue.subscribe,
    exportQueue.getSnapshot,
  );
  const unfinished = jobs.some((job) => job.status !== 'done');
  useEffect(() => {
    if (!unfinished) return;
    // Exports live in this tab: closing it loses them.
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [unfinished]);

  if (!jobs.length) return null;
  return (
    <section aria-label="Downloads" className="border-t border-line pt-4">
      <h3 className="mb-2 font-medium">Downloads</h3>
      <ul className="space-y-4">
        {[...jobs].reverse().map((job) => {
          const { pair, interval, start, end, format } = job.request;
          return (
            <li key={job.id} title={job.name}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">
                    {pair} <span className="text-ink-2">{interval}</span>{' '}
                    <span className="text-ink-2 uppercase">{format}</span>
                  </p>
                  <p className="text-xs text-ink-3">
                    {toDay(start)} to {toDay(end)}
                  </p>
                </div>
                {job.status === 'failed' && (
                  <button
                    type="button"
                    className="button button-outline h-8 px-2.5"
                    onClick={() => exportQueue.resume(job.id)}
                  >
                    <Icon name="retry" size={14} /> Resume
                  </button>
                )}
                <button
                  type="button"
                  className="grid size-8 place-items-center rounded-md text-ink-3 transition-colors hover:bg-raised hover:text-ink"
                  aria-label={
                    job.status === 'done'
                      ? `Clear ${pair} from the list`
                      : `Cancel the ${pair} download`
                  }
                  onClick={() => exportQueue.remove(job.id)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
              {job.status !== 'done' && (
                <progress
                  className="job-progress mt-1.5"
                  value={job.progress}
                  aria-label={`${pair} download`}
                />
              )}
              <p
                role="status"
                className={`mt-1 flex items-center gap-1 text-xs ${job.status === 'done' ? 'text-up-ink' : 'text-ink-2'}`}
              >
                {job.status === 'done' && <Icon name="check" size={12} />}
                {describe(job)}
              </p>
              {job.error && (
                <p className="mt-1 text-xs text-down-ink">{job.error}</p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
