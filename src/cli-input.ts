import prompts from 'prompts';
import { Command } from 'commander';
import {
  DownloadError,
  INTERVALS,
  invalid,
  MARKETS,
  normalizeBaseUrl,
  normalizePair,
  parseDate,
} from './config';
import type { BinanceInterval, KlineKind, Market } from './types';

export interface CliOptions {
  pair?: string;
  pairs?: string;
  interval?: string;
  start?: string;
  end?: string;
  output?: string;
  format: string;
  market: string;
  concurrency: string;
  nonInteractive?: boolean;
  json?: boolean;
  includeOpen?: boolean;
  resume?: boolean;
  overwrite?: boolean;
  formatExplicit?: boolean;
  kind: string;
  timeout: string;
  maxRetries: string;
  requestDelay: string;
  baseUrl?: string;
}
export function downloadOptions(command: Command): Command {
  return command
    .option('-p, --pair <symbol>', 'Trading pair or contract symbol')
    .option(
      '--pairs <symbols>',
      'Comma-separated symbols; mutually exclusive with --pair',
    )
    .option(
      '-i, --interval <interval>',
      `Candle interval (${INTERVALS.join(', ')})`,
    )
    .option(
      '-s, --start <date>',
      'Inclusive start: YYYY-MM-DD or ISO 8601 with timezone',
    )
    .option(
      '-e, --end <date>',
      'Exclusive end: YYYY-MM-DD or ISO 8601 with timezone',
    )
    .option(
      '-o, --output <directory>',
      'Output directory; filenames are generated',
    )
    .option(
      '-f, --format <format>',
      'Export file format (json, csv, jsonl)',
      'json',
    )
    .option('--market <market>', 'spot, usd-m or coin-m', 'spot')
    .option(
      '--kind <kind>',
      'trade, or for usd-m and coin-m: mark, index (--pair is the underlying pair) or premium',
      'trade',
    )
    .option('--concurrency <number>', 'Concurrent symbols (1–4)', '2')
    .option(
      '--include-open',
      'Include candles still forming at the reference instant',
    )
    .option('--resume', 'Resume a matching export using its checkpoint')
    .option(
      '--overwrite',
      'Replace existing exports after a successful download',
    )
    .option('--timeout <ms>', 'Per-request timeout in milliseconds', '30000')
    .option('--max-retries <n>', 'Retries for transient failures', '3')
    .option(
      '--request-delay <ms>',
      'Minimum spacing between request starts in milliseconds',
      '100',
    )
    .option(
      '--base-url <url>',
      'Replace the market REST root, e.g. https://api.binance.us/api/v3',
    )
    .option(
      '--non-interactive',
      'Fail on missing arguments instead of prompting',
    )
    .option(
      '--json',
      'Emit one machine-readable report on stdout; implies non-interactive',
    );
}
/**
 * Commander takes the next argument as the value of an option even when it is another option:
 * `--output --json` would write into a directory called --json.
 */
export function checkValues(argv: string[]): void {
  const options = downloadOptions(new Command()).options.filter(
    (option) => option.required,
  );
  for (let i = 0; i < argv.length && argv[i] !== '--'; i++) {
    const option = options.find(({ short, long }) =>
      [short, long].includes(argv[i]),
    );
    if (option && argv[++i]?.startsWith('-'))
      invalid(
        `Missing value for ${option.long}. A value that starts with a dash is written ${option.long}=<value>`,
      );
  }
}
/** Prompt validator: the parser's message is shown inline instead of exiting later. */
const check =
  (parse: (value: string) => unknown) =>
  (value: string): true | string => {
    try {
      parse(value);
      return true;
    } catch (error) {
      if (error instanceof DownloadError) return error.message;
      throw error;
    }
  };
export async function completeOptions(
  options: CliOptions,
): Promise<CliOptions> {
  if (options.pair !== undefined && options.pairs !== undefined)
    invalid('--pair and --pairs are mutually exclusive');
  if (!Object.prototype.hasOwnProperty.call(MARKETS, options.market))
    invalid('Market must be spot, usd-m or coin-m');
  const { kinds } = MARKETS[options.market as Market];
  if (!kinds.includes(options.kind as KlineKind))
    invalid(`Kind must be ${kinds.join(', ')} for ${options.market}`);
  if (!['json', 'csv', 'jsonl'].includes(options.format))
    invalid('Format must be json, csv or jsonl');
  if (options.resume && options.overwrite)
    invalid('--resume and --overwrite are mutually exclusive');
  if (!/^[1-4]$/.test(options.concurrency))
    invalid('Concurrency must be between 1 and 4');
  for (const [flag, value, minimum] of [
    ['--timeout', options.timeout, 1],
    ['--max-retries', options.maxRetries, 0],
    ['--request-delay', options.requestDelay, 0],
  ] as const)
    if (
      !/^\d+$/.test(value) ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) < minimum
    )
      invalid(`${flag} must be an integer of at least ${minimum}`);
  if (options.baseUrl !== undefined) normalizeBaseUrl(options.baseUrl);
  if (options.start !== undefined) parseDate(options.start);
  if (options.end !== undefined) parseDate(options.end);
  if (
    options.interval !== undefined &&
    !MARKETS[options.market as Market].intervals.includes(
      options.interval as BinanceInterval,
    )
  )
    invalid(
      `Invalid interval "${options.interval}" for ${options.market}; use ${MARKETS[
        options.market as Market
      ].intervals.join(', ')}`,
    );
  if (options.pair !== undefined) normalizePair(options.pair);
  if (options.pairs !== undefined)
    options.pairs.split(',').forEach(normalizePair);
  const required = ['interval', 'start', 'end', 'output'] as const;
  const missing: string[] = required.filter((key) => !options[key]);
  if (!options.pair && !options.pairs) missing.unshift('pair');
  if (
    missing.length &&
    (options.nonInteractive || options.json || !process.stdin.isTTY)
  )
    invalid(
      `Missing required options: ${missing.map((k) => `--${k}`).join(', ')}`,
    );
  if (!missing.length) return options;
  const defaultEnd = options.end ?? new Date().toISOString().slice(0, 10);
  const defaultStart = new Date(parseDate(defaultEnd).getTime() - 30 * 86400000)
    .toISOString()
    .slice(0, 10);
  const questions: prompts.PromptObject[] = [
    {
      name: 'pair',
      type: 'text',
      message: 'Trading pair or contract:',
      initial: 'ETHUSDT',
      validate: check(normalizePair),
    },
    {
      name: 'interval',
      type: 'select',
      message: 'Interval:',
      choices: MARKETS[options.market as Market].intervals.map((value) => ({
        title: value,
        value,
      })),
      initial: MARKETS[options.market as Market].intervals.indexOf('4h'),
    },
    {
      name: 'start',
      type: 'text',
      message: 'Inclusive start (YYYY-MM-DD or ISO with timezone):',
      initial: defaultStart,
      validate: check(parseDate),
    },
    {
      name: 'end',
      type: 'text',
      message: 'Exclusive end (YYYY-MM-DD or ISO with timezone):',
      initial: defaultEnd,
      validate: check(parseDate),
    },
    {
      name: 'output',
      type: 'text',
      message: 'Output directory:',
      initial: process.cwd(),
    },
  ];
  // Keep format selection in a fully interactive invocation.
  if (missing.length === 5 && !options.formatExplicit)
    questions.push({
      name: 'format',
      type: 'select',
      message: 'Output format:',
      choices: [
        { title: 'JSON', value: 'json' },
        { title: 'CSV', value: 'csv' },
        { title: 'JSON Lines', value: 'jsonl' },
      ],
    });
  const answers = await prompts(
    questions.filter(
      (q) => missing.includes(String(q.name)) || q.name === 'format',
    ),
    {
      onCancel: () => {
        throw new DownloadError('Download interrupted', 'ABORTED');
      },
    },
  );
  const result = { ...options, ...answers };
  for (const key of required) if (!result[key]) invalid(`Missing --${key}`);
  if (!result.pair && !result.pairs) invalid('Missing --pair or --pairs');
  return result;
}
