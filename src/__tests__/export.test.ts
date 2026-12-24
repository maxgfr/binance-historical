import axios from 'axios';
import { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { exportKlines } from '../export';
import { isStaleLock } from '../lock';
import type { ExportOptions } from '../export';

jest.mock('axios');
const http = axios as jest.Mocked<typeof axios>;
const start = Date.UTC(2024, 0, 1);
const row = (t: number) => [
  t,
  '1',
  '2',
  '0.5',
  '1.5',
  '10',
  t + 59999,
  '15',
  2,
  '5',
  '7.5',
  '0',
];
/** Written by the code of 2.2.1 after one page of the export below: it must stay resumable. */
const PART_221 =
  '[{"openTime":1704067200000,"open":"1","high":"2","low":"0.5","close":"1.5","volume":"10","closeTime":1704067259999,"quoteAssetVolume":"15","trades":2,"takerBaseAssetVolume":"5","takerQuoteAssetVolume":"7.5","ignored":"0"}';
const CHECKPOINT_221 =
  '{"version":1,"fingerprint":"dd18b49ec6c93836de8c6f01dc4fc36194bf10165055e207ca4e99c8836bff15","referenceTime":1797960928134,"cursor":1704067260000,"count":1,"offset":221,"requests":1,"retries":0,"completed":false,"prefixHash":"a1f448dd3f9f549d073e6e97f7f2f03fa36f8dc5bc64b3f859ce2281501917d4","checksum":"9620e0625c77520ad883aaea744c5a30f2a29e04e4606d3057251f485b99f67a"}';
let dir: string;
let options: ExportOptions;
function respond() {
  http.get.mockImplementation(async (_url, config) => ({
    data: [row(config!.params.startTime)],
  }));
}
beforeEach(async () => {
  jest.resetAllMocks();
  dir = await fs.mkdtemp(join(tmpdir(), 'binance-test-'));
  options = {
    pair: 'BTCUSDT',
    interval: '1m',
    startDate: new Date(start),
    endDate: new Date(start + 180000),
    limit: 1,
    requestDelayMs: 0,
    outputPath: join(dir, 'nested', 'data.json'),
  };
  respond();
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});
describe('durable exports', () => {
  it.each(['json', 'csv', 'jsonl'] as const)(
    'resumes %s after a partially written page and produces identical bytes',
    async (format) => {
      const complete = { ...options, format };
      await exportKlines(complete);
      const expected = await fs.readFile(options.outputPath, 'utf8');
      expect(await fs.readdir(join(dir, 'nested'))).toEqual(['data.json']);
      const interrupted = {
        ...complete,
        outputPath: join(dir, `interrupted.${format}`),
      };
      http.get
        .mockReset()
        .mockResolvedValueOnce({ data: [row(start)] })
        .mockRejectedValueOnce(new Error('offline'));
      await expect(exportKlines(interrupted)).rejects.toThrow('offline');
      await expect(fs.access(interrupted.outputPath)).rejects.toThrow();
      await fs.appendFile(`${interrupted.outputPath}.part`, 'incomplete write');
      const checkpoint = JSON.parse(
        await fs.readFile(`${interrupted.outputPath}.checkpoint.json`, 'utf8'),
      );
      expect(checkpoint.count).toBe(1);
      http.get.mockReset();
      respond();
      const result = await exportKlines({
        ...interrupted,
        resume: true,
        referenceTime: Date.now() + 10000,
      });
      expect(result.count).toBe(3);
      expect(result.resumed).toBe(true);
      expect(result.referenceTime).toBe(checkpoint.referenceTime);
      expect(http.get.mock.calls[0][1]?.params.startTime).toBe(start + 60000);
      expect(await fs.readFile(interrupted.outputPath, 'utf8')).toBe(expected);
      await expect(
        fs.access(`${interrupted.outputPath}.checkpoint.json`),
      ).rejects.toMatchObject({ code: 'ENOENT' });
    },
  );
  it('removes completed checkpoints and refuses replacing the final export, including with resume', async () => {
    await exportKlines(options);
    await expect(exportKlines(options)).rejects.toMatchObject({
      code: 'DESTINATION_EXISTS',
    });
    http.get.mockClear();
    await expect(
      exportKlines({ ...options, resume: true }),
    ).rejects.toMatchObject({ code: 'DESTINATION_EXISTS' });
    expect(await fs.readdir(join(dir, 'nested'))).toEqual(['data.json']);
    expect(http.get).not.toHaveBeenCalled();
  });
  it('preserves the old final file while overwriting and can resume the replacement', async () => {
    await exportKlines(options);
    const old = await fs.readFile(options.outputPath, 'utf8');
    http.get
      .mockReset()
      .mockResolvedValueOnce({ data: [row(start)] })
      .mockRejectedValueOnce(new Error('offline'));
    await expect(exportKlines({ ...options, overwrite: true })).rejects.toThrow(
      'offline',
    );
    expect(await fs.readFile(options.outputPath, 'utf8')).toBe(old);
    http.get.mockReset();
    respond();
    expect((await exportKlines({ ...options, resume: true })).count).toBe(3);
    expect(await fs.readFile(options.outputPath, 'utf8')).toBe(old);
  });
  const names = () => fs.readdir(join(dir, 'nested'));
  /** Leaves one saved candle and its checkpoint, and returns both files. */
  const interrupt = async () => {
    http.get
      .mockReset()
      .mockResolvedValueOnce({ data: [row(start)] })
      .mockRejectedValue({ response: { status: 503 } });
    await expect(
      exportKlines({ ...options, maxRetries: 0 }),
    ).rejects.toMatchObject({ status: 503 });
    return progress();
  };
  const progress = () =>
    Promise.all(
      ['part', 'checkpoint.json'].map((suffix) =>
        fs.readFile(`${options.outputPath}.${suffix}`, 'utf8'),
      ),
    );
  it.each([
    ['page one again', () => ({ data: [row(start)] })],
    [
      'HTTP 206',
      (t: number) => ({ status: t === start ? 200 : 206, data: [row(t)] }),
    ],
  ])(
    'keeps the previous export when its replacement gets %s',
    async (_name, answer) => {
      await exportKlines(options);
      const old = await fs.readFile(options.outputPath, 'utf8');
      http.get.mockReset();
      http.get.mockImplementation(async (_url, config) =>
        answer(config!.params.startTime),
      );
      await expect(
        exportKlines({ ...options, overwrite: true }),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
      expect(await fs.readFile(options.outputPath, 'utf8')).toBe(old);
    },
  );
  it.each([
    ['at once', []],
    ['after a page', [{ data: [row(start)] }]],
  ])(
    'keeps resumable progress when a replacement fails %s',
    async (_name, pages) => {
      const saved = await interrupt();
      http.get.mockReset();
      for (const page of pages) http.get.mockResolvedValueOnce(page);
      http.get.mockRejectedValue(new Error('offline'));
      await expect(
        exportKlines({ ...options, overwrite: true }),
      ).rejects.toThrow('offline');
      expect(await progress()).toEqual(saved);
      expect(await names()).toEqual([
        'data.json.checkpoint.json',
        'data.json.part',
      ]);
      http.get.mockReset();
      respond();
      expect((await exportKlines({ ...options, resume: true })).count).toBe(3);
      expect(http.get).toHaveBeenCalledTimes(2);
      expect(await names()).toEqual(['data.json']);
    },
  );
  it('replaces resumable progress once the replacement is complete', async () => {
    await interrupt();
    http.get.mockReset();
    respond();
    expect((await exportKlines({ ...options, overwrite: true })).count).toBe(3);
    expect(http.get.mock.calls[0][1]?.params.startTime).toBe(start);
    expect(await names()).toEqual(['data.json']);
  });
  it('leaves an unrelated file with the name of a former temporary file', async () => {
    await fs.mkdir(join(dir, 'nested'));
    const path = `${options.outputPath}.checkpoint.json.tmp`;
    await fs.writeFile(path, 'unrelated');
    await exportKlines(options);
    expect(await fs.readFile(path, 'utf8')).toBe('unrelated');
    expect(await names()).toEqual([
      'data.json',
      'data.json.checkpoint.json.tmp',
    ]);
  });
  it.each(['part', 'checkpoint.json'])(
    'refuses to overwrite an unrelated .%s file',
    async (suffix) => {
      await fs.mkdir(join(dir, 'nested'));
      const path = `${options.outputPath}.${suffix}`;
      await fs.writeFile(path, '{"mine": true}');
      await expect(
        exportKlines({ ...options, overwrite: true }),
      ).rejects.toMatchObject({ code: 'DESTINATION_EXISTS' });
      expect(await fs.readFile(path, 'utf8')).toBe('{"mine": true}');
      expect(http.get).not.toHaveBeenCalled();
    },
  );
  it('selects the same candles when it resumes after the exchange clock moved on', async () => {
    const at = (time: number, t: number) => ({
      data: [row(t)],
      headers: { date: new Date(time).toUTCString() },
    });
    const late = {
      ...options,
      endDate: new Date(start + 120000),
      referenceTime: start + 600000,
    };
    http.get
      .mockResolvedValueOnce(at(start + 90000, start))
      .mockRejectedValueOnce(new Error('offline'));
    await expect(exportKlines(late)).rejects.toThrow('offline');
    http.get.mockResolvedValueOnce(at(start + 180000, start + 60000));
    expect((await exportKlines({ ...late, resume: true })).count).toBe(1);
  });
  it('resumes a checkpoint written by version 2.2.1', async () => {
    await fs.mkdir(join(dir, 'nested'));
    await fs.writeFile(`${options.outputPath}.part`, PART_221);
    await fs.writeFile(`${options.outputPath}.checkpoint.json`, CHECKPOINT_221);
    const result = await exportKlines({ ...options, resume: true });
    expect(result).toMatchObject({ count: 3, resumed: true, requests: 3 });
    expect(http.get.mock.calls[0][1]?.params.startTime).toBe(start + 60000);
    expect(
      JSON.parse(await fs.readFile(options.outputPath, 'utf8')).map(
        (c: { openTime: number }) => c.openTime,
      ),
    ).toEqual([start, start + 60000, start + 120000]);
  });
  it('rejects mismatched or corrupted checkpoints', async () => {
    http.get
      .mockResolvedValueOnce({ data: [row(start)] })
      .mockRejectedValueOnce(new Error('offline'));
    await expect(exportKlines(options)).rejects.toThrow();
    await expect(
      exportKlines({ ...options, pair: 'ETHUSDT', resume: true }),
    ).rejects.toMatchObject({ code: 'INVALID_CHECKPOINT' });
    const part = `${options.outputPath}.part`;
    const data = await fs.readFile(part, 'utf8');
    await fs.writeFile(part, data.replace('1.5', '9.5'));
    await expect(
      exportKlines({ ...options, resume: true }),
    ).rejects.toMatchObject({ code: 'INVALID_CHECKPOINT' });
  });
  it('downloads what was asked even when the caller reuses its options object', async () => {
    // As a loop does that changes one object and starts every export at once.
    const symbols = ['BTCUSDT', 'ETHUSDT'];
    const end = new Date(start + 180000);
    const shared = { ...options, endDate: end };
    const jobs = symbols.map((pair) => {
      shared.pair = pair;
      shared.outputPath = join(dir, `${pair}.json`);
      return exportKlines(shared);
    });
    end.setTime(start + 60000);
    const results = await Promise.all(jobs);
    expect(results.map(({ pair, count }) => [pair, count])).toEqual([
      ['BTCUSDT', 3],
      ['ETHUSDT', 3],
    ]);
    const asked = http.get.mock.calls.map(
      ([, config]) => config?.params.symbol,
    );
    expect(asked.sort()).toEqual([
      ...Array(3).fill('BTCUSDT'),
      ...Array(3).fill('ETHUSDT'),
    ]);
  });
  it('writes valid empty outputs', async () => {
    http.get.mockResolvedValue({ data: [] });
    expect((await exportKlines(options)).count).toBe(0);
    expect(JSON.parse(await fs.readFile(options.outputPath, 'utf8'))).toEqual(
      [],
    );
    expect(await fs.readdir(join(dir, 'nested'))).toEqual(['data.json']);
  });
  it('writes one candle object per line in jsonl, and nothing when empty', async () => {
    await exportKlines({ ...options, format: 'jsonl' });
    const lines = (await fs.readFile(options.outputPath, 'utf8')).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[3]).toBe('');
    expect(lines.slice(0, 3).map((l) => JSON.parse(l).openTime)).toEqual([
      start,
      start + 60000,
      start + 120000,
    ]);
    http.get.mockResolvedValue({ data: [] });
    const empty = join(dir, 'empty.jsonl');
    await exportKlines({ ...options, format: 'jsonl', outputPath: empty });
    expect(await fs.readFile(empty, 'utf8')).toBe('');
  });
  it('writes price-only CSV columns for mark klines', async () => {
    await exportKlines({
      ...options,
      market: 'usd-m',
      kind: 'mark',
      format: 'csv',
    });
    const [header, first] = (
      await fs.readFile(options.outputPath, 'utf8')
    ).split('\n');
    expect(header).toBe('openTime,open,high,low,close,closeTime');
    expect(first).toBe(`${start},1,2,0.5,1.5,${start + 59999}`);
  });
  it('keeps the fingerprint of trade checkpoints written by earlier versions', async () => {
    http.get
      .mockResolvedValueOnce({ data: [row(start)] })
      .mockRejectedValueOnce(new Error('offline'));
    await expect(exportKlines(options)).rejects.toThrow('offline');
    const checkpoint = JSON.parse(
      await fs.readFile(`${options.outputPath}.checkpoint.json`, 'utf8'),
    );
    expect(checkpoint.fingerprint).toBe(
      createHash('sha256')
        .update(
          JSON.stringify({
            pair: 'BTCUSDT',
            market: 'spot',
            interval: '1m',
            start,
            end: start + 180000,
            includeOpen: false,
            format: 'json',
          }),
        )
        .digest('hex'),
    );
    await expect(
      exportKlines({ ...options, market: 'usd-m', resume: true }),
    ).rejects.toMatchObject({ code: 'INVALID_CHECKPOINT' });
  });
  it('does not resume a trade checkpoint as another kind', async () => {
    const futures = { ...options, market: 'usd-m' as const };
    http.get
      .mockResolvedValueOnce({ data: [row(start)] })
      .mockRejectedValueOnce(new Error('offline'));
    await expect(exportKlines(futures)).rejects.toThrow('offline');
    await expect(
      exportKlines({ ...futures, kind: 'mark', resume: true }),
    ).rejects.toMatchObject({ code: 'INVALID_CHECKPOINT' });
  });
  it('uses COIN-M CSV field names and units', async () => {
    await exportKlines({ ...options, market: 'coin-m', format: 'csv' });
    const text = await fs.readFile(options.outputPath, 'utf8');
    expect(text.split('\n')[0]).toContain(
      'baseAssetVolume,trades,takerVolume,takerBaseAssetVolume',
    );
    expect(text).not.toContain('quoteAssetVolume');
  });
  it('leaves a resumable checkpoint on cancellation between pages', async () => {
    const controller = new AbortController();
    await expect(
      exportKlines({
        ...options,
        signal: controller.signal,
        onProgress: () => controller.abort(),
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    const cp = JSON.parse(
      await fs.readFile(`${options.outputPath}.checkpoint.json`, 'utf8'),
    );
    expect(cp.count).toBe(1);
    await expect(fs.access(`${options.outputPath}.lock`)).rejects.toThrow();
    await exportKlines({ ...options, resume: true });
    expect(
      JSON.parse(await fs.readFile(options.outputPath, 'utf8')),
    ).toHaveLength(3);
    expect(await fs.readdir(join(dir, 'nested'))).toEqual(['data.json']);
  });
  it('leaves nothing behind when a new export fails before its first page', async () => {
    http.get.mockRejectedValue({
      response: { status: 400, data: { code: -1121, msg: 'Invalid symbol.' } },
    });
    await expect(exportKlines(options)).rejects.toMatchObject({
      binanceCode: -1121,
    });
    expect(await fs.readdir(join(dir, 'nested'))).toEqual([]);
    await expect(exportKlines(options)).rejects.toMatchObject({
      binanceCode: -1121,
    });
  });
  it('refuses a second writer', async () => {
    await fs.mkdir(join(dir, 'nested'));
    await fs.writeFile(`${options.outputPath}.lock`, 'another writer');
    await expect(exportKlines(options)).rejects.toMatchObject({
      code: 'EXPORT_LOCKED',
    });
    expect(http.get).not.toHaveBeenCalled();
  });
});

describe('stale locks', () => {
  const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;
  it('recognizes a dead local writer, which resume recovers', async () => {
    http.get
      .mockResolvedValueOnce({ data: [row(start)] })
      .mockRejectedValueOnce(new Error('offline'));
    await expect(exportKlines(options)).rejects.toThrow('offline');
    const lockPath = `${options.outputPath}.lock`;
    await fs.writeFile(
      lockPath,
      JSON.stringify({ pid: deadPid(), hostname: hostname() }),
    );
    expect(await isStaleLock(lockPath)).toBe(true);
    await expect(exportKlines(options)).rejects.toMatchObject({
      code: 'EXPORT_LOCKED',
    });
    expect((await exportKlines({ ...options, resume: true })).count).toBe(3);
    await expect(fs.access(lockPath)).rejects.toThrow();
  });
  it.each([
    ['another host', () => ({ pid: deadPid(), hostname: 'elsewhere' })],
    ['a live writer', () => ({ pid: process.pid, hostname: hostname() })],
    ['an unreadable lock', () => 'garbage'],
  ])('does not consider %s stale', async (_name, owner) => {
    const lockPath = join(dir, 'data.json.lock');
    await fs.writeFile(lockPath, JSON.stringify(owner()));
    expect(await isStaleLock(lockPath)).toBe(false);
  });
});

describe('finalization recovery', () => {
  afterEach(() => jest.restoreAllMocks());
  it('resumes a ready export after failure to publish the final path', async () => {
    jest.spyOn(fs, 'link').mockRejectedValueOnce(new Error('publish failure'));
    await expect(exportKlines(options)).rejects.toThrow('publish failure');
    http.get.mockClear();
    await exportKlines({ ...options, resume: true });
    expect(http.get).not.toHaveBeenCalled();
    expect(
      JSON.parse(await fs.readFile(options.outputPath, 'utf8')),
    ).toHaveLength(3);
  });
  it.each(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'])(
    'publishes by rename when hard links are unsupported (%s)',
    async (code) => {
      jest
        .spyOn(fs, 'link')
        .mockRejectedValueOnce(
          Object.assign(new Error('no hard links'), { code }),
        );
      expect((await exportKlines(options)).count).toBe(3);
      expect(
        JSON.parse(await fs.readFile(options.outputPath, 'utf8')),
      ).toHaveLength(3);
      expect(await fs.readdir(join(dir, 'nested'))).toEqual(['data.json']);
    },
  );
  it('recovers interruption between linking the final file and removing the partial name', async () => {
    jest.spyOn(fs, 'unlink').mockRejectedValueOnce(new Error('unlink failure'));
    await expect(exportKlines(options)).rejects.toThrow('unlink failure');
    await fs.access(options.outputPath);
    await fs.access(`${options.outputPath}.part`);
    http.get.mockClear();
    await exportKlines({ ...options, resume: true });
    expect(http.get).not.toHaveBeenCalled();
    await expect(fs.access(`${options.outputPath}.part`)).rejects.toThrow();
    expect(await fs.readdir(join(dir, 'nested'))).toEqual(['data.json']);
  });
  it('recovers a completed export after checkpoint cleanup fails without downloading it again', async () => {
    const originalRm = fs.rm.bind(fs);
    const checkpointPath = `${options.outputPath}.checkpoint.json`;
    jest.spyOn(fs, 'rm').mockImplementation(async (path, rmOptions) => {
      if (path === checkpointPath) throw new Error('cleanup failure');
      return originalRm(path, rmOptions);
    });
    await expect(exportKlines(options)).rejects.toThrow('cleanup failure');
    await fs.access(options.outputPath);
    await fs.access(`${options.outputPath}.checkpoint.json`);
    jest.restoreAllMocks();
    http.get.mockClear();
    const result = await exportKlines({ ...options, resume: true });
    expect(result.count).toBe(3);
    expect(result.resumed).toBe(true);
    expect(http.get).not.toHaveBeenCalled();
    expect(await fs.readdir(join(dir, 'nested'))).toEqual(['data.json']);
  });
  it('detects corrupted cursor metadata even if the stored prefix is intact', async () => {
    http.get
      .mockResolvedValueOnce({ data: [row(start)] })
      .mockRejectedValueOnce(new Error('offline'));
    await expect(exportKlines(options)).rejects.toThrow();
    const path = `${options.outputPath}.checkpoint.json`;
    const cp = JSON.parse(await fs.readFile(path, 'utf8'));
    cp.cursor += 60000;
    await fs.writeFile(path, JSON.stringify(cp));
    await expect(
      exportKlines({ ...options, resume: true }),
    ).rejects.toMatchObject({ code: 'INVALID_CHECKPOINT' });
  });
});
