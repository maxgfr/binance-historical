import axios from 'axios';
import prompts from 'prompts';
import { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../cli';
import { formatProgress } from '../cli-download';
import { outputName } from '../format';

jest.mock('axios');
jest.mock('prompts');
const http = axios as jest.Mocked<typeof axios>;
const ask = prompts as jest.MockedFunction<typeof prompts>;
const start = Date.UTC(2024, 0, 1);
const row = [
  start,
  '1',
  '2',
  '0.5',
  '1.5',
  '10',
  start + 59999,
  '15',
  2,
  '5',
  '7.5',
  '0',
];
let dir: string;
let stdout: string;
let stderr: string;
let outSpy: jest.SpyInstance;
let errSpy: jest.SpyInstance;
const invoke = (...args: string[]) =>
  runCommand(['node', 'binance-historical', ...args]);
const args = () => [
  '--pair',
  'BTCUSDT',
  '--interval',
  '1m',
  '--start',
  '2024-01-01',
  '--end',
  '2024-01-01T00:01:00Z',
  '--output',
  dir,
];
beforeEach(async () => {
  jest.resetAllMocks();
  http.get.mockResolvedValue({ data: [row] });
  dir = await fs.mkdtemp(join(tmpdir(), 'binance-cli-'));
  stdout = '';
  stderr = '';
  outSpy = jest.spyOn(process.stdout, 'write').mockImplementation((text) => {
    stdout += String(text);
    return true;
  });
  errSpy = jest.spyOn(process.stderr, 'write').mockImplementation((text) => {
    stderr += String(text);
    return true;
  });
  process.exitCode = 0;
});
afterEach(async () => {
  outSpy.mockRestore();
  errSpy.mockRestore();
  process.exitCode = 0;
  await fs.rm(dir, { recursive: true, force: true });
});
describe('actual CLI', () => {
  it.each(
    [
      ['--output', '--json'],
      ['-o', '--json'],
      ['--output', '--jsno', '--json'],
      ['--output', '-', '--json'],
      ['--output', '-h', '--json'],
      ['--base-url', '--json'],
    ].map((args) => [args]),
  )('refuses an option without its value: %j', async (extra) => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      await invoke('download', ...args().slice(0, -2), ...extra);
      expect(process.exitCode).toBe(2);
      expect(JSON.parse(stdout).error).toMatchObject({
        code: 'INVALID_ARGUMENT',
        message: expect.stringContaining('Missing value for --'),
      });
      expect(await fs.readdir(dir)).toEqual([]);
      expect(http.get).not.toHaveBeenCalled();
    } finally {
      process.chdir(cwd);
    }
  });
  it('takes a directory that starts with a dash after an equals sign', async () => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      await invoke(
        'download',
        ...args().slice(0, -2),
        '--output=-data',
        '--json',
      );
      expect(process.exitCode).toBe(0);
      expect(await fs.readdir(dir)).toEqual(['-data']);
    } finally {
      process.chdir(cwd);
    }
  });
  it.each(['--base-url', '--bse-url'])(
    'keeps the credentials given to %s out of the report',
    async (flag) => {
      const url = 'ftp://dummy:dummy@example.invalid';
      for (const extra of [[flag, url], [`${flag}=${url}`]]) {
        stdout = '';
        await invoke('download', ...args(), ...extra, '--json');
        expect(process.exitCode).toBe(2);
        expect(JSON.parse(stdout).error.code).toBe('INVALID_ARGUMENT');
        expect(stdout + stderr).not.toContain('dummy');
      }
    },
  );
  it('resumes a batch without the symbols that are complete', async () => {
    const batch = [...args().slice(2), '--max-retries', '0', '--json'];
    let ethFails = true;
    http.get.mockImplementation(async (_url, config) => {
      if (config!.params.symbol === 'ETHUSDT' && ethFails)
        throw { response: { status: 503 } };
      return { data: [row] };
    });
    await invoke('download', '--pairs', 'BTCUSDT,ETHUSDT', ...batch);
    expect(process.exitCode).toBe(1);
    ethFails = false;
    stdout = '';
    await invoke(
      'download',
      '--pairs',
      'BTCUSDT,ETHUSDT',
      ...batch,
      '--resume',
    );
    const [btc, eth] = JSON.parse(stdout).results;
    expect(eth.status).toBe('success');
    expect(btc.error).toMatchObject({
      code: 'DESTINATION_EXISTS',
      message: expect.stringContaining('leave out this symbol'),
    });
    await fs.rm(eth.outputPath);
    await invoke('download', '--pairs', 'ETHUSDT', ...batch, '--resume');
    expect(process.exitCode).toBe(0);
  });
  it.each([true, false])(
    'supports documented invocation (download=%s) and directory without trailing slash',
    async (subcommand) => {
      await invoke(...(subcommand ? ['download'] : []), ...args(), '--json');
      const report = JSON.parse(stdout);
      expect(report.status).toBe('success');
      expect(report.results[0].count).toBe(1);
      expect(
        report.results[0].outputPath.startsWith(join(dir, 'spot_BTCUSDT')),
      ).toBe(true);
      expect(
        JSON.parse(await fs.readFile(report.results[0].outputPath, 'utf8')),
      ).toHaveLength(1);
      expect(stderr).toBe('');
      expect(ask).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(0);
    },
  );
  it('reports HTTP failure with nonzero exit instead of silent success', async () => {
    http.get.mockRejectedValue({
      response: { status: 400, data: { code: -1121, msg: 'Invalid symbol' } },
    });
    await invoke('download', ...args(), '--json');
    const report = JSON.parse(stdout);
    expect(report.status).toBe('error');
    expect(report.results[0].error.code).toBe('INVALID_SYMBOL');
    expect(report.results[0].error.message).toContain(report.results[0].pair);
    expect(report.results[0].error.binanceCode).toBe(-1121);
    expect(report.results[0].resumable).toBe(false);
    expect(await fs.readdir(dir)).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
  it.each(
    [
      ['--non-interactive'],
      ['--json'],
      ['--pair', '../BTC', '--json'],
      ['--bad-option', '--json'],
    ].map((args) => [args]),
  )(
    'fails incomplete/invalid invocations without prompting: %j',
    async (extra) => {
      await invoke('download', ...extra);
      expect(process.exitCode).toBe(2);
      expect(http.get).not.toHaveBeenCalled();
      expect(ask).not.toHaveBeenCalled();
      if (extra.includes('--json'))
        expect(JSON.parse(stdout).status).toBe('error');
    },
  );
  it('describes capabilities and COIN-M output for agents', async () => {
    await invoke('describe', '--json');
    const report = JSON.parse(stdout);
    expect(report.markets.spot.intervals).toContain('1s');
    expect(report.markets['coin-m'].fields).toContain('baseAssetVolume');
    expect(report.markets.spot.kinds).toEqual({
      trade: { fields: report.markets.spot.fields },
    });
    expect(report.markets['usd-m'].kinds.index.fields).toEqual([
      'openTime',
      'open',
      'high',
      'low',
      'close',
      'closeTime',
    ]);
    expect(report.dates.end).toBe('exclusive');
    expect(http.get).not.toHaveBeenCalled();
  });
  it('finishes other pairs on one failure and preserves requested order', async () => {
    http.get.mockImplementation(async (_url, config) => {
      if (config!.params.symbol === 'BAD')
        throw { response: { status: 400, data: { msg: 'Invalid symbol' } } };
      return { data: [row] };
    });
    await invoke(
      'download',
      '--pairs',
      'BTCUSDT,BAD,ETHUSDT,BTCUSDT',
      ...args().slice(2),
      '--json',
    );
    const report = JSON.parse(stdout);
    expect(report.results.map((r: { pair: string }) => r.pair)).toEqual([
      'BTCUSDT',
      'BAD',
      'ETHUSDT',
    ]);
    expect(report.results.map((r: { status: string }) => r.status)).toEqual([
      'success',
      'error',
      'success',
    ]);
    expect(process.exitCode).toBe(1);
  });
  it('supports hybrid interaction and validates the resulting dates', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      value: true,
    });
    ask.mockResolvedValue({
      start: '2024-02-30',
      end: '2024-03-01',
      output: dir,
    });
    try {
      await invoke('download', '--pair', 'ETHUSDT', '--interval', '1m');
      expect(ask).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBe(2);
      expect(http.get).not.toHaveBeenCalled();
    } finally {
      if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
  });
  it('reports an export locked by a dead local writer as resumable', async () => {
    const outputPath = join(
      dir,
      outputName(
        'spot',
        'BTCUSDT',
        '1m',
        new Date(start),
        new Date(start + 60000),
        'json',
      ),
    );
    await fs.writeFile(`${outputPath}.checkpoint.json`, '{}');
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    await fs.writeFile(
      `${outputPath}.lock`,
      JSON.stringify({ pid, hostname: hostname() }),
    );
    await invoke('download', ...args(), '--json');
    const [result] = JSON.parse(stdout).results;
    expect(result.error.code).toBe('EXPORT_LOCKED');
    expect(result.error.message).toContain('--resume');
    expect(result.resumable).toBe(true);
    expect(http.get).not.toHaveBeenCalled();
  });
  it('validates pair and dates while prompting', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      value: true,
    });
    ask.mockResolvedValue({});
    try {
      await invoke('download', '--interval', '1m');
      const questions = ask.mock.calls[0][0] as prompts.PromptObject[];
      const validate = (name: string, value: string) =>
        (
          questions.find((q) => q.name === name)?.validate as (
            v: string,
          ) => true | string
        )(value);
      expect(validate('pair', '../BTC')).toMatch(/Pair must contain/);
      expect(validate('pair', 'ethusdt')).toBe(true);
      for (const name of ['start', 'end']) {
        expect(validate(name, '2024-02-30')).toMatch(/Invalid calendar date/);
        expect(validate(name, '2024-02-29')).toBe(true);
      }
    } finally {
      if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
  });
  it('passes network options to the client', async () => {
    http.get.mockRejectedValue({
      response: { status: 503, data: { msg: 'Unavailable' } },
    });
    await invoke(
      'download',
      ...args(),
      '--base-url',
      'https://api.binance.us/api/v3/',
      '--max-retries',
      '0',
      '--timeout',
      '1234',
      '--request-delay',
      '0',
      '--json',
    );
    expect(http.get).toHaveBeenCalledTimes(1);
    expect(http.get.mock.calls[0][0]).toBe(
      'https://api.binance.us/api/v3/klines',
    );
    expect(http.get.mock.calls[0][1]?.timeout).toBe(1234);
    expect(JSON.parse(stdout).results[0].error.code).toBe('NETWORK_ERROR');
  });
  it.each([
    ['--timeout', '0'],
    ['--timeout', '1.5'],
    ['--max-retries', '-1'],
    ['--request-delay', 'soon'],
    ['--base-url', 'ftp://example.com'],
  ])('rejects %s %s before any request', async (flag, value) => {
    await invoke('download', ...args(), flag, value, '--json');
    expect(process.exitCode).toBe(2);
    expect(JSON.parse(stdout).error.code).toBe('INVALID_ARGUMENT');
    expect(http.get).not.toHaveBeenCalled();
  });
  it('downloads futures mark klines into a kind-specific file', async () => {
    await invoke(
      'download',
      ...args(),
      '--market',
      'usd-m',
      '--kind',
      'mark',
      '--json',
    );
    const [result] = JSON.parse(stdout).results;
    expect(result.status).toBe('success');
    expect(result.outputPath.startsWith(join(dir, 'usd-m-mark_BTCUSDT_'))).toBe(
      true,
    );
    expect(http.get.mock.calls[0][0]).toContain('/fapi/v1/markPriceKlines');
    expect(
      Object.keys(JSON.parse(await fs.readFile(result.outputPath, 'utf8'))[0]),
    ).toEqual(['openTime', 'open', 'high', 'low', 'close', 'closeTime']);
  });
  it.each([
    ['--market', 'spot', '--kind', 'mark'],
    ['--market', 'usd-m', '--kind', 'last'],
  ])('rejects unsupported kinds: %s %s %s %s', async (...extra) => {
    await invoke('download', ...args(), ...extra, '--json');
    expect(process.exitCode).toBe(2);
    expect(http.get).not.toHaveBeenCalled();
  });
  it('uses explicit root options with the subcommand', async () => {
    await invoke(
      '--market',
      'coin-m',
      '--format',
      'csv',
      'download',
      ...args(),
      '--json',
    );
    const result = JSON.parse(stdout).results[0];
    expect(result.market).toBe('coin-m');
    expect(result.outputPath).toMatch(/\.csv$/);
  });
});

it('keeps JSON reporting when a flag value happens to be "describe"', async () => {
  // An invalid pair avoids creating the relative output directory.
  await invoke(
    'download',
    '--pair',
    '../BAD',
    '--output',
    'describe',
    '--json',
  );
  expect(JSON.parse(stdout).error.code).toBe('INVALID_ARGUMENT');
  expect(stderr).toBe('');
});

it('gives 1m and 1M exports distinct names on case-insensitive filesystems', () => {
  const name = (interval: string) =>
    outputName(
      'spot',
      'BTCUSDT',
      interval,
      new Date(start),
      new Date(start + 86400000),
      'json',
    ).toLowerCase();
  expect(name('1M')).not.toBe(name('1m'));
  expect(name('1M')).toContain('_1mo_');
});

it('reports resumed progress with a per-pair rate, percentage and ETA', () => {
  const minute = 60000;
  const state = { start, end: start + 4000 * minute };
  const progress = (count: number) => ({
    pair: 'BTCUSDT',
    count,
    cursor: start + count * minute,
    requests: 1,
    retries: 0,
  });
  formatProgress('BTCUSDT', progress(1000), state, 5000);
  const line = formatProgress('BTCUSDT', progress(1500), state, 6000);
  expect(line).toContain('37.5%');
  expect(line).toContain('1500 candles');
  expect(line).toContain('500/s');
  expect(line).toContain('ETA 5s');
});
