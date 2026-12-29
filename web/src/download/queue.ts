import { fileFooter, fileHeader, pageText } from '@core/format';
import type { MarketClient } from '../data/client';
import { clientFor } from '../data/client';
import { describeError, isAbort } from '../data/errors';
import type { ExportRequest } from './plan';
import type { Sink } from './sink';

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';
export interface Job {
  id: number;
  name: string;
  request: Omit<ExportRequest, 'pairs'> & { pair: string };
  status: JobStatus;
  /** 0 to 1, over the requested dates. */
  progress: number;
  count: number;
  error?: string;
}
interface Work {
  job: Job;
  sink: Sink;
  controller: AbortController;
  /** Next opening to request; everything before it is written. */
  cursor: number;
  headerWritten: boolean;
  footerWritten: boolean;
  /** Fixed at the first run, so that a resumed file has one definition of "closed". */
  referenceTime?: number;
}
const CONCURRENCY = 2;

/** Runs exports two at a time and publishes an immutable list of jobs. */
export class ExportQueue {
  private works: Work[] = [];
  private snapshot: Job[] = [];
  private readonly listeners = new Set<() => void>();
  private nextId = 1;

  constructor(
    private readonly client: (
      market: Job['request']['market'],
    ) => Pick<MarketClient, 'now' | 'pages'> = clientFor,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getSnapshot = (): Job[] => this.snapshot;

  private publish(): void {
    this.snapshot = this.works.map((work) => work.job);
    this.listeners.forEach((listener) => listener());
  }
  private update(work: Work, change: Partial<Job>): void {
    work.job = { ...work.job, ...change };
    this.publish();
  }

  add(request: Job['request'], name: string, sink: Sink): void {
    this.works.push({
      job: {
        id: this.nextId++,
        name,
        request,
        status: 'queued',
        progress: 0,
        count: 0,
      },
      sink,
      controller: new AbortController(),
      cursor: request.start,
      headerWritten: false,
      footerWritten: false,
    });
    this.publish();
    this.startNext();
  }

  /** Continues after the last page that was written. */
  resume(id: number): void {
    const work = this.find(id);
    if (work?.job.status !== 'failed') return;
    work.controller = new AbortController();
    this.update(work, { status: 'queued', error: undefined });
    this.startNext();
  }

  /** Stops the export if needed, drops what it wrote and forgets it. */
  remove(id: number): void {
    const work = this.find(id);
    if (!work) return;
    this.works = this.works.filter((other) => other !== work);
    this.publish();
    // A running export discards its file itself, once its last write is over.
    if (work.job.status === 'running') work.controller.abort();
    else if (work.job.status !== 'done') void this.discard(work);
    this.startNext();
  }

  private find(id: number): Work | undefined {
    return this.works.find((work) => work.job.id === id);
  }
  private async discard(work: Work): Promise<void> {
    await work.sink.discard().catch(() => undefined);
  }
  private startNext(): void {
    let running = this.works.filter((w) => w.job.status === 'running').length;
    for (const work of this.works) {
      if (running >= CONCURRENCY) return;
      if (work.job.status !== 'queued') continue;
      running++;
      void this.run(work);
    }
  }

  private async run(work: Work): Promise<void> {
    this.update(work, { status: 'running' });
    const { signal } = work.controller;
    const { request } = work.job;
    const { market, kind, format, start } = request;
    try {
      const client = this.client(market);
      work.referenceTime ??= await client.now();
      if (!work.headerWritten) {
        await work.sink.write(fileHeader(format, market, kind));
        work.headerWritten = true;
      }
      const end = Math.min(request.end, work.referenceTime);
      if (work.cursor < end)
        for await (const page of client.pages({
          ...request,
          start: work.cursor,
          referenceTime: work.referenceTime,
          signal,
        })) {
          if (signal.aborted) break;
          await work.sink.write(
            pageText(page.data, format, market, kind, work.job.count > 0),
          );
          // Written first, then counted: a resumed export repeats and skips nothing.
          work.cursor = page.nextCursor;
          this.update(work, {
            count: work.job.count + page.data.length,
            progress: Math.min(1, (work.cursor - start) / (end - start)),
          });
        }
      if (signal.aborted) {
        await this.discard(work);
        return;
      }
      if (!work.footerWritten) {
        await work.sink.write(fileFooter(format));
        work.footerWritten = true;
      }
      await work.sink.finish();
      this.update(work, { status: 'done', progress: 1 });
    } catch (error) {
      if (signal.aborted || isAbort(error)) await this.discard(work);
      else this.update(work, { status: 'failed', error: describeError(error) });
    } finally {
      this.startNext();
    }
  }
}
export const exportQueue = new ExportQueue();
