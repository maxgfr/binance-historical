import { createReadStream, promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DownloadError, validateDownload } from './config';
import { iteratePages } from './klines';
import type { Candle } from './klines';
import { acquireExportLock } from './lock';
import { checkAbort, RequestContext } from './network';
import type { DownloadOptions, KlineKind, Market, OutputFormat } from './types';

export const SPOT_FIELDS = [
  'openTime',
  'open',
  'high',
  'low',
  'close',
  'volume',
  'closeTime',
  'quoteAssetVolume',
  'trades',
  'takerBaseAssetVolume',
  'takerQuoteAssetVolume',
  'ignored',
];
export const COIN_FIELDS = [
  'openTime',
  'open',
  'high',
  'low',
  'close',
  'volume',
  'closeTime',
  'baseAssetVolume',
  'trades',
  'takerVolume',
  'takerBaseAssetVolume',
  'ignored',
];
export const PRICE_FIELDS = [
  'openTime',
  'open',
  'high',
  'low',
  'close',
  'closeTime',
];
export const fieldsFor = (
  market: Market,
  kind: KlineKind = 'trade',
): string[] =>
  kind !== 'trade'
    ? PRICE_FIELDS
    : market === 'coin-m'
      ? COIN_FIELDS
      : SPOT_FIELDS;
export function csvRow(
  candle: Candle,
  market: Market,
  kind: KlineKind = 'trade',
): string {
  return fieldsFor(market, kind)
    .map((key) => {
      const value = String(candle[key as keyof Candle]);
      return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    })
    .join(',');
}
const LINK_UNSUPPORTED = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'];
interface Checkpoint {
  version: 1;
  fingerprint: string;
  referenceTime: number;
  /** Exchange clock of the first run; absent when unknown, and in checkpoints up to 2.2.1. */
  exchangeTime?: number;
  cursor: number;
  count: number;
  offset: number;
  requests: number;
  retries: number;
  completed: boolean;
  replacedFile?: { size: number; mtimeMs: number };
  prefixHash: string;
}
export interface ExportOptions extends DownloadOptions<Market, KlineKind> {
  outputPath: string;
  format?: OutputFormat;
  resume?: boolean;
  overwrite?: boolean;
}
export interface ExportResult {
  pair: string;
  market: Market;
  outputPath: string;
  count: number;
  requests: number;
  retries: number;
  resumed: boolean;
  referenceTime: number;
}
async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}
async function writeAll(file: FileHandle, text: string): Promise<void> {
  const buffer = Buffer.from(text);
  let written = 0;
  while (written < buffer.length) {
    const result = await file.write(
      buffer,
      written,
      buffer.length - written,
      null,
    );
    if (result.bytesWritten === 0)
      throw new DownloadError('Unable to write export', 'IO_ERROR');
    written += result.bytesWritten;
  }
}
async function saveCheckpoint(
  path: string,
  checkpoint: Checkpoint,
): Promise<void> {
  const payload = JSON.stringify(checkpoint);
  const checksum = createHash('sha256').update(payload).digest('hex');
  // A name of its own, created only if it is free: `${path}.tmp` may be a file of the user.
  const temp = `${path}.${randomUUID()}.tmp`;
  const file = await fs.open(temp, 'wx');
  try {
    try {
      await file.writeFile(JSON.stringify({ ...checkpoint, checksum }));
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(temp, path);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}
/** Whether a checkpoint file was written by this tool, damaged or not. */
async function isCheckpoint(path: string): Promise<boolean> {
  try {
    const { version, fingerprint, prefixHash } = JSON.parse(
      await fs.readFile(path, 'utf8'),
    );
    return (
      version === 1 &&
      typeof fingerprint === 'string' &&
      typeof prefixHash === 'string'
    );
  } catch {
    return false;
  }
}

async function readHash(path: string, length: number, signal?: AbortSignal) {
  const hash = createHash('sha256');
  if (length > 0)
    for await (const chunk of createReadStream(path, {
      start: 0,
      end: length - 1,
      signal,
    }))
      hash.update(chunk);
  return hash;
}
async function hashPrefix(
  path: string,
  length: number,
  signal?: AbortSignal,
): Promise<string> {
  return (await readHash(path, length, signal)).digest('hex');
}

/** One page is made durable before its cursor is committed. Final files are never partial. */
export async function exportKlines(
  callerOptions: ExportOptions,
  context = new RequestContext(),
): Promise<ExportResult> {
  const config = validateDownload(callerOptions);
  // The caller may change its object while this runs: what was validated is what is downloaded.
  const options = { ...callerOptions, endDate: new Date(config.end) };
  checkAbort(options.signal);
  const format = options.format ?? 'json';
  if (!['json', 'csv', 'jsonl'].includes(format))
    throw new DownloadError('Invalid export format', 'INVALID_ARGUMENT');
  if (options.resume && options.overwrite)
    throw new DownloadError(
      '--resume and --overwrite are mutually exclusive',
      'INVALID_ARGUMENT',
    );
  const outputPath = resolve(options.outputPath);
  const progressPath = `${outputPath}.part`;
  let partPath = progressPath;
  const checkpointPath = `${outputPath}.checkpoint.json`;
  const lockPath = `${outputPath}.lock`;
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        pair: config.pair,
        market: config.market,
        interval: config.interval,
        start: config.start,
        end: config.end,
        includeOpen: !!config.includeOpen,
        format,
        // Only non-default kinds and hosts enter the fingerprint, so older checkpoints stay valid.
        ...(config.kind !== 'trade' && { kind: config.kind }),
        ...(config.baseUrl !== config.adapter.baseUrl && {
          baseUrl: config.baseUrl,
        }),
      }),
    )
    .digest('hex');
  await fs.mkdir(dirname(outputPath), { recursive: true });
  const lock = await acquireExportLock(lockPath, !!options.resume);
  let file: FileHandle | undefined;
  let checkpoint: Checkpoint = {
    version: 1,
    fingerprint,
    referenceTime: config.referenceTime,
    cursor: config.start,
    count: 0,
    offset: 0,
    requests: 0,
    retries: 0,
    completed: false,
    prefixHash: createHash('sha256').digest('hex'),
  };
  /** Progress of an earlier export exists: it stays until its replacement is complete. */
  let keepsProgress = false;
  let resumed = false;
  let createdPart = false;
  let hash = createHash('sha256');
  try {
    if (options.overwrite) {
      if (await exists(outputPath)) {
        const stat = await fs.stat(outputPath);
        checkpoint.replacedFile = { size: stat.size, mtimeMs: stat.mtimeMs };
      }
      keepsProgress =
        (await exists(progressPath)) || (await exists(checkpointPath));
      if (keepsProgress) {
        if (!(await isCheckpoint(checkpointPath)))
          throw new DownloadError(
            `Without a checkpoint of this tool, these files may be yours: ${progressPath}, ${checkpointPath}. Move or delete them to use --overwrite`,
            'DESTINATION_EXISTS',
          );
        partPath = `${outputPath}.${randomUUID()}.part`;
      }
    } else if (options.resume && (await exists(checkpointPath))) {
      try {
        const parsed = JSON.parse(await fs.readFile(checkpointPath, 'utf8'));
        const { checksum, ...payload } = parsed;
        if (
          createHash('sha256').update(JSON.stringify(payload)).digest('hex') !==
          checksum
        )
          throw new Error('Invalid checksum');
        checkpoint = payload as Checkpoint;
      } catch {
        throw new DownloadError('Unreadable checkpoint', 'INVALID_CHECKPOINT');
      }
      if (
        checkpoint.version !== 1 ||
        checkpoint.fingerprint !== fingerprint ||
        ![
          checkpoint.offset,
          checkpoint.cursor,
          checkpoint.count,
          checkpoint.referenceTime,
          checkpoint.requests,
          checkpoint.retries,
          checkpoint.exchangeTime ?? 0,
        ].every((n) => Number.isSafeInteger(n) && n >= 0) ||
        checkpoint.cursor < config.start ||
        checkpoint.cursor > config.end ||
        typeof checkpoint.completed !== 'boolean' ||
        typeof checkpoint.prefixHash !== 'string'
      ) {
        throw new DownloadError(
          'Checkpoint is incompatible with the requested export',
          'INVALID_CHECKPOINT',
        );
      }
      resumed = true;
      if (
        checkpoint.completed &&
        (await exists(outputPath)) &&
        (!(await exists(partPath)) ||
          ((await fs.stat(outputPath)).ino !== 0 &&
            (await fs.stat(outputPath)).ino === (await fs.stat(partPath)).ino &&
            (await fs.stat(outputPath)).dev === (await fs.stat(partPath)).dev))
      ) {
        const stat = await fs.stat(outputPath);
        if (
          stat.size !== checkpoint.offset ||
          (await hashPrefix(outputPath, checkpoint.offset, options.signal)) !==
            checkpoint.prefixHash
        )
          throw new DownloadError(
            'Completed file size does not match checkpoint',
            'INVALID_CHECKPOINT',
          );
        await fs.rm(partPath, { force: true });
        await fs.rm(checkpointPath, { force: true });
        return {
          pair: config.pair,
          market: config.market,
          outputPath,
          count: checkpoint.count,
          requests: checkpoint.requests,
          retries: checkpoint.retries,
          resumed,
          referenceTime: checkpoint.referenceTime,
        };
      }
      if (await exists(outputPath)) {
        const stat = await fs.stat(outputPath);
        if (
          !checkpoint.replacedFile ||
          checkpoint.replacedFile.size !== stat.size ||
          checkpoint.replacedFile.mtimeMs !== stat.mtimeMs
        )
          throw new DownloadError(
            'Destination has changed since the export started',
            'DESTINATION_EXISTS',
          );
      }
      if (!(await exists(partPath)))
        throw new DownloadError(
          'Checkpoint data file is missing',
          'INVALID_CHECKPOINT',
        );
      const stat = await fs.stat(partPath);
      if (stat.size < checkpoint.offset)
        throw new DownloadError(
          'Partial file is shorter than its checkpoint',
          'INVALID_CHECKPOINT',
        );
      hash = await readHash(partPath, checkpoint.offset, options.signal);
      if (hash.copy().digest('hex') !== checkpoint.prefixHash)
        throw new DownloadError(
          'Partial file contents do not match checkpoint',
          'INVALID_CHECKPOINT',
        );
      // Windows append-only handles cannot truncate a partially written page.
      await fs.truncate(partPath, checkpoint.offset);
      file = await fs.open(partPath, 'a');
    } else {
      if (
        (await exists(outputPath)) ||
        (await exists(partPath)) ||
        (await exists(checkpointPath))
      )
        throw new DownloadError(
          options.resume
            ? 'Destination exists without a checkpoint, as after a complete export; leave out this symbol to resume the others, or use --overwrite to replace it'
            : 'Destination exists; use --resume for interrupted exports or --overwrite to replace it',
          'DESTINATION_EXISTS',
        );
    }
    if (!file) {
      file = await fs.open(partPath, 'wx');
      createdPart = true;
      const header =
        format === 'json'
          ? '['
          : format === 'csv'
            ? `${fieldsFor(config.market, config.kind).join(',')}\n`
            : '';
      await writeAll(file, header);
      await file.sync();
      checkpoint.offset = Buffer.byteLength(header);
      hash.update(header);
      checkpoint.prefixHash = hash.copy().digest('hex');
      if (!keepsProgress) await saveCheckpoint(checkpointPath, checkpoint);
    }
    if (!checkpoint.completed) {
      const initialCount = checkpoint.count;
      const initialRequests = checkpoint.requests;
      const initialRetries = checkpoint.retries;
      if (
        checkpoint.cursor <
        Math.min(
          config.end,
          checkpoint.referenceTime + (config.includeOpen ? 1 : 0),
        )
      ) {
        for await (const page of iteratePages(
          {
            ...options,
            startDate: new Date(checkpoint.cursor),
            referenceTime: checkpoint.referenceTime,
            onProgress: (p) =>
              options.onProgress?.({
                ...p,
                count: initialCount + p.count,
                requests: initialRequests + p.requests,
                retries: initialRetries + p.retries,
              }),
          },
          context,
          checkpoint.exchangeTime,
        )) {
          checkAbort(options.signal);
          let text = '';
          if (format === 'csv')
            text = page.data
              .map((c) => `${csvRow(c, config.market, config.kind)}\n`)
              .join('');
          else if (format === 'jsonl')
            text = page.data.map((c) => `${JSON.stringify(c)}\n`).join('');
          else if (page.data.length)
            text = `${checkpoint.count ? ',' : ''}${page.data.map((c) => JSON.stringify(c)).join(',')}`;
          await writeAll(file, text);
          await file.sync();
          hash.update(text);
          checkpoint = {
            ...checkpoint,
            prefixHash: hash.copy().digest('hex'),
            cursor: page.nextCursor,
            count: checkpoint.count + page.data.length,
            offset: checkpoint.offset + Buffer.byteLength(text),
            requests: initialRequests + page.requests,
            retries: initialRetries + page.retries,
            exchangeTime: page.exchangeTime,
          };
          if (!keepsProgress) await saveCheckpoint(checkpointPath, checkpoint);
        }
      }
      checkAbort(options.signal);
      const footer = format === 'json' ? ']\n' : '';
      await writeAll(file, footer);
      await file.sync();
      hash.update(footer);
      checkpoint = {
        ...checkpoint,
        prefixHash: hash.copy().digest('hex'),
        offset: checkpoint.offset + Buffer.byteLength(footer),
        completed: true,
      };
      if (!keepsProgress) await saveCheckpoint(checkpointPath, checkpoint);
    }
    await file.close();
    file = undefined;
    if (checkpoint.replacedFile && (await exists(outputPath))) {
      const stat = await fs.stat(outputPath);
      if (
        stat.size !== checkpoint.replacedFile.size ||
        stat.mtimeMs !== checkpoint.replacedFile.mtimeMs
      )
        throw new DownloadError(
          'Destination changed during download',
          'DESTINATION_EXISTS',
        );
    }
    if (options.overwrite || checkpoint.replacedFile)
      await fs.rename(partPath, outputPath);
    else {
      // link is an atomic create-if-absent, unlike rename which silently replaces.
      let linked = true;
      try {
        await fs.link(partPath, outputPath);
      } catch (error) {
        if (
          !LINK_UNSUPPORTED.includes(
            (error as NodeJS.ErrnoException).code ?? '',
          )
        )
          throw error;
        linked = false;
      }
      if (linked) await fs.unlink(partPath);
      else {
        // exFAT, FAT32 and SMB lack hard links; the export lock keeps our own writers out.
        if (await exists(outputPath))
          throw new DownloadError(
            'Destination was created during download',
            'DESTINATION_EXISTS',
          );
        await fs.rename(partPath, outputPath);
      }
    }
    // The data file first: without its checkpoint, it could not be told from a file of the user.
    if (keepsProgress) await fs.rm(progressPath, { force: true });
    await fs.rm(checkpointPath, { force: true });
    return {
      pair: config.pair,
      market: config.market,
      outputPath,
      count: checkpoint.count,
      requests: checkpoint.requests,
      retries: checkpoint.retries,
      resumed,
      referenceTime: checkpoint.referenceTime,
    };
  } catch (error) {
    // Nothing was committed, so there is nothing to resume: let a rerun start clean.
    // A replacement that failed leaves the earlier progress as the one to resume.
    if (
      createdPart &&
      (keepsProgress ||
        (!checkpoint.completed && checkpoint.cursor === config.start))
    ) {
      await file?.close();
      file = undefined;
      await Promise.allSettled([
        fs.rm(partPath, { force: true }),
        ...(keepsProgress ? [] : [fs.rm(checkpointPath, { force: true })]),
      ]);
    }
    throw error;
  } finally {
    await file?.close();
    await lock.close();
    await fs.rm(lockPath, { force: true });
  }
}
